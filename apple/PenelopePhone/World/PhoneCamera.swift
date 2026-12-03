@preconcurrency import AVFoundation
import PenelopeCore

// The queue owns session configuration and running state. UIKit only binds the preview layer to the session.
final class PhoneCamera: @unchecked Sendable {
    let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "app.penelope.camera")
    private let output = AVCapturePhotoOutput()
    private var delegate: PhotoDelegate?
    private var facing: CameraFacing?

    @MainActor func start(facing: CameraFacing) async -> CameraHardwareStatus {
        let permitted = switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: true
        case .notDetermined: await AVCaptureDevice.requestAccess(for: .video)
        default: false
        }
        guard permitted else { return .denied }
        guard !Task.isCancelled else { return .unavailable }
        return await withCheckedContinuation { continuation in
            queue.async { [self] in
                guard configure(facing) else { continuation.resume(returning: .unavailable); return }
                if !session.isRunning { session.startRunning() }
                continuation.resume(returning: session.isRunning ? .ready : .unavailable)
            }
        }
    }

    func stop() { queue.async { [self] in if session.isRunning { session.stopRunning() } } }

    func photo() async -> Data? {
        await withCheckedContinuation { continuation in
            queue.async { [self] in
                guard session.isRunning, delegate == nil, let connection = output.connection(with: .video) else {
                    continuation.resume(returning: nil)
                    return
                }
                connection.applyPortraitOrientation(mirrored: facing == .front)
                let settings = AVCapturePhotoSettings(format: [AVVideoCodecKey: AVVideoCodecType.jpeg])
                let delegate = PhotoDelegate { [self] data in
                    queue.async { [self] in
                        self.delegate = nil
                        continuation.resume(returning: data)
                    }
                }
                self.delegate = delegate
                output.capturePhoto(with: settings, delegate: delegate)
            }
        }
    }

    private func configure(_ requested: CameraFacing) -> Bool {
        if facing == requested { return true }
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: requested == .front ? .front : .back),
            let input = try? AVCaptureDeviceInput(device: device) else { return false }
        session.beginConfiguration()
        defer { session.commitConfiguration() }
        session.sessionPreset = .photo
        let old = session.inputs
        old.forEach(session.removeInput)
        guard session.canAddInput(input) else {
            old.filter(session.canAddInput).forEach(session.addInput)
            return false
        }
        session.addInput(input)
        if !session.outputs.contains(output) {
            guard session.canAddOutput(output) else { session.removeInput(input); return false }
            session.addOutput(output)
        }
        facing = requested
        return true
    }
}

extension AVCaptureConnection {
    func applyPortraitOrientation(mirrored: Bool) {
        guard let input = inputPorts.first(where: { $0.mediaType == .video })?.input as? AVCaptureDeviceInput else { return }
        let rotation = AVCaptureDevice.RotationCoordinator(device: input.device, previewLayer: nil)
        let angle = rotation.videoRotationAngleRelative(toDeviceOrientation: .portrait)
        if isVideoRotationAngleSupported(angle) { videoRotationAngle = angle }
        if isVideoMirroringSupported {
            automaticallyAdjustsVideoMirroring = false
            isVideoMirrored = mirrored
        }
    }
}

private final class PhotoDelegate: NSObject, AVCapturePhotoCaptureDelegate {
    private let finish: @Sendable (Data?) -> Void
    private var data: Data?

    init(finish: @escaping @Sendable (Data?) -> Void) { self.finish = finish }

    func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: Error?) {
        if error == nil { data = photo.fileDataRepresentation() }
    }

    func photoOutput(_ output: AVCapturePhotoOutput, didFinishCaptureFor resolvedSettings: AVCaptureResolvedPhotoSettings, error: Error?) {
        finish(error == nil ? data : nil)
    }
}
