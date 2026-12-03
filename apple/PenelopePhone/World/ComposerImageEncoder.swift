import Foundation
import ImageIO
import PenelopeCore
import UniformTypeIdentifiers

enum ComposerImageEncoder {
    static func prepare(_ encodings: [ComposerImageEncoding]) -> Result<[HouseImageUpload], ComposerImageImport.Problem> {
        Result { () throws(ComposerImageImport.Problem) in
            var uploads: [HouseImageUpload] = []
            for encoding in encodings {
                uploads.append(try autoreleasepool { render(encoding) }.get())
            }
            return uploads
        }
    }

    static func render(_ encoding: ComposerImageEncoding) -> Result<HouseImageUpload, ComposerImageImport.Problem> {
        switch encoding {
        case .original(let image): return .success(image)
        case .render(let original, let format, let edge):
            guard let source = CGImageSourceCreateWithData(original.data as CFData, nil) else { return .failure(.unreadable) }
            let index = CGImageSourceGetPrimaryImageIndex(source)
            guard let pixels = thumbnail(source, index: index, longEdge: edge) else { return .failure(.unreadable) }
            let type: UTType = format == .png ? .png : .jpeg
            var properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [String: Any] ?? [:]
            properties[kCGImagePropertyOrientation as String] = 1
            if var exif = properties[kCGImagePropertyExifDictionary as String] as? [String: Any] {
                exif[kCGImagePropertyExifPixelXDimension as String] = pixels.width
                exif[kCGImagePropertyExifPixelYDimension as String] = pixels.height
                properties[kCGImagePropertyExifDictionary as String] = exif
            }
            if var tiff = properties[kCGImagePropertyTIFFDictionary as String] as? [String: Any] {
                tiff[kCGImagePropertyTIFFOrientation as String] = 1
                properties[kCGImagePropertyTIFFDictionary as String] = tiff
            }
            let metadata = CGImageSourceCopyMetadataAtIndex(source, index, nil).flatMap(CGImageMetadataCreateMutableCopy)
            if let metadata {
                CGImageMetadataSetValueMatchingImageProperty(metadata, kCGImagePropertyTIFFDictionary,
                    kCGImagePropertyTIFFOrientation, 1 as CFNumber)
                CGImageMetadataSetValueMatchingImageProperty(metadata, kCGImagePropertyExifDictionary,
                    kCGImagePropertyExifPixelXDimension, pixels.width as CFNumber)
                CGImageMetadataSetValueMatchingImageProperty(metadata, kCGImagePropertyExifDictionary,
                    kCGImagePropertyExifPixelYDimension, pixels.height as CFNumber)
            }
            guard let data = encode(pixels, as: type, properties: properties, metadata: metadata) else {
                return .failure(.unreadable)
            }
            guard data.count <= ComposerImageImport.maximumBytes else { return .failure(.tooLarge) }
            let name: String
            if format == .jpeg && ComposerImageImport.Format(data: original.data) != .jpeg {
                let stem = (original.name as NSString).deletingPathExtension
                name = "\(stem).jpg"
            } else {
                name = original.name
            }
            return .success(.init(name: name, data: data))
        }
    }

    static func thumbnail(_ source: CGImageSource, index: Int, longEdge: Int) -> CGImage? {
        CGImageSourceCreateThumbnailAtIndex(source, index, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: longEdge,
        ] as CFDictionary)
    }

    static func encode(_ image: CGImage, as type: UTType, properties: [String: Any] = [:],
        metadata: CGImageMetadata? = nil, quality: Double = 0.85) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil) else { return nil }
        var options = properties
        if type == .jpeg { options[kCGImageDestinationLossyCompressionQuality as String] = quality }
        if let metadata {
            CGImageDestinationAddImageAndMetadata(destination, image, metadata, options as CFDictionary)
        } else {
            CGImageDestinationAddImage(destination, image, options as CFDictionary)
        }
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }
}
