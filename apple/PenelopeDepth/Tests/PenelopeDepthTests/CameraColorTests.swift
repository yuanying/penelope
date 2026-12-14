import CoreGraphics
import CoreImage
import PenelopeCore
@testable import PenelopeDepth
import XCTest

extension CameraDepthTests {
    private var gray: CIColor { CIColor(red: 0.5, green: 0.5, blue: 0.5) }

    private func patch(_ color: CIColor, rect: CameraRect) throws -> CameraPreviewMasks.Layer {
        let image = CIImage(color: color).cropped(to: portrait)
        return .init(id: "figure", image: try XCTUnwrap(context.createCGImage(image, from: portrait)), rect: rect)
    }

    func testFilmAveragesFineStripesInsteadOfSamplingCellCenters() throws {
        // Every 8 × 8 cell contains one red column and two green rows, away from its center.
        let tile = CGRect(x: 0, y: 0, width: 8, height: 8)
        let red = CIImage(color: .red).cropped(to: CGRect(x: 0, y: 0, width: 1, height: 8))
        let green = CIImage(color: .green).cropped(to: CGRect(x: 0, y: 0, width: 8, height: 2))
        let pattern = green.composited(over: red).composited(over: CIImage(color: .black).cropped(to: tile))
            .applyingFilter("CIAffineTile").cropped(to: CGRect(x: 0, y: 0, width: 384, height: 512))
        let sampled = try XCTUnwrap(FilmColor(pattern))
        XCTAssertEqual(sampled.average.x, 6.0 / 64, accuracy: 0.002)
        XCTAssertEqual(sampled.around(full).y, 16.0 / 64, accuracy: 0.002)
    }

    func testWarmPhotoTintsOnlyWhenMatchingIsEnabled() throws {
        let wall = CIImage(color: CIColor(red: 0.9, green: 0.5, blue: 0.2)).cropped(to: portrait)
        let photo = try encode(wall, type: .jpeg)
        let layer = try figure(color: gray)
        let on = pixel(try render([layer], photo: photo, matchLight: true), x: 0.5, y: 0.5)
        let off = pixel(try render([layer], photo: photo), x: 0.5, y: 0.5)
        XCTAssertGreaterThan(on.r, on.b + 16)
        XCTAssertEqual(off.r, off.b, accuracy: 3)
    }

    func testFrontPreviewSamplesAfterRotationAndMirroringWithoutDepth() throws {
        let sensor = CIImage(color: CIColor(red: 0.8, green: 0.5, blue: 0.2)).cropped(to: CGRect(x: 0, y: 48, width: 128, height: 48))
            .composited(over: CIImage(color: CIColor(red: 0.2, green: 0.5, blue: 0.8)).cropped(to: CGRect(x: 0, y: 0, width: 128, height: 96)))
        let layer = try patch(gray, rect: .init(x: 0.12, y: 0.25, width: 0.2, height: 0.5))
        let preview = CameraPreviewMasks()
        let back = preview.update(video: sensor, orientation: .right, mirrored: false, depth: nil, layers: [layer], time: 0)
        let front = preview.update(video: sensor, orientation: .right, mirrored: true, depth: nil, layers: [layer], time: 0.1)
        let left = pixel(try XCTUnwrap(back.images[layer.id]), x: 0.5, y: 0.5)
        let mirrored = pixel(try XCTUnwrap(front.images[layer.id]), x: 0.5, y: 0.5)
        XCTAssertGreaterThan(mirrored.r, left.r)
        XCTAssertLessThan(mirrored.b, left.b)
    }

    func testNearbyWallsTintTwoFiguresDifferentlyInOnePhoto() throws {
        let red = CIColor(red: 0.8, green: 0.5, blue: 0.2)
        let blue = CIColor(red: 0.2, green: 0.5, blue: 0.8)
        let wall = CIImage(color: red).cropped(to: CGRect(x: 0, y: 0, width: 48, height: 128))
            .composited(over: CIImage(color: blue).cropped(to: portrait))
        let photo = try render([
            figure(rect: .init(x: 0.1, y: 0.2, width: 0.3, height: 0.6), color: gray),
            figure(rect: .init(x: 0.6, y: 0.2, width: 0.3, height: 0.6), color: gray),
        ], photo: encode(wall, type: .jpeg), matchLight: true)
        let left = pixel(photo, x: 0.25, y: 0.5), right = pixel(photo, x: 0.75, y: 0.5)
        XCTAssertGreaterThan(left.r, left.b + 8)
        XCTAssertGreaterThan(right.b, right.r + 8)
    }

    func testMovingFigureInStillPreviewUsesNewBandWithoutAdvancingTime() throws {
        let preview = CameraPreviewMasks()
        let red = CIColor(red: 0.8, green: 0.5, blue: 0.2)
        let blue = CIColor(red: 0.2, green: 0.5, blue: 0.8)
        let wall = CIImage(color: red).cropped(to: CGRect(x: 0, y: 0, width: 48, height: 128))
            .composited(over: CIImage(color: blue).cropped(to: portrait))
        let original = try patch(gray, rect: full)
        func tint(at x: Double) throws -> Int {
            let layer = CameraPreviewMasks.Layer(id: original.id, image: original.image,
                rect: .init(x: x, y: 0.2, width: 0.3, height: 0.6))
            let frame = preview.update(video: wall, orientation: .up, mirrored: false, depth: nil, layers: [layer], time: 0)
            let color = pixel(try XCTUnwrap(frame.images[layer.id]), x: 0.5, y: 0.5)
            return color.r - color.b
        }
        XCTAssertGreaterThan(try tint(at: 0.1), 8)
        XCTAssertLessThan(try tint(at: 0.6), -8)
    }

    func testTintStaysBoundedAndPreservesTranslucentEdges() throws {
        let layer = try patch(CIColor(red: 1, green: 0.5, blue: 0.5, alpha: 0.5), rect: full)
        for color: CIColor in [.black, .red, .white, .yellow] {
            let frame = CameraPreviewMasks().update(video: CIImage(color: color).cropped(to: portrait),
                orientation: .up, mirrored: false, depth: nil, layers: [layer], time: 0)
            let edge = pixel(try XCTUnwrap(frame.images[layer.id]), x: 0.5, y: 0.5)
            XCTAssertEqual(edge.a, 128, accuracy: 1)
            XCTAssertTrue((95...edge.a).contains(edge.r))
            XCTAssertTrue((47...81).contains(edge.b))
        }
    }

    func testPreviewEasesExposureButPhotoUsesOnlyItsOwnExposure() throws {
        let preview = CameraPreviewMasks()
        let layer = try patch(gray, rect: full)
        func brightness(_ color: CIColor, at time: Double) throws -> Int {
            let frame = preview.update(video: CIImage(color: color).cropped(to: portrait),
                orientation: .up, mirrored: false, depth: nil, layers: [layer], time: time)
            return pixel(try XCTUnwrap(frame.images[layer.id]), x: 0.5, y: 0.5).g
        }
        let start = try brightness(.black, at: 0)
        XCTAssertEqual(try brightness(.white, at: 0.05), start)
        let midpoint = try brightness(.white, at: 0.3)
        let photo = try render([figure(color: gray)], matchLight: true)
        let end = pixel(photo, x: 0.5, y: 0.5).g
        XCTAssertGreaterThan(midpoint, start)
        XCTAssertLessThan(midpoint, end - 4)
        XCTAssertEqual(try brightness(.white, at: 0.9), end, accuracy: 3)
    }
}
