import ImageIO
import SwiftUI
import UIKit

struct CameraPicker: UIViewControllerRepresentable {
    let usePhoto: (CameraPhoto?) -> Void
    let cancel: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(usePhoto: usePhoto, cancel: cancel) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let usePhoto: (CameraPhoto?) -> Void
        let cancel: () -> Void

        init(usePhoto: @escaping (CameraPhoto?) -> Void, cancel: @escaping () -> Void) {
            self.usePhoto = usePhoto
            self.cancel = cancel
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { cancel() }

        func imagePickerController(_ picker: UIImagePickerController,
            didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            guard let photo = info[.originalImage] as? UIImage, let image = photo.cgImage else {
                usePhoto(nil)
                return
            }
            let metadata = info[.mediaMetadata].flatMap {
                try? PropertyListSerialization.data(fromPropertyList: $0, format: .binary, options: 0)
            }
            let orientation: CGImagePropertyOrientation = switch photo.imageOrientation {
            case .up: .up
            case .upMirrored: .upMirrored
            case .down: .down
            case .downMirrored: .downMirrored
            case .left: .left
            case .leftMirrored: .leftMirrored
            case .right: .right
            case .rightMirrored: .rightMirrored
            @unknown default: .up
            }
            usePhoto(CameraPhoto(image: image, orientation: orientation, metadata: metadata))
        }
    }
}
