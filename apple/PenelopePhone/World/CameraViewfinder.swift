import CoreImage
import Observation
import PenelopeCore
import PenelopeDepth
import Synchronization

@MainActor
@Observable
final class CameraMaskDisplay {
    private(set) var images: [String: CGImage] = [:]

    init(updates: AsyncStream<[String: CGImage]>) {
        Task { [weak self] in
            for await images in updates { self?.images = images }
        }
    }
}

// The camera queue owns the latest depth and mask history. Only the newest masks cross to the UI.
final class CameraViewfinder: @unchecked Sendable {
    struct Layer: Equatable, Sendable {
        let id: String
        let distance: CameraDistance
    }

    let display: CameraMaskDisplay
    private let queue: DispatchQueue
    private let updates: AsyncStream<[String: CGImage]>.Continuation
    private let expiry: DispatchSourceTimer
    private let masks = CameraPreviewMasks()
    private let layers = Mutex<[Layer]>([])
    private let layerChanges: DispatchSourceUserDataAdd
    private var latest: (depth: CameraDepthFrame, deadline: DispatchTime)?
    private var demo: (video: CIImage, depth: CameraDepthFrame)?
    private var hasMasks = false

    @MainActor init(queue: DispatchQueue) {
        self.queue = queue
        let (stream, updates) = AsyncStream.makeStream(of: [String: CGImage].self, bufferingPolicy: .bufferingNewest(1))
        self.updates = updates
        display = CameraMaskDisplay(updates: stream)
        expiry = DispatchSource.makeTimerSource(queue: queue)
        layerChanges = DispatchSource.makeUserDataAddSource(queue: queue)
        expiry.setEventHandler { @Sendable [weak self] in
            guard let self, let latest else { return }
            if !expire() { expiry.schedule(deadline: latest.deadline) }
        }
        layerChanges.setEventHandler { @Sendable [weak self] in
            guard let self else { return }
            if let demo { render(video: demo.video, depth: demo.depth) }
            else if layers.withLock({ $0.isEmpty }) { clearMasks() }
        }
        expiry.schedule(deadline: .distantFuture)
        expiry.activate()
        layerChanges.activate()
    }

    deinit {
        expiry.cancel()
        layerChanges.cancel()
        updates.finish()
    }

    func setLayers(_ layers: [Layer]) {
        self.layers.withLock { $0 = layers }
        layerChanges.add(data: 1)
    }

    func measure(at point: CameraPoint) async -> CameraDepthReading {
        await withCheckedContinuation { result in
            queue.async { [self] in
                expire()
                result.resume(returning: CameraDepthFrame.read(at: point, in: demo?.depth ?? latest?.depth))
            }
        }
    }

    func setDemo(video: CIImage, depth: CameraDepthFrame?) {
        queue.async { [self] in
            reset()
            if let depth {
                demo = (video, depth)
                render(video: video, depth: depth)
            }
        }
    }

    func stopDemo() { queue.async { [self] in reset() } }

    func receive(video: CIImage, depth: CameraDepthFrame) {
        dispatchPrecondition(condition: .onQueue(queue))
        expire()
        let deadline = DispatchTime.now() + .milliseconds(500)
        if latest == nil { expiry.schedule(deadline: deadline) }
        latest = (depth, deadline)
        render(video: video, depth: depth)
        expire()
    }

    func reset() {
        dispatchPrecondition(condition: .onQueue(queue))
        latest = nil
        demo = nil
        expiry.schedule(deadline: .distantFuture)
        clearMasks()
    }

    @discardableResult
    private func expire() -> Bool {
        guard let latest, DispatchTime.now() >= latest.deadline else { return false }
        reset()
        return true
    }

    private func render(video: CIImage, depth: CameraDepthFrame) {
        let layers = layers.withLock { $0 }
        guard !layers.isEmpty else { clearMasks(); return }
        let images = masks.update(video: video, depth: depth, layers: layers.map { ($0.id, $0.distance) })
        if hasMasks || !images.isEmpty { updates.yield(images) }
        hasMasks = !images.isEmpty
    }

    private func clearMasks() {
        masks.reset()
        if hasMasks { updates.yield([:]) }
        hasMasks = false
    }
}
