import CoreImage
import ImageIO
import Observation
import PenelopeCore
import PenelopeDepth
import Synchronization

@MainActor
@Observable
final class CameraMaskDisplay {
    struct Update: Sendable {
        let scene: CameraViewfinder.Scene
        let frame: CameraPreviewMasks.Frame
        let hasDepth: Bool
    }

    private var latest: Update?

    init(updates: AsyncStream<Update?>) {
        Task { [weak self] in
            for await update in updates { self?.latest = update }
        }
    }

    func update(for scene: CameraViewfinder.Scene) -> Update? {
        guard let latest, latest.scene.hasSameArtwork(as: scene) else { return nil }
        return latest
    }
}

// The camera queue owns the sensor samples and all temporal filtering.
final class CameraViewfinder: @unchecked Sendable {
    struct Scene: Equatable, Sendable {
        let id: UUID
        let mirrored: Bool
        let layers: [CameraPreviewMasks.Layer]
        let light: CameraLight
        let matchLight: Bool

        func hasSameArtwork(as other: Self) -> Bool {
            id == other.id && mirrored == other.mirrored && layers.elementsEqual(other.layers) {
                $0.id == $1.id && $0.image === $1.image && ($0.distance == nil) == ($1.distance == nil)
            }
        }

        static func == (lhs: Self, rhs: Self) -> Bool {
            lhs.light == rhs.light && lhs.matchLight == rhs.matchLight && lhs.hasSameArtwork(as: rhs)
                && lhs.layers.elementsEqual(rhs.layers) {
                    $0.rect == $1.rect && $0.distance == $1.distance && $0.shadow == $1.shadow
                }
        }
    }

    private struct Sample {
        let video: CIImage
        let orientation: CGImagePropertyOrientation
        let mirrored: Bool
        let depth: CameraDepthFrame?
        let gravity: CameraGravity?
        let time: TimeInterval
        let deadline: DispatchTime
    }

    let display: CameraMaskDisplay
    private let queue: DispatchQueue
    private let updates: AsyncStream<CameraMaskDisplay.Update?>.Continuation
    private let expiry: DispatchSourceTimer
    private let masks = CameraPreviewMasks()
    private let scene = Mutex<Scene?>(nil)
    private let changes: DispatchSourceUserDataAdd
    private var latest: Sample?
    private var measured: (depth: CameraDepthFrame, deadline: DispatchTime)?

    @MainActor init(queue: DispatchQueue) {
        self.queue = queue
        let (stream, updates) = AsyncStream.makeStream(of: CameraMaskDisplay.Update?.self, bufferingPolicy: .bufferingNewest(1))
        self.updates = updates
        display = CameraMaskDisplay(updates: stream)
        expiry = DispatchSource.makeTimerSource(queue: queue)
        changes = DispatchSource.makeUserDataAddSource(queue: queue)
        expiry.setEventHandler { @Sendable [weak self] in self?.expire() }
        changes.setEventHandler { @Sendable [weak self] in self?.render() }
        expiry.schedule(deadline: .distantFuture)
        expiry.activate()
        changes.activate()
    }

    deinit {
        expiry.cancel()
        changes.cancel()
        updates.finish()
    }

    func setScene(_ scene: Scene?) {
        self.scene.withLock { $0 = scene }
        changes.add(data: 1)
    }

    func measure(at point: CameraPoint) async -> CameraDepthReading {
        await withCheckedContinuation { result in
            queue.async { [self] in
                expire()
                result.resume(returning: CameraDepthFrame.read(at: point, in: measured?.depth))
            }
        }
    }

    func setDemo(video: CIImage, orientation: CGImagePropertyOrientation, depth: CameraDepthFrame?, gravity: CameraGravity?) {
        queue.async { [self] in
            reset()
            latest = Sample(video: video, orientation: orientation, mirrored: false, depth: depth, gravity: gravity,
                time: 0, deadline: .distantFuture)
            measured = depth.map { ($0, .distantFuture) }
            render()
        }
    }

    func stopDemo() { queue.async { [self] in reset() } }

    func receive(video: CIImage, orientation: CGImagePropertyOrientation, mirrored: Bool,
        depth: CameraDepthFrame?, gravity: CameraGravity?) {
        dispatchPrecondition(condition: .onQueue(queue))
        let now = DispatchTime.now()
        let deadline = now + .milliseconds(500)
        latest = Sample(video: video, orientation: orientation, mirrored: mirrored, depth: depth, gravity: gravity,
            time: Double(now.uptimeNanoseconds) / 1e9, deadline: deadline)
        if let depth { measured = (depth, deadline) }
        render()
        expire()
    }

    func reset() {
        dispatchPrecondition(condition: .onQueue(queue))
        latest = nil
        measured = nil
        expiry.schedule(deadline: .distantFuture)
        masks.reset()
        updates.yield(nil)
    }

    private func expire() {
        guard let latest else { return }
        let now = DispatchTime.now()
        if now >= latest.deadline { reset(); return }
        if let measured, now >= measured.deadline {
            self.measured = nil
            render()
        }
        expiry.schedule(deadline: measured?.deadline ?? latest.deadline)
    }

    private func render() {
        guard let latest, let scene = scene.withLock({ $0 }), scene.mirrored == latest.mirrored,
            !scene.layers.isEmpty else {
            masks.reset()
            updates.yield(nil)
            return
        }
        let frame = masks.update(video: latest.video, orientation: latest.orientation, mirrored: latest.mirrored,
            depth: latest.depth, gravity: latest.gravity, layers: scene.layers, light: scene.light,
            matchLight: scene.matchLight, time: latest.time)
        let now = DispatchTime.now()
        guard now < latest.deadline else { reset(); return }
        updates.yield(.init(scene: scene, frame: frame, hasDepth: measured.map { now < $0.deadline } ?? false))
    }
}
