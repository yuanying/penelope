import CoreGraphics
import ImageIO
import PenelopeCore
@testable import PenelopeDepth
import XCTest

final class CameraLightGeometryTests: XCTestCase {
    func testStaleOrInvalidGravityUsesLevelPortraitLight() {
        let light = CameraLight(a: 0, h: 30)
        for gravity: CameraGravity? in [nil, .init(x: 1, y: 0, z: 0, age: 0.51),
            .init(x: 0, y: .nan, z: 1), .init(x: 0, y: 0, z: 1e-12)] {
            let ray = light.direction(gravity: gravity)
            XCTAssertEqual(ray.y, -0.5, accuracy: 0.001)
            XCTAssertEqual(ray.z, -0.866, accuracy: 0.001)
        }
    }

    func testVerticalScreenRightStillGivesAHorizontalBearing() {
        let ray = CameraLight(a: 45, h: 45).direction(gravity: .init(x: 1, y: 0, z: 0))
        XCTAssertEqual(ray.x, -0.707, accuracy: 0.001)
        XCTAssertEqual(ray.y, -0.5, accuracy: 0.001)
        XCTAssertEqual(ray.z, -0.5, accuracy: 0.001)
    }

    func testOffCenterCalibrationFollowsFilmRotationAndCenterCrop() throws {
        let lens = CameraCalibration(fx: 100, fy: 90, cx: 60, cy: 30, reference: CGSize(width: 160, height: 96))
        let grid = CGSize(width: 48, height: 64)
        let right = try XCTUnwrap(lens.projected(orientation: .right, grid: grid))
        XCTAssertEqual(right.cx, 33, accuracy: 0.001)
        XCTAssertEqual(right.cy, 22, accuracy: 0.001)
        XCTAssertEqual(right.fx, 45, accuracy: 0.001)
        XCTAssertEqual(right.fy, 50, accuracy: 0.001)
        let left = try XCTUnwrap(lens.projected(orientation: .left, grid: grid))
        XCTAssertEqual(left.cx, 15, accuracy: 0.001)
        XCTAssertEqual(left.cy, 42, accuracy: 0.001)
    }

    func testMirroredOrInvalidCalibrationCannotProject() {
        let grid = CGSize(width: 48, height: 64)
        let lens = CameraCalibration(fx: 40, fy: 42, cx: 24, cy: 32, reference: grid)
        XCTAssertNil(lens.projected(orientation: .upMirrored, grid: grid))
        let invalid = CameraCalibration(fx: 0, fy: 42, cx: 24, cy: 32, reference: grid)
        XCTAssertNil(invalid.projected(orientation: .up, grid: grid))
    }
}
