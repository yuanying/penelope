import CoreGraphics
import CoreImage
import Foundation
import PenelopeCore

public enum CameraGroundShadow {
    /// Black with transparent edges, in the supplied film extent. Supply a full-film alpha mask
    /// (alpha 1 is visible), then multiply the result over the scene before drawing the figure.
    public static func image(_ shadow: CameraShadow, in film: CGRect, visibility: CIImage? = nil) -> CIImage {
        let rect = CameraFilm.rect(shadow.rect, in: film)
        let sigma = shadow.blur * film.width
        let clear = CIImage(color: .clear).cropped(to: film)
        guard !rect.isEmpty, sigma > 0 else { return clear }

        let bounds = rect.integral
        guard let canvas = CGContext(data: nil, width: Int(bounds.width), height: Int(bounds.height),
            bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return clear }
        canvas.setFillColor(gray: 0, alpha: 1)
        canvas.fillEllipse(in: rect.offsetBy(dx: -bounds.minX, dy: -bounds.minY))
        guard let ellipse = canvas.makeImage() else { return clear }
        let blurred = CIImage(cgImage: ellipse)
            .transformed(by: CGAffineTransform(translationX: bounds.minX, y: bounds.minY))
            .applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: sigma])

        // Integrate the Gaussian over the ellipse to restore the specified center opacity after blurring.
        let center = (0..<32).reduce(0.0) { sum, index in
            let angle = (Double(index) + 0.5) * .pi / 64
            let radiusSquared = 0.25 / (pow(cos(angle) / rect.width, 2) + pow(sin(angle) / rect.height, 2))
            return sum - expm1(-radiusSquared / (2 * sigma * sigma))
        } / 32
        guard center > 0 else { return clear }

        let mask: CIImage?
        if let visibility, visibility.extent != film {
            if visibility.extent.isEmpty { return clear }
            mask = visibility.extent.isInfinite ? visibility.cropped(to: film) : visibility.fitted(to: film, extendEdges: true)
        } else {
            mask = visibility
        }
        return blurred.applyingFilter("CIColorMatrix", parameters: [
            "inputAVector": CIVector(x: 0, y: 0, z: 0, w: shadow.opacity / center),
        ]).cropped(to: film).masked(by: mask).composited(over: clear)
    }
}

extension CIImage {
    func masked(by alpha: CIImage?) -> CIImage {
        guard let alpha else { return self }
        return applyingFilter("CIBlendWithAlphaMask", parameters: [
            kCIInputBackgroundImageKey: CIImage.empty(),
            kCIInputMaskImageKey: alpha,
        ]).cropped(to: extent)
    }
}
