import CoreGraphics
import Foundation
import ImageIO
import PenelopeCore
import simd

public struct CameraGravity: Sendable {
    fileprivate let up: SIMD3<Float>

    /// Device axes, with age in seconds at the frame or shutter, not at compositing time.
    public init(x: Double, y: Double, z: Double, age: TimeInterval = 0) {
        let vector = SIMD3<Float>(Float(-x), Float(y), Float(z))
        let length = simd_length(vector)
        up = (0...0.5).contains(age) && length.isFinite && length > 1e-6 ? vector / length : [0, -1, 0]
    }
}

extension CameraLight {
    func direction(gravity: CameraGravity?) -> SIMD3<Float> {
        let up = gravity?.up ?? [0, -1, 0]
        let horizontal = SIMD3<Float>(1, 0, 0) - up * up.x
        let right, front: SIMD3<Float>
        if simd_length(horizontal) < 0.01 {
            front = simd_normalize(SIMD3<Float>(0, 0, -1) + up * up.z)
            right = simd_cross(up, front)
        } else {
            right = simd_normalize(horizontal)
            front = simd_cross(right, up)
        }
        let azimuth = Float(a * .pi / 180)
        let elevation = Float(h * .pi / 180)
        let bearing = sin(azimuth) * right + cos(azimuth) * front
        return cos(elevation) * bearing + sin(elevation) * up
    }
}

public struct CameraCalibration: Sendable {
    let fx, fy, cx, cy: Float
    let reference: CGSize

    public init(fx: Float, fy: Float, cx: Float, cy: Float, reference: CGSize) {
        self.fx = fx
        self.fy = fy
        self.cx = cx
        self.cy = cy
        self.reference = reference
    }

    func projected(orientation: CGImagePropertyOrientation, grid: CGSize) -> Self? {
        guard [.up, .down, .left, .right].contains(orientation),
            reference.width.isFinite, reference.height.isFinite, reference.width > 0, reference.height > 0,
            fx > 0, fy > 0 else { return nil }
        let film = CameraFilm(CGRect(origin: .zero, size: reference), orientation: orientation)
        let center = CGPoint(x: CGFloat(cx), y: reference.height - CGFloat(cy)).applying(film.transform)
        let focal = CGSize(width: CGFloat(fx), height: CGFloat(fy)).applying(film.transform)
        let sx = grid.width / film.extent.width, sy = grid.height / film.extent.height
        let result = Self(fx: Float(abs(focal.width) * sx), fy: Float(abs(focal.height) * sy),
            cx: Float(center.x * sx), cy: Float((film.extent.height - center.y) * sy), reference: grid)
        guard result.fx > 0, result.fy > 0, result.fx.isFinite, result.fy.isFinite,
            result.cx.isFinite, result.cy.isFinite else { return nil }
        return result
    }
}
