import CoreGraphics
import CoreImage
import CoreImage.CIFilterBuiltins
import Foundation
import ImageIO
import PenelopeCore

struct DepthImage {
    static let far = Float(CameraDistance.farthest + 1)

    private let film: CameraFilm
    private let raster: ScalarRaster
    private let validity: CIImage?
    let orientation: CGImagePropertyOrientation
    let calibration: CameraCalibration?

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
        orientation = frame.orientation
        calibration = frame.calibration
        let film = CameraFilm(raster.extent, orientation: frame.orientation)
        self.film = film
        validity = valid.contains(0) ? film.crop(raster.withValues(valid).image.samplingNearest()) : nil
    }

    func projectionDepth(_ normalized: ScalarRaster, width: Int, height: Int) -> [Float] {
        let enlarged = width != normalized.width || height != normalized.height
        let swapped = orientation == .left || orientation == .right
        // The far sentinel is assigned only to invalid or out-of-range sensor samples.
        let holes = raster.values.contains(Self.far)
        func ranges(count: Int, horizontal: Bool) -> [Range<Int>] {
            let alongX = horizontal != swapped
            let limit = alongX ? raster.width : raster.height
            func sensor(_ coordinate: Double) -> Double {
                let p = coordinate / Double(count)
                let point = film.sensorPoint(horizontal ? CameraPoint(x: p, y: 0) : CameraPoint(x: 0, y: p))
                return alongX ? point.x : Double(limit) - point.y
            }
            return (0..<count).map { index in
                let center = Double(index) + 0.5
                if !enlarged {
                    let pixel = min(limit - 1, max(0, Int(floor(sensor(center)))))
                    return pixel..<(pixel + 1)
                }
                let a = sensor(center - 1), b = sensor(center + 1)
                return max(0, Int(floor(min(a, b))))..<min(limit, Int(ceil(max(a, b))))
            }
        }
        let columns = holes ? ranges(count: width, horizontal: true) : []
        let rows = holes ? ranges(count: height, horizontal: false) : []
        func valid(_ x: Int, _ y: Int) -> Bool {
            if !holes { return true }
            for row in swapped ? columns[x] : rows[y] {
                for column in swapped ? rows[y] : columns[x] {
                    if raster.values[row * raster.width + column] == Self.far { return false }
                }
            }
            return true
        }

        var meters = [Float](repeating: 0, count: width * height)
        for y in 0..<height {
            let row = (2 * y + 1) * normalized.height / (2 * height)
            for x in 0..<width where valid(x, y) {
                let column = (2 * x + 1) * normalized.width / (2 * width)
                let z = normalized.values[row * normalized.width + column] * Self.far
                if z > 0, z <= Float(CameraDistance.farthest) { meters[y * width + x] = z }
            }
        }
        return meters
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

    func visibility(_ distance: CameraDistance) -> ScalarRaster {
        map { Float(distance.visibility(at: Double($0) * Double(DepthImage.far))) }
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
