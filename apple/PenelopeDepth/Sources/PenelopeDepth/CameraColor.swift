import CoreGraphics
import CoreImage
import Foundation
import PenelopeCore
import simd

struct FilmColor {
    static let sRGB = CGColorSpace(name: CGColorSpace.sRGB)!
    static let context = CIContext(options: [.workingColorSpace: sRGB, .cacheIntermediates: false])
    typealias RGB = SIMD3<Float>

    let average: RGB
    private let cells: [RGB]

    init?(_ film: CIImage) {
        let bounds = film.extent
        guard !bounds.isEmpty, !bounds.isInfinite else { return nil }
        var width = Int(bounds.width.rounded()), height = Int(bounds.height.rounded())
        guard width > 0, height > 0 else { return nil }
        var reduced = film.fitted(to: CGRect(x: 0, y: 0, width: width, height: height), extendEdges: true)
        // Each bilinear sample halfway between four pixel centers averages their equal areas.
        while width >= 96, height >= 128, width.isMultiple(of: 2), height.isMultiple(of: 2) {
            width /= 2
            height /= 2
            reduced = reduced.clampedToExtent().samplingLinear()
                .transformed(by: CGAffineTransform(scaleX: 0.5, y: 0.5), highQualityDownsample: false)
                .cropped(to: CGRect(x: 0, y: 0, width: width, height: height))
        }
        var pixels = [SIMD4<UInt8>](repeating: .zero, count: width * height)
        pixels.withUnsafeMutableBytes { bytes in
            Self.context.render(reduced, toBitmap: bytes.baseAddress!, rowBytes: width * 4,
                bounds: reduced.extent, format: .RGBA8, colorSpace: Self.sRGB)
        }
        guard pixels.contains(where: { $0.w != 0 }) else { return nil }

        // Integer overlap lengths in 1/48 and 1/64 pixels include fractional cell edges.
        var cells = [RGB]()
        cells.reserveCapacity(48 * 64)
        for row in 0..<64 {
            let top = row * height, bottom = top + height
            for column in 0..<48 {
                let left = column * width, right = left + width
                var sum = SIMD4<Float>.zero
                for y in (top / 64)...((bottom - 1) / 64) {
                    let dy = min(bottom, (y + 1) * 64) - max(top, y * 64)
                    var line = SIMD4<Int32>.zero
                    for x in (left / 48)...((right - 1) / 48) {
                        let dx = min(right, (x + 1) * 48) - max(left, x * 48)
                        line &+= SIMD4<Int32>(truncatingIfNeeded: pixels[y * width + x]) &* Int32(dx)
                    }
                    sum += SIMD4<Float>(line) * Float(dy)
                }
                cells.append(RGB(sum.x, sum.y, sum.z) / Float(width * height * 255))
            }
        }
        self.cells = cells
        average = cells.reduce(.zero, +) / Float(cells.count)
    }

    func around(_ rect: CameraRect) -> RGB {
        let inner = CGRect(x: rect.x, y: rect.y, width: rect.width, height: rect.height)
        let outer = inner.insetBy(dx: -0.2 * rect.width, dy: -0.2 * rect.height)
        var sum = RGB.zero, count = 0
        for i in cells.indices {
            let point = CGPoint(x: (Double(i % 48) + 0.5) / 48, y: (Double(i / 48) + 0.5) / 64)
            if outer.contains(point), !inner.contains(point) {
                sum += cells[i]
                count += 1
            }
        }
        return count < 16 ? average : sum / Float(count)
    }

    static func gain(average: RGB, nearby: RGB) -> RGB {
        let weights = RGB(0.2126, 0.7152, 0.0722)
        let stops = log2(max(simd_dot(average, weights), 0.01) / 0.5)
        let exposure = exp2(0.4 * min(0.6, max(-0.8, stops)))
        let color = 0.7 * average + 0.3 * nearby
        let brightness = simd_dot(color, weights)
        let offset = (color - brightness) / max(brightness, 0.2)
        let tint = 1 + 0.4 * simd_clamp(offset, RGB(repeating: -0.25), RGB(repeating: 0.25))
        return simd_clamp(exposure * tint, RGB(repeating: 0.75), RGB(repeating: 1.25))
    }
}

extension CIImage {
    func matching(_ gain: FilmColor.RGB) -> CIImage {
        applyingFilter("CIColorMatrix", parameters: [
            "inputRVector": CIVector(x: CGFloat(gain.x), y: 0, z: 0, w: 0),
            "inputGVector": CIVector(x: 0, y: CGFloat(gain.y), z: 0, w: 0),
            "inputBVector": CIVector(x: 0, y: 0, z: CGFloat(gain.z), w: 0),
        ]).applyingFilter("CIColorClamp")
    }
}

struct PreviewColor {
    private var lastSample: TimeInterval?
    private var sample: FilmColor?
    private var average = FilmColor.RGB.zero
    private var weight: Float = 1
    private struct Band {
        let rect: CameraRect
        let previous: FilmColor.RGB?
        let local: FilmColor.RGB
    }
    private var nearby: [String: Band] = [:]
    private typealias Entry = (original: CGImage, gain: FilmColor.RGB, image: CGImage)
    private var cache: [String: Entry] = [:]

    mutating func images(film: CIImage, layers: [CameraPreviewMasks.Layer], time: TimeInterval) -> [String: CGImage] {
        let elapsed = lastSample.map { time - $0 }
        let measure = elapsed.map { $0 >= 0.1 } ?? true
        if measure {
            weight = Float(elapsed.map { -expm1(-$0 / 0.30) } ?? 1)
            sample = FilmColor(film)
            if let sample {
                average += weight * (sample.average - average)
                lastSample = time
            }
        }
        guard let sample else { self = Self(); return [:] }
        var next: [String: Entry] = [:]
        var bands: [String: Band] = [:]
        for layer in layers {
            let old = nearby[layer.id]
            let band: Band
            if !measure, let old, old.rect == layer.rect {
                band = old
            } else {
                let prior = measure ? old?.local : old?.previous
                let color = sample.around(layer.rect)
                let local = prior.map { $0 + weight * (color - $0) } ?? color
                band = Band(rect: layer.rect, previous: prior, local: local)
            }
            bands[layer.id] = band
            let gain = FilmColor.gain(average: average, nearby: band.local)
            if let entry = cache[layer.id], entry.original === layer.image, entry.gain == gain {
                next[layer.id] = entry
            } else {
                let sprite = CIImage(cgImage: layer.image).matching(gain)
                if let image = FilmColor.context.createCGImage(sprite, from: sprite.extent, format: .RGBA8,
                    colorSpace: FilmColor.sRGB) {
                    next[layer.id] = (layer.image, gain, image)
                }
            }
        }
        cache = next
        nearby = bands
        return next.mapValues(\.image)
    }
}
