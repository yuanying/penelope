import CoreGraphics
import CoreImage
import Foundation
import PenelopeCore

struct ShadowSilhouette {
    let original: CGImage
    private let width, height, padding: Int
    private let levels: [ScalarRaster]

    init(_ original: CGImage, context: CIContext) {
        self.original = original
        let height = min(384, original.height)
        let width = max(1, Int((Double(original.width * height) / Double(original.height)).rounded()))
        let padding = Int(ceil(0.12 * Double(height)))
        self.width = width
        self.height = height
        self.padding = padding
        let bounds = CGRect(x: 0, y: 0, width: width + 2 * padding, height: height + 2 * padding)
        let rect = CGRect(x: padding, y: padding, width: width, height: height)
        let sprite = CIImage(cgImage: original).fitted(to: rect)
        let alpha = CIImage(color: .white).cropped(to: bounds).masked(by: sprite)
            .composited(over: CIImage(color: .black).cropped(to: bounds))
        levels = [0, 0.01, 0.02, 0.04].map { fraction in
            let blurred = fraction == 0 ? alpha : alpha.applyingFilter("CIGaussianBlur",
                parameters: [kCIInputRadiusKey: fraction * Double(height)])
            return ScalarRaster(reading: blurred, bounds: bounds, context: context)
        }
    }

    func sample(s: Float, t: Float, sigma: Float) -> Float {
        let u = Float(padding) + s * Float(width) - 0.5
        let v = Float(padding) + t * Float(height) - 0.5
        let stride = width + 2 * padding
        guard u >= -0.5, v >= -0.5, u < Float(stride) - 0.5, v < Float(height + 2 * padding) - 0.5 else { return 0 }
        let x = Int(floor(u)), y = Int(floor(v))
        let dx = u - Float(x), dy = v - Float(y)
        let index = y * stride + x
        func bilinear(_ raster: ScalarRaster) -> Float {
            func horizontal(_ row: Int, _ offset: Int) -> Float {
                guard row >= 0, row < raster.height else { return 0 }
                let a = x < 0 ? 0 : raster.values[offset]
                let b = x + 1 >= stride ? 0 : raster.values[offset + 1]
                return a + dx * (b - a)
            }
            let a = horizontal(y, index), b = horizontal(y + 1, index + stride)
            return a + dy * (b - a)
        }
        let low = sigma < 0.01 ? 0 : (sigma < 0.02 ? 1 : 2)
        let fraction = low == 2 ? (sigma - 0.02) / 0.02 : sigma / 0.01 - Float(low)
        let a = bilinear(levels[low]), b = bilinear(levels[low + 1])
        return a + fraction * (b - a)
    }
}

struct CameraProjection {
    private let lens: CameraCalibration
    private let xRay, yRay, meters: [Float]
    private let direction: SIMD3<Float>
    private let normalized: ScalarRaster

    init?(source: DepthImage, normalized: ScalarRaster, direction: SIMD3<Float>) {
        let scale = min(1, 1280 / normalized.extent.height)
        let width = max(1, Int((normalized.extent.width * scale).rounded()))
        let height = max(1, Int((normalized.extent.height * scale).rounded()))
        guard direction.z < -0.001, let lens = source.calibration?.projected(orientation: source.orientation,
            grid: CGSize(width: width, height: height)) else { return nil }
        self.lens = lens
        self.direction = direction
        self.normalized = normalized
        xRay = (0..<width).map { (Float($0) + 0.5 - lens.cx) / lens.fx }
        yRay = (0..<height).map { (Float($0) + 0.5 - lens.cy) / lens.fy }
        meters = source.projectionDepth(normalized, width: width, height: height)
    }

    func cast(_ sprite: ShadowSilhouette, rect: CameraRect, distance: CameraDistance) -> CIImage? {
        let d = Float(distance.meters)
        let width = Float(xRay.count), height = Float(yRay.count)
        let left = (Float(rect.x) * width - lens.cx) * d / lens.fx
        let top = (Float(rect.y) * height - lens.cy) * d / lens.fy
        let boardWidth = Float(rect.width) * width * d / lens.fx
        let boardHeight = Float(rect.height) * height * d / lens.fy
        guard boardWidth > 0, boardHeight > 0, boardWidth.isFinite, boardHeight.isFinite else { return nil }

        var values = [Float](repeating: 0, count: meters.count)
        for y in yRay.indices {
            for x in xRay.indices {
                let index = y * xRay.count + x
                let z = meters[index]
                guard z > d else { continue }
                let travel = (d - z) / direction.z
                let s = (xRay[x] * z + travel * direction.x - left) / boardWidth
                let t = (yRay[y] * z + travel * direction.y - top) / boardHeight
                let sigma = min(0.04, 0.03 * travel / boardHeight)
                values[index] = 0.28 * sprite.sample(s: s, t: t, sigma: sigma)
            }
        }
        let grid = ScalarRaster(width: xRay.count, height: yRay.count, values: values)
        guard grid.extent != normalized.extent else { return grid.image }
        let behind = normalized.map { value -> Float in
            let z = value * DepthImage.far
            return d < z && z <= Float(CameraDistance.farthest) ? 1 : 0
        }
        return grid.image.fitted(to: normalized.extent, extendEdges: true).applyingFilter("CIBlendWithMask", parameters: [
            kCIInputMaskImageKey: behind.image,
            kCIInputBackgroundImageKey: CIImage(color: .black).cropped(to: normalized.extent),
        ])
    }
}
