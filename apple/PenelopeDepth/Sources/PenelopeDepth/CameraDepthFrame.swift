import CoreGraphics
import CoreImage
import CoreVideo
import Foundation
import ImageIO
import PenelopeCore

/// A sensor-oriented DepthFloat32 frame. The producer must not mutate its pixels after passing it in.
public struct CameraDepthFrame: @unchecked Sendable {
    private let pixels: CVPixelBuffer
    public let orientation: CGImagePropertyOrientation

    public let calibration: CameraCalibration?

    public init(pixels: CVPixelBuffer, orientation: CGImagePropertyOrientation, calibration: CameraCalibration? = nil) {
        self.pixels = pixels
        self.orientation = orientation
        self.calibration = calibration
    }

    public static func read(at point: CameraPoint, in frame: CameraDepthFrame?) -> CameraDepthReading {
        guard let frame else { return .none }
        return frame.withPixels { width, height, sample in
            let film = CameraFilm(CGRect(x: 0, y: 0, width: width, height: height), orientation: frame.orientation)
            let sensor = film.sensorPoint(point)
            let x = min(width - 1, max(0, Int(sensor.x.rounded(.down))))
            let y = min(height - 1, max(0, Int((CGFloat(height) - sensor.y).rounded(.down))))
            var values: [Float] = []
            for row in max(0, y - 2)...min(height - 1, y + 2) {
                for column in max(0, x - 2)...min(width - 1, x + 2) {
                    let value = sample(column, row)
                    if value.isFinite && value > 0 { values.append(value) }
                }
            }
            guard values.count >= 9 else { return .beyond }
            values.sort()
            let median = (Double(values[(values.count - 1) / 2]) + Double(values[values.count / 2])) / 2
            return median > CameraDistance.farthest ? .beyond : .meters(median)
        } ?? .none
    }

    func withPixels<T>(_ body: (Int, Int, (Int, Int) -> Float) -> T) -> T? {
        guard CVPixelBufferGetPixelFormatType(pixels) == kCVPixelFormatType_DepthFloat32,
            CVPixelBufferLockBaseAddress(pixels, .readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(pixels, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(pixels) else { return nil }
        let stride = CVPixelBufferGetBytesPerRow(pixels)
        return body(CVPixelBufferGetWidth(pixels), CVPixelBufferGetHeight(pixels)) { x, y in
            (base + y * stride).assumingMemoryBound(to: Float.self)[x]
        }
    }
}

struct CameraFilm {
    let transform: CGAffineTransform
    let extent: CGRect

    init(_ sensor: CGRect, orientation: CGImagePropertyOrientation) {
        let image = CIImage(color: .black).cropped(to: sensor)
        let rotation = image.orientationTransform(for: orientation)
        let oriented = sensor.applying(rotation)
        let width = min(oriented.width, oriented.height * CameraPlacement.filmAspect)
        let height = width / CameraPlacement.filmAspect
        let cropOrigin = CGPoint(x: oriented.midX - width / 2, y: oriented.midY - height / 2)
        transform = rotation.concatenating(CGAffineTransform(translationX: -cropOrigin.x, y: -cropOrigin.y))
        extent = CGRect(x: 0, y: 0, width: width, height: height)
    }

    func crop(_ sensor: CIImage) -> CIImage { sensor.transformed(by: transform).cropped(to: extent) }

    func sensorPoint(_ point: CameraPoint) -> CGPoint {
        CGPoint(x: point.x * extent.width, y: (1 - point.y) * extent.height).applying(transform.inverted())
    }

    static func rect(_ rect: CameraRect, in film: CGRect) -> CGRect {
        CGRect(x: film.minX + rect.x * film.width, y: film.maxY - (rect.y + rect.height) * film.height,
            width: rect.width * film.width, height: rect.height * film.height)
    }
}

extension CIImage {
    func fitted(to target: CGRect, extendEdges: Bool = false) -> CIImage {
        let x = target.width / extent.width
        let y = target.height / extent.height
        let source = extendEdges ? clampedToExtent() : self
        return source.transformed(by: CGAffineTransform(a: x, b: 0, c: 0, d: y,
            tx: target.minX - extent.minX * x, ty: target.minY - extent.minY * y)).cropped(to: target)
    }
}
