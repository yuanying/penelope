import CoreGraphics
import CoreImage
import Foundation
import ImageIO
import PenelopeCore
import UniformTypeIdentifiers
import Vision

struct PhotoLayer {
    let bytes: Data
    let rect: CameraRect
    let distance: CameraDistance?
    let shadow: CameraShadow?
}

public enum CameraPhotoCompositor {
    private static let photoContext = FilmColor.context
    private static let depthContext = CIContext(options: [.workingColorSpace: NSNull(), .cacheIntermediates: false])

    /// Layers are already in draw order. Failure to use depth does not prevent a flat JPEG.
    public static func render(_ jpeg: Data, depth: CameraDepthFrame? = nil, layers: [CameraCaptureLayer],
        matchLight: Bool = false, light: CameraLight = .init(), gravity: CameraGravity? = nil) -> Data? {
        render(jpeg, depth: depth, layers: layers.map {
            PhotoLayer(bytes: $0.bytes, rect: $0.rect, distance: $0.distance, shadow: $0.shadow)
        }, matchLight: matchLight, light: light, gravity: gravity, contours: visionContours)
    }

    static func render(_ jpeg: Data, depth: CameraDepthFrame?, layers: [PhotoLayer],
        matchLight: Bool = false, light: CameraLight = .init(), gravity: CameraGravity? = nil,
        contours: (CGImage) -> [CIImage]) -> Data? {
        guard let source = CGImageSourceCreateWithData(jpeg as CFData, nil) else { return nil }
        let index = CGImageSourceGetPrimaryImageIndex(source)
        guard let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, index, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: 4096,
        ] as CFDictionary) else { return nil }
        let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any]
        let orientation = (properties?[kCGImagePropertyOrientation] as? UInt32)
            .flatMap(CGImagePropertyOrientation.init(rawValue:)) ?? .up
        let sensor = CIImage(cgImage: thumbnail)
        let film = CameraFilm(sensor.extent, orientation: orientation)
        let width = film.extent.width.rounded(.down)
        let bounds = CGRect(x: 0, y: 0, width: width, height: (width / CameraPlacement.filmAspect).rounded(.down))
        guard !bounds.isEmpty else { return nil }
        let background = film.crop(sensor).fitted(to: bounds, extendEdges: true)
        let colors = matchLight && !layers.isEmpty ? FilmColor(background) : nil
        let originals = layers.compactMap { layer -> CGImage? in
            guard let source = CGImageSourceCreateWithData(layer.bytes as CFData, nil),
                let pixels = CGImageSourceCreateImageAtIndex(source, CGImageSourceGetPrimaryImageIndex(source), nil)
            else { return nil }
            return pixels
        }
        guard originals.count == layers.count else { return nil }
        let sprites = zip(layers, originals).map { layer, pixels in
            var image = CIImage(cgImage: pixels)
            if let colors {
                image = image.matching(FilmColor.gain(average: colors.average, nearby: colors.around(layer.rect)))
            }
            return image.fitted(to: CameraFilm.rect(layer.rect, in: bounds))
        }

        if let depth, layers.contains(where: { $0.distance != nil }), let source = DepthImage(depth),
            let normalized = source.expandedNormalized(guidedBy: background, context: depthContext) {
            let outlines = photoContext.createCGImage(background, from: bounds).map(contours) ?? []
            let occlusion = PhotoOcclusion(normalizedDepth: normalized, contours: outlines, context: depthContext)
            var shadows = CameraShadows(source: source, normalized: normalized, light: light, gravity: gravity,
                casts: layers.contains { $0.shadow != nil && $0.distance != nil })
            let visible = layers.indices.map { i in
                let layer = layers[i]
                guard let distance = layer.distance else { return sprites[i] }
                let visibility = occlusion.visibility(distance)
                if let shadow = layer.shadow {
                    shadows.add(shadow, rect: layer.rect, distance: distance, visibility: visibility,
                        silhouette: ShadowSilhouette(originals[i], context: depthContext))
                }
                return sprites[i].masked(by: visibility)
            }
            let shaded = shadows.image?.composited(over: background) ?? background
            let photo = visible.reduce(shaded) { $1.composited(over: $0) }
            if let bytes = encode(photo, bounds: bounds) { return bytes }
        }
        let flat = sprites.reduce(background) { $1.composited(over: $0) }
        if let bytes = encode(flat, bounds: bounds) { return bytes }
        guard colors != nil else { return nil }
        let original = zip(layers, originals).reduce(background) { result, pair in
            CIImage(cgImage: pair.1).fitted(to: CameraFilm.rect(pair.0.rect, in: bounds)).composited(over: result)
        }
        return encode(original, bounds: bounds)
    }

    private static func encode(_ image: CIImage, bounds: CGRect) -> Data? {
        guard let pixels = photoContext.createCGImage(image, from: bounds) else { return nil }
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)
        else { return nil }
        CGImageDestinationAddImage(destination, pixels, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }

    private static func visionContours(_ photo: CGImage) -> [CIImage] {
        let handler = VNImageRequestHandler(cgImage: photo)
        func masks(for request: VNImageBasedRequest) -> [CIImage] {
            guard (try? handler.perform([request])) != nil,
                let observations = request.results as? [VNInstanceMaskObservation] else { return [] }
            return observations.flatMap { observation in
                observation.allInstances.compactMap { instance in
                    guard let mask = try? observation.generateScaledMaskForImage(
                        forInstances: IndexSet(integer: instance), from: handler) else { return nil }
                    return CIImage(cvPixelBuffer: mask, options: [.colorSpace: NSNull()])
                }
            }
        }
        return masks(for: VNGeneratePersonInstanceMaskRequest()) + masks(for: VNGenerateForegroundInstanceMaskRequest())
    }
}

struct PhotoOcclusion {
    struct Contour {
        let mask: CIImage
        let p10: Double
        let p90: Double
    }

    let normalizedDepth: ScalarRaster
    let contours: [Contour]

    init(normalizedDepth: ScalarRaster, contours: [CIImage], context: CIContext) {
        self.normalizedDepth = normalizedDepth
        guard !contours.isEmpty else { self.contours = []; return }

        let film = normalizedDepth.extent
        let scale = min(1, 480 / min(film.width, film.height))
        let analysis = CGRect(x: 0, y: 0, width: (film.width * scale).rounded(), height: (film.height * scale).rounded())
        let background = CIImage(color: .black).cropped(to: film)
        let depth = ScalarRaster(reading: normalizedDepth.image.fitted(to: analysis, extendEdges: true),
            bounds: analysis, context: context)
        let radius = max(1, analysis.width * 0.015)
        let far = Double(DepthImage.far)
        self.contours = contours.compactMap { outline in
            // Vision can supply one red channel. The blend filters expect gray, even for injected masks.
            let mask = outline.replicatingRed().composited(over: background).cropped(to: film)
            let eroded = mask.fitted(to: analysis, extendEdges: true)
                .applyingFilter("CIMorphologyMinimum", parameters: [kCIInputRadiusKey: radius])
            let inside = ScalarRaster(reading: eroded, bounds: analysis, context: context).values
            var samples = inside.indices.compactMap { inside[$0] >= 0.5 ? depth.values[$0] : nil }
            guard !samples.isEmpty else { return nil }
            samples.sort()
            let last = Double(samples.count - 1)
            return Contour(mask: mask, p10: far * Double(samples[Int((last * 0.1).rounded())]),
                p90: far * Double(samples[Int((last * 0.9).rounded())]))
        }
    }

    func visibility(_ distance: CameraDistance) -> CIImage {
        let limit = distance.occluderLimit
        let visible = normalizedDepth.visibility(distance).image
        guard !contours.isEmpty else { return visible.applyingFilter("CIMaskToAlpha") }
        var hidden = visible.applyingFilter("CIColorInvert")
        let clear = CIImage(color: .black).cropped(to: normalizedDepth.extent)
        for contour in contours where contour.p10 >= limit {
            hidden = clear.applyingFilter("CIBlendWithMask", parameters: [
                kCIInputBackgroundImageKey: hidden, kCIInputMaskImageKey: contour.mask,
            ])
        }
        for contour in contours where contour.p90 < limit {
            hidden = hidden.applyingFilter("CIMaximumCompositing", parameters: [kCIInputBackgroundImageKey: contour.mask])
        }
        return hidden.applyingFilter("CIColorInvert").applyingFilter("CIMaskToAlpha")
    }
}
