@preconcurrency import AVFoundation
import CoreImage
import CoreMotion
import ImageIO
import PenelopeCore
import PenelopeDepth

// The queue owns session configuration and synchronized output. UIKit only binds the preview layer.
final class PhoneCamera: NSObject, AVCaptureDataOutputSynchronizerDelegate, AVCaptureVideoDataOutputSampleBufferDelegate, @unchecked Sendable {
    typealias Photo = (data: Data, depth: CameraDepthFrame?, gravity: CameraGravity?)

    private struct Configuration: Equatable {
        let facing: CameraFacing
        let depth: Bool
    }

    let session = AVCaptureSession()
    let viewfinder: CameraViewfinder
    private let queue = DispatchQueue(label: "app.penelope.camera", qos: .userInitiated)
    private let output = AVCapturePhotoOutput()
    private let motion = CMMotionManager()
    private var video: AVCaptureVideoDataOutput?
    private let depthOutput = AVCaptureDepthDataOutput()
    private var synchronizer: AVCaptureDataOutputSynchronizer?
    private var previewOrientation: CGImagePropertyOrientation = .up
    private var delegate: PhotoDelegate?
    private var configuration: Configuration?

    @MainActor override init() {
        viewfinder = CameraViewfinder(queue: queue)
        super.init()
    }

    @MainActor func start(facing: CameraFacing, depth: Bool) async -> (CameraHardwareStatus, CameraDepthSupport) {
        let lidar = AVCaptureDevice.default(.builtInLiDARDepthCamera, for: .video, position: .back)
        let flat = CameraDepthSupport(lidar: lidar != nil, live: false)
        let permitted = switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: true
        case .notDetermined: await AVCaptureDevice.requestAccess(for: .video)
        default: false
        }
        guard permitted else { return (.denied, flat) }
        guard !Task.isCancelled else { return (.unavailable, flat) }
        return await withCheckedContinuation { continuation in
            queue.async { [self] in
                let configuration = configure(facing, lidar: facing == .back && depth ? lidar : nil)
                if configuration != nil && !session.isRunning { session.startRunning() }
                if configuration?.depth == true && !session.isRunning {
                    _ = configure(facing, lidar: nil)
                    if self.configuration != nil { session.startRunning() }
                }
                let ready = self.configuration != nil && session.isRunning
                let live = ready && self.configuration?.depth == true
                if live && motion.isDeviceMotionAvailable && !motion.isDeviceMotionActive {
                    motion.deviceMotionUpdateInterval = 1.0 / 30
                    motion.startDeviceMotionUpdates()
                }
                continuation.resume(returning: (ready ? .ready : .unavailable, .init(lidar: flat.lidar, live: live)))
            }
        }
    }

    func stop() {
        queue.async { [self] in
            if session.isRunning { session.stopRunning() }
            session.beginConfiguration()
            removeConfiguration()
            session.commitConfiguration()
        }
    }

    private var gravity: CameraGravity? {
        guard motion.isDeviceMotionActive, let sample = motion.deviceMotion else { return nil }
        let g = sample.gravity
        return CameraGravity(x: g.x, y: g.y, z: g.z, age: ProcessInfo.processInfo.systemUptime - sample.timestamp)
    }

    func photo(withDepth: Bool) async -> Photo? {
        await withCheckedContinuation { continuation in
            queue.async { [self] in
                guard session.isRunning, delegate == nil, let configuration,
                    let connection = output.connection(with: .video) else {
                    continuation.resume(returning: nil)
                    return
                }
                connection.applyPortraitOrientation(mirrored: configuration.facing == .front)
                let settings = AVCapturePhotoSettings(format: [AVVideoCodecKey: AVVideoCodecType.jpeg])
                let dimensions = output.maxPhotoDimensions
                if dimensions.width > 0 && dimensions.height > 0 { settings.maxPhotoDimensions = dimensions }
                if withDepth && output.isDepthDataDeliveryEnabled {
                    settings.isDepthDataDeliveryEnabled = true
                    settings.isDepthDataFiltered = true
                    settings.embedsDepthDataInPhoto = false
                }
                let delegate = PhotoDelegate(gravity: gravity) { [self] photo in
                    queue.async { [self] in
                        self.delegate = nil
                        continuation.resume(returning: photo)
                    }
                }
                self.delegate = delegate
                output.capturePhoto(with: settings, delegate: delegate)
            }
        }
    }

    private func configure(_ facing: CameraFacing, lidar: AVCaptureDevice?) -> Configuration? {
        if configuration == Configuration(facing: facing, depth: lidar != nil) { return configuration }
        let flatDevice: AVCaptureDevice
        do {
            session.beginConfiguration()
            defer { session.commitConfiguration() }
            removeConfiguration()
            if let lidar {
                if installDepth(lidar) {
                    configuration = Configuration(facing: facing, depth: true)
                    return configuration
                }
                removeConfiguration()
            }
            guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: facing == .front ? .front : .back),
                installInput(device, preset: .photo), session.canAddOutput(output) else {
                removeConfiguration()
                return nil
            }
            session.addOutput(output)
            installVideo(device)?.setSampleBufferDelegate(self, queue: queue)
            flatDevice = device
        }

        // The .photo preset can change the active format when the session commits.
        guard let photo = CameraFormatPreference.photoDimensions(in: flatDevice.activeFormat.supportedMaxPhotoDimensions) else {
            session.beginConfiguration()
            defer { session.commitConfiguration() }
            removeConfiguration()
            return nil
        }
        output.maxPhotoDimensions = photo
        configuration = Configuration(facing: facing, depth: false)
        return configuration
    }

    private func removeConfiguration() {
        motion.stopDeviceMotionUpdates()
        viewfinder.reset()
        synchronizer?.setDelegate(nil, queue: nil)
        synchronizer = nil
        video?.setSampleBufferDelegate(nil, queue: nil)
        video = nil
        if output.isDepthDataDeliveryEnabled { output.isDepthDataDeliveryEnabled = false }
        session.outputs.forEach(session.removeOutput)
        session.inputs.forEach(session.removeInput)
        configuration = nil
    }

    private func installInput(_ device: AVCaptureDevice, preset: AVCaptureSession.Preset) -> Bool {
        guard let input = try? AVCaptureDeviceInput(device: device), session.canSetSessionPreset(preset) else { return false }
        session.sessionPreset = preset
        guard session.canAddInput(input) else { return false }
        session.addInput(input)
        return true
    }

    private func installVideo(_ device: AVCaptureDevice) -> AVCaptureVideoDataOutput? {
        let video = AVCaptureVideoDataOutput()
        video.alwaysDiscardsLateVideoFrames = true
        guard session.canAddOutput(video) else { return nil }
        session.addOutput(video)
        guard let connection = video.connection(with: .video) else {
            session.removeOutput(video)
            return nil
        }
        if connection.isVideoRotationAngleSupported(0) { connection.videoRotationAngle = 0 }
        if connection.isVideoMirroringSupported {
            connection.automaticallyAdjustsVideoMirroring = false
            connection.isVideoMirrored = false
        }
        previewOrientation = .init(unmirroredRotation: device.portraitRotation)
        self.video = video
        return video
    }

    private func installDepth(_ device: AVCaptureDevice) -> Bool {
        guard let format = device.formats.compactMap(LiDARFormat.init).max(by: { $0.preference.isLowerPriority(than: $1.preference) }),
            installInput(device, preset: .inputPriority) else { return false }
        do {
            try device.lockForConfiguration()
            device.activeFormat = format.video
            device.activeDepthDataFormat = format.depth
            device.unlockForConfiguration()
        } catch { return false }

        guard session.canAddOutput(output) else { return false }
        session.addOutput(output)
        depthOutput.alwaysDiscardsLateDepthData = true
        depthOutput.isFilteringEnabled = true
        guard let video = installVideo(device), session.canAddOutput(depthOutput) else { return false }
        session.addOutput(depthOutput)
        guard output.isDepthDataDeliverySupported, depthOutput.connection(with: .depthData) != nil else { return false }
        output.maxPhotoDimensions = format.preference.photo
        output.isDepthDataDeliveryEnabled = true
        let synchronizer = AVCaptureDataOutputSynchronizer(dataOutputs: [video, depthOutput])
        synchronizer.setDelegate(self, queue: queue)
        self.synchronizer = synchronizer
        return true
    }

    func dataOutputSynchronizer(_ synchronizer: AVCaptureDataOutputSynchronizer,
        didOutput synchronizedDataCollection: AVCaptureSynchronizedDataCollection) {
        guard synchronizer === self.synchronizer, session.isRunning, let video,
            let sample = synchronizedDataCollection.synchronizedData(for: video) as? AVCaptureSynchronizedSampleBufferData,
            !sample.sampleBufferWasDropped, let image = CMSampleBufferGetImageBuffer(sample.sampleBuffer) else { return }
        let depth = synchronizedDataCollection.synchronizedData(for: depthOutput) as? AVCaptureSynchronizedDepthData
        let frame = depth.flatMap { $0.depthDataWasDropped ? nil : $0.depthData.frame(orientation: previewOrientation) }
        viewfinder.receive(video: CIImage(cvPixelBuffer: image), orientation: previewOrientation,
            mirrored: false, depth: frame, gravity: gravity)
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard output === video, session.isRunning, let image = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        viewfinder.receive(video: CIImage(cvPixelBuffer: image), orientation: previewOrientation,
            mirrored: configuration?.facing == .front, depth: nil, gravity: nil)
    }
}

private struct LiDARFormat {
    let video: AVCaptureDevice.Format
    let depth: AVCaptureDevice.Format
    let preference: CameraFormatPreference

    init?(_ video: AVCaptureDevice.Format) {
        let description = video.formatDescription
        let size = description.dimensions
        guard size.width * 3 == size.height * 4,
            let photo = CameraFormatPreference.photoDimensions(in: video.supportedMaxPhotoDimensions),
            let depth = video.supportedDepthDataFormats.filter({ format in
                let type = format.formatDescription.mediaSubType.rawValue
                return type == kCVPixelFormatType_DepthFloat16 || type == kCVPixelFormatType_DepthFloat32
            }).max(by: { Self.depthPriority($0.formatDescription) < Self.depthPriority($1.formatDescription) }) else { return nil }
        self.video = video
        self.depth = depth
        preference = CameraFormatPreference(maxFrameRate: video.videoSupportedFrameRateRanges.map(\.maxFrameRate).max() ?? 0,
            photo: photo, pixelFormat: description.mediaSubType.rawValue, video: size,
            depth: depth.formatDescription.dimensions, depthFormat: depth.formatDescription.mediaSubType.rawValue)
    }

    private static func depthPriority(_ format: CMFormatDescription) -> (Int64, Int32, Int) {
        CameraFormatPreference.depthPriority(size: format.dimensions, pixelFormat: format.mediaSubType.rawValue)
    }
}

private extension AVCaptureDevice {
    var portraitRotation: CGFloat {
        AVCaptureDevice.RotationCoordinator(device: self, previewLayer: nil).videoRotationAngleRelative(toDeviceOrientation: .portrait)
    }
}

extension AVCaptureConnection {
    func applyPortraitOrientation(mirrored: Bool) {
        guard let input = inputPorts.first(where: { $0.mediaType == .video })?.input as? AVCaptureDeviceInput else { return }
        let angle = input.device.portraitRotation
        if isVideoRotationAngleSupported(angle) { videoRotationAngle = angle }
        if isVideoMirroringSupported {
            automaticallyAdjustsVideoMirroring = false
            isVideoMirrored = mirrored
        }
    }
}

private extension CGImagePropertyOrientation {
    init(unmirroredRotation angle: CGFloat) {
        switch Int((angle / 90).rounded()) & 3 {
        case 1: self = .right
        case 2: self = .down
        case 3: self = .left
        default: self = .up
        }
    }
}

private extension AVDepthData {
    func frame(orientation: CGImagePropertyOrientation) -> CameraDepthFrame? {
        let type = kCVPixelFormatType_DepthFloat32
        let calibration = cameraCalibrationData.map { data in
            let columns = data.intrinsicMatrix.columns
            return CameraCalibration(fx: columns.0.x, fy: columns.1.y, cx: columns.2.x, cy: columns.2.y,
                reference: data.intrinsicMatrixReferenceDimensions)
        }
        guard depthDataType == type || availableDepthDataTypes.contains(type) else { return nil }
        let pixels = depthDataType == type ? depthDataMap : converting(toDepthDataType: type).depthDataMap
        return CameraDepthFrame(pixels: pixels, orientation: orientation, calibration: calibration)
    }
}

private final class PhotoDelegate: NSObject, AVCapturePhotoCaptureDelegate {
    private let finish: @Sendable (PhoneCamera.Photo?) -> Void
    private let gravity: CameraGravity?
    private var result: PhoneCamera.Photo?

    init(gravity: CameraGravity?, finish: @escaping @Sendable (PhoneCamera.Photo?) -> Void) {
        self.gravity = gravity
        self.finish = finish
    }

    func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: Error?) {
        guard error == nil, let data = photo.fileDataRepresentation() else { return }
        let exif = photo.metadata[kCGImagePropertyOrientation as String] as? UInt32
        let orientation = exif.flatMap(CGImagePropertyOrientation.init(rawValue:)) ?? .up
        result = (data, photo.depthData?.frame(orientation: orientation), gravity)
    }

    func photoOutput(_ output: AVCapturePhotoOutput, didFinishCaptureFor resolvedSettings: AVCaptureResolvedPhotoSettings, error: Error?) {
        finish(error == nil ? result : nil)
    }
}
