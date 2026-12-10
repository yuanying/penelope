import CoreMedia
import CoreVideo

struct CameraFormatPreference {
    let maxFrameRate: Double
    let photo: CMVideoDimensions
    let pixelFormat: OSType
    let video: CMVideoDimensions
    let depth: CMVideoDimensions
    let depthFormat: OSType

    static func photoDimensions(in supported: [CMVideoDimensions]) -> CMVideoDimensions? {
        supported.max { photoPriority($0) < photoPriority($1) }
    }

    func isLowerPriority(than other: Self) -> Bool {
        let primary = priority, alternative = other.priority
        if primary != alternative { return primary < alternative }
        return tieBreak < other.tieBreak
    }

    static func depthPriority(size: CMVideoDimensions, pixelFormat: OSType) -> (Int64, Int32, Int) {
        (area(size), size.width, pixelFormat == kCVPixelFormatType_DepthFloat32 ? 1 : 0)
    }

    private var priority: (frameRateTier: Int, photoArea: Int64, sdr420: Int, fitsGuide: Int, videoArea: Int64) {
        let frameRateTier = maxFrameRate >= 30 ? 2 : maxFrameRate >= 24 ? 1 : 0
        let sdr420 = pixelFormat == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
            || pixelFormat == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        let fitsGuide = min(video.width, video.height) >= 480
        let pixels = Self.area(video)
        return (frameRateTier, Self.area(photo), sdr420 ? 1 : 0, fitsGuide ? 1 : 0, fitsGuide ? -pixels : pixels)
    }

    private var tieBreak: (Int64, Int32, Int, Double, Int32, OSType) {
        let (area, width, precision) = Self.depthPriority(size: depth, pixelFormat: depthFormat)
        return (area, width, precision, maxFrameRate, photo.width, pixelFormat)
    }

    private static func photoPriority(_ size: CMVideoDimensions) -> (Int, Int64, Int32) {
        (max(size.width, size.height) <= 4096 ? 1 : 0, area(size), size.width)
    }

    private static func area(_ size: CMVideoDimensions) -> Int64 { Int64(size.width) * Int64(size.height) }
}
