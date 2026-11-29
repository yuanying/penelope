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

    var count: Int {
        switch self {
        case .photos(let items): items.count
        case .paste(let providers): providers.count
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
            guard data.count <= ComposerImageImport.maximumBytes else { return .rejected(.tooLarge) }
            return prepare(data, name: name)
        } catch {
            return .rejected(.unreadable)
        }
    }

    private static func prepare(_ data: Data, name: String?) -> ComposerImageImport {
        let supported = ComposerImageImport.Format(data: data)
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else {
            return .rejected(supported == nil ? .unsupportedFormat : .unreadable)
        }
        if let format = supported {
            guard let preview = thumbnail(source, pixels: 200).flatMap({ encode($0, as: .png) }) else { return .rejected(.unreadable) }
            let filename = name.map { $0.contains(".") ? $0 : "\($0).\(format.rawValue)" } ?? "画像.\(format.rawValue)"
            return .image(name: filename, data: data, preview: preview)
        }
        guard let identifier = CGImageSourceGetType(source), let type = UTType(identifier as String),
            type.conforms(to: .heic) || type.conforms(to: .heif)
        else { return .rejected(.unsupportedFormat) }
        guard let converted = thumbnail(source, pixels: 4096).flatMap({ encode($0, as: .jpeg) }),
            let preview = thumbnail(source, pixels: 200).flatMap({ encode($0, as: .png) })
        else { return .rejected(.unreadable) }
        guard converted.count <= ComposerImageImport.maximumBytes else { return .rejected(.tooLarge) }
        let stem = name.map { ($0 as NSString).deletingPathExtension } ?? "写真"
        return .image(name: "\(stem).jpg", data: converted, preview: preview)
    }

    private static func thumbnail(_ source: CGImageSource, pixels: Int) -> CGImage? {
        CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: pixels,
        ] as CFDictionary)
    }

    private static func encode(_ image: CGImage, as type: UTType) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil) else { return nil }
        let options = type == .jpeg ? [kCGImageDestinationLossyCompressionQuality: 0.90] as CFDictionary : nil
        CGImageDestinationAddImage(destination, image, options)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }
}
