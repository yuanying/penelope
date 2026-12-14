import Foundation
import PenelopeCore
import PenelopeDepth
import Photos

nonisolated enum CameraPhotoRenderer {
    static func render(_ data: Data, capture: CameraCapture, depth: CameraDepthFrame?, gravity: CameraGravity?) -> Data? {
        CameraPhotoCompositor.render(data, depth: depth, layers: capture.layers,
            matchLight: capture.matchLight, light: capture.light, gravity: gravity)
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
