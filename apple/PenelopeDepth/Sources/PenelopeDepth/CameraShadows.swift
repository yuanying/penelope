import CoreGraphics
import CoreImage
import PenelopeCore

struct CameraShadows {
    private let background: CIImage
    private let projection: CameraProjection?
    private var darkness: CIImage?

    init(source: DepthImage, normalized: ScalarRaster, light: CameraLight, gravity: CameraGravity?, casts: Bool) {
        background = CIImage(color: .black).cropped(to: normalized.extent)
        projection = casts ? CameraProjection(source: source, normalized: normalized,
            direction: light.direction(gravity: gravity)) : nil
    }

    mutating func add(_ foot: CameraShadow, rect: CameraRect, distance: CameraDistance, visibility: CIImage,
        silhouette: @autoclosure () -> ShadowSilhouette) {
        let bounds = background.extent
        guard rect.width > 0, rect.height > 0, CameraFilm.rect(rect, in: bounds).intersects(bounds) else { return }
        let ground = CameraGroundShadow.image(foot, in: bounds)
        var layer = CIImage(color: .white).cropped(to: bounds).masked(by: ground).composited(over: background)
        if let cast = projection?.cast(silhouette(), rect: rect, distance: distance) {
            layer = layer.applyingFilter("CIMaximumCompositing", parameters: [kCIInputBackgroundImageKey: cast])
        }
        layer = layer.masked(by: visibility).composited(over: background)
        if let darkness {
            layer = layer.applyingFilter("CIMaximumCompositing", parameters: [kCIInputBackgroundImageKey: darkness])
        }
        darkness = layer
    }

    var image: CIImage? {
        guard let darkness else { return nil }
        return background.masked(by: darkness.applyingFilter("CIMaskToAlpha"))
    }
}
