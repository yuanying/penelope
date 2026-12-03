import ImageIO
import PenelopeCore
import Photos
import UIKit

nonisolated enum CameraPhotoRenderer {
    static func render(_ data: Data, layers: [CameraCaptureLayer]) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
            let pixels = ComposerImageEncoder.thumbnail(source, index: CGImageSourceGetPrimaryImageIndex(source), longEdge: 4096)
        else { return nil }
        let background = UIImage(cgImage: pixels)
        let overlays = layers.compactMap { UIImage(data: $0.bytes) }
        guard overlays.count == layers.count else { return nil }

        let aspect = CameraPlacement.filmAspect
        let width = min(background.size.width, floor(background.size.height * aspect))
        let size = CGSize(width: width, height: floor(width / aspect))
        guard size.width > 0, size.height > 0 else { return nil }
        let zoom = max(size.width / background.size.width, size.height / background.size.height)
        let backdrop = CGSize(width: background.size.width * zoom, height: background.size.height * zoom)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.9) { _ in
            background.draw(in: CGRect(x: (size.width - backdrop.width) / 2, y: (size.height - backdrop.height) / 2,
                width: backdrop.width, height: backdrop.height))
            for (layer, image) in zip(layers, overlays) {
                let rect = layer.rect
                image.draw(in: CGRect(x: rect.x * size.width, y: rect.y * size.height,
                    width: rect.width * size.width, height: rect.height * size.height))
            }
        }
    }

    static func attachment(_ data: Data) -> ComposerImageImport { PickedImage.prepare(data, name: "写真.jpg") }

    static func saveToPhotos(_ data: Data) async -> Bool {
        let status = PHPhotoLibrary.authorizationStatus(for: .addOnly)
        let access = status == .notDetermined ? await PHPhotoLibrary.requestAuthorization(for: .addOnly) : status
        guard access == .authorized || access == .limited else { return false }
        do {
            try await PHPhotoLibrary.shared().performChanges {
                PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: nil)
            }
            return true
        } catch { return false }
    }
}
