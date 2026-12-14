import CoreGraphics
import CoreImage
import Foundation
import ImageIO
import PenelopeCore

/// Keep one instance per viewfinder. Call it on the camera's serial processing queue.
public final class CameraPreviewMasks {
    public struct Layer: Sendable {
        public let id: String
        public let image: CGImage
        public let rect: CameraRect
        public let distance: CameraDistance?
        public let shadow: CameraShadow?

        public init(id: String, image: CGImage, rect: CameraRect, distance: CameraDistance? = nil, shadow: CameraShadow? = nil) {
            self.id = id
            self.image = image
            self.rect = rect
            self.distance = distance
            self.shadow = shadow
        }
    }

    public struct Frame: Sendable {
        public let masks: [String: CGImage]
        public let shadow: CGImage?
        public let images: [String: CGImage]
    }

    private var colors = PreviewColor()
    private var lastVideo: (time: TimeInterval, orientation: CGImagePropertyOrientation, mirrored: Bool)?
    private let context = CIContext(options: [.workingColorSpace: NSNull(), .cacheIntermediates: false])
    private var previous: [String: (distance: CameraDistance, mask: CGImage)] = [:]
    private let extent = CGRect(x: 0, y: 0, width: 480, height: 640)
    private var latest: (time: TimeInterval?, source: DepthImage, normalized: ScalarRaster)?

    public init() {}

    public func reset() {
        previous.removeAll()
        latest = nil
        lastVideo = nil
        colors = PreviewColor()
    }

    public func update(video: CIImage, orientation: CGImagePropertyOrientation, mirrored: Bool,
        depth: CameraDepthFrame?, gravity: CameraGravity? = nil, layers: [Layer], light: CameraLight = .init(),
        matchLight: Bool = true, time: TimeInterval) -> Frame {
        if let lastVideo, lastVideo.orientation != orientation || lastVideo.mirrored != mirrored
            || time < lastVideo.time || time - lastVideo.time >= 0.5 {
            reset()
        }
        lastVideo = (time, orientation, mirrored)
        var images: [String: CGImage] = [:]
        if matchLight, !layers.isEmpty, !video.extent.isEmpty, !video.extent.isInfinite {
            let film = CameraFilm(video.extent, orientation: orientation).crop(video)
            images = colors.images(film: mirrored ? film.oriented(.upMirrored) : film, layers: layers, time: time)
        } else {
            colors = PreviewColor()
        }
        for layer in layers where images[layer.id] == nil { images[layer.id] = layer.image }
        let distances = layers.compactMap { layer in layer.distance.map { (layer.id, $0) } }
        let masks = updateMasks(video: video, depth: depth, layers: distances, time: time)
        return Frame(masks: masks, shadow: nil, images: images)
    }

    public func update(video: CIImage, depth: CameraDepthFrame?,
        layers: [(id: String, distance: CameraDistance)]) -> [String: CGImage] {
        guard let depth else { reset(); return [:] }
        if lastVideo?.orientation != depth.orientation { reset() }
        lastVideo = (0, depth.orientation, false)
        return updateMasks(video: video, depth: depth, layers: layers, time: nil)
    }

    private func updateMasks(video: CIImage, depth: CameraDepthFrame?,
        layers: [(id: String, distance: CameraDistance)], time: TimeInterval?) -> [String: CGImage] {
        if let time, let last = latest?.time, time - last >= 0.5 {
            latest = nil
            previous.removeAll()
        }
        let redraw = (time != nil && latest?.time == time) || depth == nil
        if !redraw, let depth, !layers.isEmpty, !video.extent.isEmpty, !video.extent.isInfinite,
            let source = DepthImage(depth) {
            let film = CameraFilm(video.extent, orientation: depth.orientation)
            let guide = film.crop(video).fitted(to: extent, extendEdges: true)
            latest = source.expandedNormalized(guidedBy: guide, context: context).map { (time, source, $0) }
        } else if !redraw {
            latest = nil
        }

        var next: [String: (distance: CameraDistance, mask: CGImage)] = [:]
        if let latest {
            for (id, distance) in layers {
                let old = previous[id]
                if redraw, let old, old.distance == distance {
                    next[id] = old
                    continue
                }
                var alpha = latest.normalized.visibility(distance).image.applyingFilter("CIMaskToAlpha")
                if let old, old.distance == distance {
                    alpha = alpha.applyingFilter("CIDissolveTransition", parameters: [
                        kCIInputTargetImageKey: CIImage(cgImage: old.mask, options: [.colorSpace: NSNull()]),
                        kCIInputTimeKey: 0.5,
                    ])
                }
                if let mask = context.createCGImage(alpha, from: extent, format: .RGBA8, colorSpace: nil) {
                    next[id] = (distance, mask)
                }
            }
        }
        previous = next
        return next.mapValues(\.mask)
    }
}
