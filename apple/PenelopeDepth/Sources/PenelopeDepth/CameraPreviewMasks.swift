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

    /// Full-film visibility masks and a single black shadow under the unmasked figure images.
    public struct Frame: Sendable {
        public let masks: [String: CGImage]
        public let shadow: CGImage?
        public let images: [String: CGImage]
    }

    private var colors = PreviewColor()
    private var silhouettes: [String: ShadowSilhouette] = [:]
    private var lastVideo: (time: TimeInterval, orientation: CGImagePropertyOrientation, mirrored: Bool)?
    private let context = CIContext(options: [.workingColorSpace: NSNull(), .cacheIntermediates: false])
    private var previous: [String: (distance: CameraDistance, mask: CGImage)] = [:]
    private let extent = CGRect(x: 0, y: 0, width: 480, height: 640)
    private var latest: (time: TimeInterval?, source: DepthImage, normalized: ScalarRaster)?

    public init() {}

    public func reset() {
        previous.removeAll()
        silhouettes.removeAll()
        latest = nil
        lastVideo = nil
        colors = PreviewColor()
    }

    /// Pass the same monotonic time (seconds) to redraw. A missing depth frame keeps the
    /// last synchronized depth for up to half a second. Reset on session changes.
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
        silhouettes = silhouettes.filter { id, cached in
            layers.contains { $0.id == id && $0.image === cached.original }
        }
        var shadow: CGImage?
        if let latest, layers.contains(where: { $0.shadow != nil && $0.distance != nil }) {
            var shadows = CameraShadows(source: latest.source, normalized: latest.normalized,
                light: light, gravity: gravity, casts: !mirrored)
            for layer in layers {
                guard let foot = layer.shadow, let distance = layer.distance, let mask = masks[layer.id] else { continue }
                shadows.add(foot, rect: layer.rect, distance: distance,
                    visibility: CIImage(cgImage: mask, options: [.colorSpace: NSNull()]),
                    silhouette: silhouette(for: layer))
            }
            if let image = shadows.image {
                shadow = context.createCGImage(image, from: extent, format: .RGBA8, colorSpace: nil)
            }
        }
        return Frame(masks: masks, shadow: shadow, images: images)
    }

    private func silhouette(for layer: Layer) -> ShadowSilhouette {
        if let cached = silhouettes[layer.id] { return cached }
        let sprite = ShadowSilhouette(layer.image, context: context)
        silhouettes[layer.id] = sprite
        return sprite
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
