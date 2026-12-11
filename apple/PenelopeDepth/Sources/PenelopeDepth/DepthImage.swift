import CoreGraphics
import CoreImage
import CoreImage.CIFilterBuiltins
import Foundation
import PenelopeCore

struct DepthImage {
    static let far = Float(CameraDistance.farthest + 1)

    private let film: CameraFilm
    private let raster: ScalarRaster
    private let validity: CIImage?

    init?(_ frame: CameraDepthFrame) {
        let far = Self.far
        guard let (raster, valid) = frame.withPixels({ width, height, sample in
            var meters = [Float]()
            var validity = [Float]()
            meters.reserveCapacity(width * height)
            validity.reserveCapacity(width * height)
            for y in 0..<height {
                for x in 0..<width {
                    let z = sample(x, y)
                    let measured = z.isFinite && z > 0
                    meters.append(measured && z <= Float(CameraDistance.farthest) ? z : far)
                    validity.append(measured ? 1 : 0)
                }
            }
            return (ScalarRaster(width: width, height: height, values: meters), validity)
        }) else { return nil }
        self.raster = raster
        let film = CameraFilm(raster.extent, orientation: frame.orientation)
        self.film = film
        validity = valid.contains(0) ? film.crop(raster.withValues(valid).image.samplingNearest()) : nil
    }

    func visibility(_ distance: CameraDistance, guidedBy guide: CIImage) -> CIImage? {
        let visible = raster.map { Float(distance.visibility(at: Double($0))) }
        return upsample(visible.image, guidedBy: guide)
    }

    func expandedNormalized(guidedBy guide: CIImage, context: CIContext) -> ScalarRaster? {
        let normalized = raster.map { $0 / Self.far }
        guard let image = upsample(normalized.image, guidedBy: guide) else { return nil }
        let expanded = ScalarRaster(reading: image, bounds: guide.extent, context: context)
        var hasDepth = false
        let cleaned = expanded.map { value in
            guard value.isFinite, value > 0 else { return 1 }
            hasDepth = true
            return min(value, 1)
        }
        return hasDepth ? cleaned : nil
    }

    private func upsample(_ image: CIImage, guidedBy guide: CIImage) -> CIImage? {
        let small = film.crop(image)
        let filter = CIFilter.edgePreserveUpsample()
        filter.inputImage = guide
        filter.smallImage = small.fitted(to: CGRect(x: 0, y: 0,
            width: max(1, small.extent.width.rounded()), height: max(1, small.extent.height.rounded())), extendEdges: true)
        guard let output = filter.outputImage else { return nil }
        let bounds = guide.extent
        let result = output.cropped(to: bounds)
        guard let validity else { return result }
        return result.applyingFilter("CIBlendWithMask", parameters: [
            kCIInputBackgroundImageKey: CIImage(color: .white).cropped(to: bounds),
            kCIInputMaskImageKey: validity.fitted(to: bounds, extendEdges: true),
        ]).cropped(to: bounds)
    }
}

struct ScalarRaster {
    let width: Int
    let height: Int
    let values: [Float]

    var extent: CGRect { CGRect(x: 0, y: 0, width: width, height: height) }
    var image: CIImage {
        CIImage(bitmapData: values.withUnsafeBytes { Data($0) }, bytesPerRow: width * MemoryLayout<Float>.stride,
            size: extent.size, format: .Rf, colorSpace: nil).replicatingRed()
    }

    init(width: Int, height: Int, values: [Float]) {
        self.width = width
        self.height = height
        self.values = values
    }

    init(reading image: CIImage, bounds: CGRect, context: CIContext) {
        let width = Int(bounds.width)
        let height = Int(bounds.height)
        var values = [Float](repeating: 0, count: width * height)
        values.withUnsafeMutableBytes { bytes in
            context.render(image, toBitmap: bytes.baseAddress!, rowBytes: width * MemoryLayout<Float>.stride,
                bounds: bounds, format: .Rf, colorSpace: nil)
        }
        self.init(width: width, height: height, values: values)
    }

    func withValues(_ values: [Float]) -> ScalarRaster { ScalarRaster(width: width, height: height, values: values) }
    func map(_ transform: (Float) -> Float) -> ScalarRaster { withValues(values.map(transform)) }
}

extension CIImage {
    func replicatingRed() -> CIImage {
        let red = CIVector(x: 1, y: 0, z: 0, w: 0)
        return applyingFilter("CIColorMatrix", parameters: ["inputGVector": red, "inputBVector": red])
    }
}
