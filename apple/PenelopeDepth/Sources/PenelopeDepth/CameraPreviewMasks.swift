import CoreGraphics
import CoreImage
import Foundation
import PenelopeCore

/// Keep one instance per viewfinder. Call it on the camera's serial processing queue.
public final class CameraPreviewMasks {
    private let context = CIContext(options: [.workingColorSpace: NSNull(), .cacheIntermediates: false])
    private var previous: [String: (distance: CameraDistance, mask: CGImage)] = [:]
    private var orientation: UInt32?

    public init() {}

    public func reset() {
        previous.removeAll()
        orientation = nil
    }

    /// Alpha 1 means visible. The images cover the whole 480 × 640 film, not the layer's rect.
    /// The caller discards stale frames and resets when the camera session changes.
    public func update(video: CIImage, depth: CameraDepthFrame?,
        layers: [(id: String, distance: CameraDistance)]) -> [String: CGImage] {
        guard !layers.isEmpty, let depth, let image = DepthImage(depth),
            !video.extent.isEmpty, !video.extent.isInfinite else {
            reset()
            return [:]
        }
        if depth.orientation.rawValue != orientation {
            reset()
            orientation = depth.orientation.rawValue
        }
        let film = CameraFilm(video.extent, orientation: depth.orientation)
        let extent = CGRect(x: 0, y: 0, width: 480, height: 640)
        let guide = film.crop(video).fitted(to: extent, extendEdges: true)
        var next: [String: (distance: CameraDistance, mask: CGImage)] = [:]
        for (id, distance) in layers {
            guard let visibility = image.visibility(distance, guidedBy: guide) else { continue }
            var alpha = visibility.applyingFilter("CIMaskToAlpha")
            if let old = previous[id], old.distance == distance {
                alpha = alpha.applyingFilter("CIDissolveTransition", parameters: [
                    kCIInputTargetImageKey: CIImage(cgImage: old.mask, options: [.colorSpace: NSNull()]),
                    kCIInputTimeKey: 0.5,
                ])
            }
            if let mask = context.createCGImage(alpha, from: extent, format: .RGBA8, colorSpace: nil) {
                next[id] = (distance, mask)
            }
        }
        previous = next
        return next.mapValues(\.mask)
    }
}
