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
    private static let photoContext = CIContext(options: [
        .workingColorSpace: CGColorSpace(name: CGColorSpace.sRGB)!, .cacheIntermediates: false,
    ])
    private static let depthContext = CIContext(options: [.workingColorSpace: NSNull(), .cacheIntermediates: false])

    /// Layers are already in draw order. Failure to use depth does not prevent a flat JPEG.
    public static func render(_ jpeg: Data, depth: CameraDepthFrame? = nil, layers: [CameraCaptureLayer]) -> Data? {
        render(jpeg, depth: depth, layers: layers.map {
            PhotoLayer(bytes: $0.bytes, rect: $0.rect, distance: $0.distance, shadow: $0.shadow)
        }, contours: visionContours)
    }

    static func render(_ jpeg: Data, depth: CameraDepthFrame?, layers: [PhotoLayer],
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
        let background = film.crop(sensor).fitted(to: bounds)
        let sprites = layers.compactMap { layer -> CIImage? in
            guard let source = CGImageSourceCreateWithData(layer.bytes as CFData, nil),
                let pixels = CGImageSourceCreateImageAtIndex(source, CGImageSourceGetPrimaryImageIndex(source), nil)
            else { return nil }
            return CIImage(cgImage: pixels).fitted(to: CameraFilm.rect(layer.rect, in: bounds))
        }
        guard sprites.count == layers.count else { return nil }

        if let depth, layers.contains(where: { $0.distance != nil }),
            let meters = DepthImage(depth)?.expanded(guidedBy: background, context: depthContext) {
            let outlines = photoContext.createCGImage(background, from: bounds).map(contours) ?? []
            let occlusion = PhotoOcclusion(depth: meters, contours: outlines, context: depthContext)
            var photo = background
            for (layer, sprite) in zip(layers, sprites) {
                let visibility = layer.distance.map(occlusion.visibility)
                if let shadow = layer.shadow, let visibility {
                    let ground = CameraGroundShadow.image(shadow, in: bounds, visibility: visibility)
                    photo = ground.applyingFilter("CIMultiplyBlendMode", parameters: [kCIInputBackgroundImageKey: photo])
                }
                photo = sprite.masked(by: visibility).composited(over: photo)
            }
            if let bytes = encode(photo, bounds: bounds) { return bytes }
        }
        return encode(sprites.reduce(background) { $1.composited(over: $0) }, bounds: bounds)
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
        let people = VNGeneratePersonInstanceMaskRequest()
        let objects = VNGenerateForegroundInstanceMaskRequest()
        do {
            try handler.perform([people, objects])
            let peopleMasks: [VNInstanceMaskObservation] = people.results ?? []
            let objectMasks: [VNInstanceMaskObservation] = objects.results ?? []
            return try (peopleMasks + objectMasks).flatMap { observation in
                try observation.allInstances.map { instance in
                    let mask = try observation.generateScaledMaskForImage(forInstances: IndexSet(integer: instance), from: handler)
                    return CIImage(cvPixelBuffer: mask, options: [.colorSpace: NSNull()])
                }
            }
        } catch {
            return []
        }
    }
}

struct PhotoOcclusion {
    struct Contour {
        let mask: CIImage
        let p10: Double
        let p90: Double
    }

    let depth: ScalarRaster
    let contours: [Contour]

    init(depth: ScalarRaster, contours: [CIImage], context: CIContext) {
        self.depth = depth
        self.contours = contours.compactMap { mask in
            let eroded = mask.applyingFilter("CIMorphologyMinimum", parameters: [kCIInputRadiusKey: 2])
                .cropped(to: depth.extent)
            let inside = ScalarRaster(reading: eroded, context: context).values
            var samples = inside.indices.compactMap { inside[$0] >= 0.5 ? depth.values[$0] : nil }
            guard !samples.isEmpty else { return nil }
            samples.sort()
            let last = Double(samples.count - 1)
            return Contour(mask: mask, p10: Double(samples[Int((last * 0.1).rounded())]),
                p90: Double(samples[Int((last * 0.9).rounded())]))
        }
    }

    func visibility(_ distance: CameraDistance) -> CIImage {
        let limit = distance.occluderLimit
        var hidden = depth.map { Float(1 - distance.visibility(at: Double($0))) }.image
        let clear = CIImage(color: .black).cropped(to: depth.extent)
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
