import CoreGraphics
import CoreImage
import PenelopeCore
@testable import PenelopeDepth
import XCTest

extension CameraDepthTests {
    private var lens: CameraCalibration {
        CameraCalibration(fx: 96, fy: 96, cx: 48, cy: 64, reference: portrait.size)
    }
    private var person: CameraRect { .init(x: 0.26, y: 0.2, width: 0.2, height: 0.62) }

    private func shadow(_ rect: CameraRect, on frame: CameraDepthFrame, light: CameraLight = .init(),
        gravity: CameraGravity? = nil) throws -> CGImage {
        let white = CIImage(color: .white).cropped(to: portrait)
        let image = try XCTUnwrap(context.createCGImage(white, from: portrait))
        let layer = CameraPreviewMasks.Layer(id: "one", image: image, rect: rect, distance: distance,
            shadow: CameraShadow(figureRect: rect, distance: distance))
        let result = CameraPreviewMasks().update(video: white, orientation: .up, mirrored: false,
            depth: frame, gravity: gravity, layers: [layer], light: light, matchLight: false, time: 0)
        return try XCTUnwrap(result.shadow)
    }

    func testLeftLightCastsOntoFloorThenUpTheWall() throws {
        let frame = try depth(96, 128, calibration: lens) { _, y in
            y < 64 ? 2.45 : min(2.45, 76.8 / (Float(y) + 0.5 - 64))
        }
        let image = try shadow(person, on: frame)
        XCTAssertEqual(pixel(image, x: 212.0 / 480, y: 484.0 / 640).a, 71, accuracy: 8)
        XCTAssertEqual(pixel(image, x: 247.0 / 480, y: 397.0 / 640).a, 71, accuracy: 5)
        XCTAssertLessThan(pixel(image, x: 0.18, y: 0.62).a, 2)
    }

    func testRotatedCroppedWallUsesOffCenterPrincipalPoint() throws {
        let calibration = CameraCalibration(fx: 100, fy: 90, cx: 60, cy: 30, reference: CGSize(width: 160, height: 96))
        let frame = try depth(40, 24, orientation: .right, calibration: calibration) { _, _ in 3 }
        let rect = CameraRect(x: 0.32, y: 0.22, width: 0.08, height: 0.16)
        let image = try shadow(rect, on: frame, light: .init(a: 0, h: 45))
        // (34.56, 38.4) at 2 m projects about (66, 44) onto (45.04, 73.6) at 3 m.
        XCTAssertGreaterThan(pixel(image, x: 45.0 / 96, y: 74.0 / 128).a, 55)
        XCTAssertLessThan(pixel(image, x: 39.0 / 96, y: 80.0 / 128).a, 5)
    }

    func testPitchDownMeasuresElevationFromTheFloor() throws {
        let wall = try depth(calibration: lens) { _, _ in 3 }
        let rect = CameraRect(x: 0.4, y: 0.43, width: 0.2, height: 0.14)
        let image = try shadow(rect, on: wall, light: .init(a: 0, h: 45), gravity: .init(x: 0, y: -0.866, z: -0.5))
        XCTAssertGreaterThan(pixel(image, x: 0.5, y: 0.567).a, 60)
        XCTAssertLessThan(pixel(image, x: 0.5, y: 0.75).a, 2)
    }

    func testJustInFrontOfBoardHasNoCastShadowEvenWithinOcclusionMargin() throws {
        let wall = try depth(calibration: lens) { _, _ in 1.95 }
        let image = try shadow(full, on: wall)
        XCTAssertEqual(pixel(image, x: 0.5, y: 0.5).a, 0)
        XCTAssertGreaterThan(pixel(image, x: 0.5, y: 0.74).a, 60)
    }

    func testRayPointingAwayKeepsOnlyGroundShadow() throws {
        let wall = try depth(calibration: lens) { _, _ in 2.05 }
        let image = try shadow(full, on: wall, gravity: .init(x: 0, y: 0, z: 1))
        XCTAssertEqual(pixel(image, x: 0.5, y: 0.5).a, 0)
        XCTAssertGreaterThan(pixel(image, x: 0.5, y: 0.74).a, 60)
    }

    func testTransparentGapLetsLightReachTheWall() throws {
        let frame = try depth(calibration: lens) { _, _ in 2.45 }
        let gap = CIImage(color: .white).cropped(to: CGRect(x: 30, y: 0, width: 36, height: 128))
        let figure = CIImage(color: .white).cropped(to: portrait).applyingFilter("CISourceOutCompositing",
            parameters: [kCIInputBackgroundImageKey: gap]).cropped(to: portrait)
        let layer = PhotoLayer(bytes: try encode(figure, type: .png), rect: person, distance: distance,
            shadow: CameraShadow(figureRect: person, distance: distance))
        let photo = try render([layer], depth: frame)
        XCTAssertGreaterThan(pixel(photo, x: 0.515, y: 0.62).g, 235)
        XCTAssertLessThan(pixel(photo, x: 0.57, y: 0.62).g, 220)
    }

    func testVisibilityScalesTheStrongerShadowOnlyOnce() throws {
        let preview = CameraPreviewMasks()
        let front = try depth(calibration: lens) { _, _ in 1.2 }
        let wall = try depth(calibration: lens) { _, _ in 2.05 }
        let white = CIImage(color: .white).cropped(to: portrait)
        let layer = CameraPreviewMasks.Layer(id: "one", image: try XCTUnwrap(context.createCGImage(white, from: portrait)),
            rect: full, distance: distance, shadow: CameraShadow(figureRect: full, distance: distance))
        _ = preview.update(video: white, orientation: .up, mirrored: false, depth: front, layers: [layer], time: 0)
        let result = preview.update(video: white, orientation: .up, mirrored: false, depth: wall, layers: [layer], time: 0.1)
        let image = try XCTUnwrap(result.shadow)
        XCTAssertEqual(pixel(image, x: 0.5, y: 0.735).a, 57, accuracy: 5)
        XCTAssertEqual(pixel(image, x: 0.5, y: 0.5).a, 36, accuracy: 3)
    }

    func testEdgeAtImageBoundaryFadesIntoTransparentPadding() throws {
        let wall = try depth(calibration: lens) { _, _ in 4 }
        let image = try shadow(full, on: wall, light: .init(a: 0, h: 15))
        let edge = pixel(image, x: 0.625, y: 0.60).a
        let beyond = pixel(image, x: 0.635, y: 0.60).a
        XCTAssertGreaterThan(edge, beyond)
        XCTAssertGreaterThan(beyond, 2)
        XCTAssertEqual(pixel(image, x: 0.68, y: 0.60).a, 0)
    }

    func testMoreDistantWallSoftensTheSamePhysicalEdge() throws {
        let light = CameraLight(a: 0, h: 15)
        let near = try shadow(full, on: depth(calibration: lens) { _, _ in 2.1 }, light: light)
        let far = try shadow(full, on: depth(calibration: lens) { _, _ in 4 }, light: light)
        func contrast(_ image: CGImage, z: Double) -> Int {
            pixel(image, x: 0.5 + 0.47 / z, y: 0.55).a - pixel(image, x: 0.5 + 0.53 / z, y: 0.55).a
        }
        XCTAssertGreaterThan(contrast(near, z: 2.1), contrast(far, z: 4) + 10)
    }

    func testUpscaledPhotoShadowRejectsHolesAndOutOfRangeDepth() throws {
        let wall = try depth(192, 256, calibration: lens) { x, _ in
            if (92...95).contains(x) { return .nan }
            if (104...107).contains(x) { return 5.1 }
            return 2.45
        }
        let photo = CIImage(color: .white).cropped(to: CGRect(x: 0, y: 0, width: 1008, height: 1344))
        let image = try render([figure(rect: person, shadow: true)], depth: wall, photo: encode(photo, type: .jpeg))
        XCTAssertLessThan(pixel(image, x: 0.52, y: 0.62).g, 205)
        for x in [92.2, 95.8, 104.2, 107.8] {
            XCTAssertGreaterThan(pixel(image, x: x / 192, y: 0.62).g, 242)
        }
    }

    func testOverlappingShadowsDarkenTheWallOnlyOnce() throws {
        let frame = try depth(calibration: lens) { _, _ in 2.45 }
        let layer = try figure(rect: person, shadow: true)
        let image = try render([layer, layer], depth: frame)
        XCTAssertEqual(pixel(image, x: 0.52, y: 0.62).g, 184, accuracy: 8)
    }

    func testShadowNeverDarkensAnotherFigure() throws {
        let frame = try depth(calibration: lens) { _, _ in 2.45 }
        let behind = try figure(rect: .init(x: 0.2, y: 0.4, width: 0.5, height: 0.55), color: .blue)
        let image = try render([behind, figure(rect: person, shadow: true)], depth: frame)
        XCTAssertGreaterThan(pixel(image, x: 0.52, y: 0.62).b, 235)
        XCTAssertGreaterThan(pixel(image, x: 0.36, y: 0.83).b, 230)
    }

    func testNearContourClipsCastShadowBeyondDepthEdge() throws {
        let frame = try depth(96, 128, calibration: lens) { x, _ in x < 48 ? 1.2 : 2.45 }
        let layer = try figure(rect: person, shadow: true)
        let near = try visionMask(x: 0, y: 0, width: 52, height: 128)
        let image = try render([layer], depth: frame, outlines: [near])
        XCTAssertGreaterThan(pixel(image, x: 0.525, y: 0.62).g, 235)
        XCTAssertLessThan(pixel(image, x: 0.565, y: 0.62).g, 220)
    }
}
