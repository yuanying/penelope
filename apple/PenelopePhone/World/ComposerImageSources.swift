import CoreTransferable
import Foundation
import ImageIO
import PenelopeCore
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

enum ComposerImageSources {
    case photos([PhotosPickerItem])
    case paste([NSItemProvider])
    case camera(CameraPhoto?)

    var count: Int {
        switch self {
        case .photos(let items): items.count
        case .paste(let providers): providers.count
        case .camera: 1
        }
    }

    @MainActor func read(limit: Int) async -> [ComposerImageImport] {
        var results: [ComposerImageImport] = []
        switch self {
        case .photos(let items):
            for item in items.prefix(limit) {
                let file = try? await item.loadTransferable(type: PickedImage.self)
                results.append(file?.result ?? .rejected(.unreadable))
            }
        case .paste(let providers):
            for provider in providers.prefix(limit) {
                results.append(await pasteImage(provider))
            }
        case .camera(let photo):
            guard let photo else { return [.rejected(.unreadable)] }
            return [await Task.detached(priority: .userInitiated) { photo.read() }.value]
        }
        return results
    }

    @MainActor private func pasteImage(_ provider: NSItemProvider) async -> ComposerImageImport {
        guard let type = provider.registeredContentTypes.first(where: { $0.conforms(to: .image) }) else {
            return .rejected(.unsupportedFormat)
        }
        let name = provider.suggestedName
        return await withCheckedContinuation { continuation in
            _ = provider.loadFileRepresentation(for: type, openInPlace: false) { file, _, _ in
                continuation.resume(returning: file.map { PickedImage.read($0, name: name) } ?? .rejected(.unreadable))
            }
        }
    }
}

private struct PickedImage: Transferable {
    let result: ComposerImageImport

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .image) { file in
            PickedImage(result: read(file.file, name: file.file.lastPathComponent))
        }
    }

    static func read(_ file: URL, name: String?) -> ComposerImageImport {
        do {
            let handle = try FileHandle(forReadingFrom: file)
            defer { try? handle.close() }
            let data = try handle.read(upToCount: ComposerImageImport.maximumBytes + 1) ?? Data()
            return prepare(data, name: name)
        } catch {
            return .rejected(.unreadable)
        }
    }

    static func prepare(_ data: Data, name: String?) -> ComposerImageImport {
        guard data.count <= ComposerImageImport.maximumBytes else { return .rejected(.tooLarge) }
        let format = ComposerImageImport.Format(data: data)
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else {
            return .rejected(format == nil ? .unsupportedFormat : .unreadable)
        }
        let isHEIC = CGImageSourceGetType(source).flatMap { UTType($0 as String) }.map {
            $0.conforms(to: .heic) || $0.conforms(to: .heif)
        } ?? false
        guard format != nil || isHEIC else { return .rejected(.unsupportedFormat) }
        let index = CGImageSourceGetPrimaryImageIndex(source)
        guard let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [String: Any],
            let width = properties[kCGImagePropertyPixelWidth as String] as? Int, width > 0,
            let height = properties[kCGImagePropertyPixelHeight as String] as? Int, height > 0,
            let pixels = ComposerImageEncoder.thumbnail(source, index: index, longEdge: 200),
            let preview = ComposerImageEncoder.encode(pixels, as: .png)
        else { return .rejected(.unreadable) }
        let longEdge = max(width, height)
        let suffix = format?.rawValue ?? "heic"
        let filename = name.map { $0.contains(".") ? $0 : "\($0).\(suffix)" } ?? "画像.\(suffix)"
        return isHEIC ? .heic(name: filename, data: data, preview: preview, longEdge: longEdge)
            : .image(name: filename, data: data, preview: preview, longEdge: longEdge)
    }
}

struct CameraPhoto: Sendable {
    let image: CGImage
    let orientation: CGImagePropertyOrientation
    let metadata: Data?

    fileprivate func read() -> ComposerImageImport {
        var properties = metadata.flatMap {
            (try? PropertyListSerialization.propertyList(from: $0, format: nil)) as? [String: Any]
        } ?? [:]
        properties[kCGImagePropertyOrientation as String] = orientation.rawValue
        if var tiff = properties[kCGImagePropertyTIFFDictionary as String] as? [String: Any] {
            tiff[kCGImagePropertyTIFFOrientation as String] = orientation.rawValue
            properties[kCGImagePropertyTIFFDictionary as String] = tiff
        }
        guard let data = ComposerImageEncoder.encode(image, as: .jpeg, properties: properties, quality: 0.9) else {
            return .rejected(.unreadable)
        }
        return PickedImage.prepare(data, name: "写真.jpg")
    }
}
