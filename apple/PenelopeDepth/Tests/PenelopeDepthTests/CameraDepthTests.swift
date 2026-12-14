import CoreGraphics
import CoreImage
import CoreVideo
import Foundation
import ImageIO
import PenelopeCore
@testable import PenelopeDepth
import UniformTypeIdentifiers
import XCTest

final class CameraDepthTests: XCTestCase {
    let distance = CameraDistance(meters: 2)
    let context = CIContext(options: [.workingColorSpace: NSNull()])
    let portrait = CGRect(x: 0, y: 0, width: 96, height: 128)
    let full = CameraRect(x: 0.25, y: 0.25, width: 0.5, height: 0.5)

    func testRotatedCropAlignsProbeAndPreviewWithSensorCorner() throws {
        let frame = try depth(32, 20, orientation: .right) { x, y in x < 9 && y < 9 ? 1.2 : 3 }
        let filmPoint = CameraPoint(x: 0.8, y: 0.12)
        guard case .meters(let meters) = CameraDepthFrame.read(at: filmPoint, in: frame) else {
            return XCTFail("Expected depth from the rotated sensor corner")
        }
        XCTAssertEqual(meters, 1.2, accuracy: 0.0001)

        let video = CIImage(color: .white).cropped(to: CGRect(x: 0, y: 0, width: 32, height: 20))
        let mask = try XCTUnwrap(CameraPreviewMasks().update(video: video, depth: frame, layers: [("figure", distance)])["figure"])
        XCTAssertLessThan(pixel(mask, x: filmPoint.x, y: filmPoint.y).a, 20)
        XCTAssertGreaterThan(pixel(mask, x: 0.2, y: 0.12).a, 235)
    }

    func testPhotoEXIFOrientationAlignsDepthAtRotatedCorner() throws {
        let frame = try depth(32, 20, orientation: .right) { x, y in x < 9 && y < 9 ? 1.2 : 3 }
        let sensor = CIImage(color: .blue).cropped(to: CGRect(x: 0, y: 52, width: 36, height: 28))
            .composited(over: CIImage(color: .white).cropped(to: CGRect(x: 0, y: 0, width: 128, height: 80)))
        let photo = try encode(sensor, type: .jpeg, orientation: .right)
        let layer = try figure(rect: CameraRect(x: 0, y: 0, width: 1, height: 1))
        let image = try render([layer], depth: frame, photo: photo)
        let corner = pixel(image, x: 0.8, y: 0.12)
        XCTAssertGreaterThan(corner.b, 230)
        XCTAssertLessThan(corner.r, 30)
        XCTAssertLessThan(pixel(image, x: 0.2, y: 0.12).g, 30)
    }

    func testProbeTakesMedianOfFiveByFiveIgnoringInvalidValues() throws {
        let frame = try depth(9, 12) { x, y in
            guard (2...6).contains(x), (4...8).contains(y) else { return 4 }
            let index = (y - 4) * 5 + x - 2
            switch index {
            case 0..<5: return .nan
            case 5..<10: return 0
            case 10..<16: return 1
            case 16...22: return 2.5
            default: return 5
            }
        }
        XCTAssertEqual(CameraDepthFrame.read(at: .init(x: 0.5, y: 0.5), in: frame), .meters(2.5))
    }

    func testProbeWithOnlyEightValidSamplesIsBeyond() throws {
        let frame = try depth(9, 12) { x, y in y >= 4 && y <= 5 && x >= 2 && x <= 5 ? 2 : -.infinity }
        XCTAssertEqual(CameraDepthFrame.read(at: .init(x: 0.5, y: 0.5), in: frame), .beyond)
    }

    func testProbePastLidarRangeIsBeyond() throws {
        let frame = try depth(9, 12) { _, _ in 5.25 }
        XCTAssertEqual(CameraDepthFrame.read(at: .init(x: 0.5, y: 0.5), in: frame), .beyond)
    }

    func testProbeWithoutDepthHasNoReading() {
        XCTAssertEqual(CameraDepthFrame.read(at: .init(x: 0.5, y: 0.5), in: nil), .none)
    }

    func testPhotoBoxHidesOnlyThePartOfTheFigureBehindIt() throws {
        let frame = try depth { x, _ in x < 12 ? 1.2 : 3 }
        let image = try render([figure()], depth: frame)
        XCTAssertGreaterThan(pixel(image, x: 0.35, y: 0.5).g, 230)
        XCTAssertLessThan(pixel(image, x: 0.65, y: 0.5).g, 30)
    }

    func testFloorAtFigureDistanceLeavesFeetAndShadowVisible() throws {
        let frame = try depth { _, _ in 2 }
        let image = try render([figure(shadow: true)], depth: frame)
        XCTAssertLessThan(pixel(image, x: 0.5, y: 0.71).g, 30)
        XCTAssertLessThan(pixel(image, x: 0.5, y: 0.77).g, 225)
    }

    func testFootShadowDarkensOnlyNearbyFloorAndHidesBehindBox() throws {
        let frame = try depth { x, _ in x < 12 ? 1.2 : 3 }
        let image = try render([figure(shadow: true)], depth: frame)
        XCTAssertGreaterThan(pixel(image, x: 0.45, y: 0.77).g, 235)
        XCTAssertLessThan(pixel(image, x: 0.55, y: 0.77).g, 225)
        XCTAssertGreaterThan(pixel(image, x: 0.85, y: 0.77).g, 240)
    }

    func testGroundShadowAcceptsAVisibilityMaskAtPreviewResolution() throws {
        let shadow = CameraShadow(figureRect: full, distance: distance)
        let maskBounds = CGRect(x: 0, y: 0, width: 48, height: 64)
        let mask = CIImage(color: .white).cropped(to: CGRect(x: 24, y: 0, width: 24, height: 64))
            .composited(over: CIImage(color: .clear).cropped(to: maskBounds))
        let image = CameraGroundShadow.image(shadow, in: portrait, visibility: mask)
        let pixels = try XCTUnwrap(context.createCGImage(image, from: portrait))
        let y = shadow.rect.y + shadow.rect.height / 2
        XCTAssertLessThan(pixel(pixels, x: 0.46, y: y).a, 5)
        XCTAssertGreaterThan(pixel(pixels, x: 0.54, y: y).a, 60)
    }

    func testGroundShadowReachesTheSpecifiedOpacityAtItsCenter() throws {
        let shadow = CameraShadow(figureRect: full, distance: distance)
        let image = CameraGroundShadow.image(shadow, in: CGRect(x: 0, y: 0, width: 480, height: 640))
        let pixels = try XCTUnwrap(context.createCGImage(image, from: image.extent))
        let center = pixel(pixels, x: 0.5, y: shadow.rect.y + shadow.rect.height / 2)
        XCTAssertEqual(center.a, 115, accuracy: 6)
    }

    func testBeyondRangeBackgroundDoesNotReplaceTheGuidedBoxEdge() throws {
        let beyond = try depth { x, _ in x < 12 ? 1.2 : 6 }
        func mask(boxWidth: Int) throws -> CGImage {
            let box = CIImage(color: .black).cropped(to: CGRect(x: 0, y: 0, width: boxWidth, height: 128))
            let video = box.composited(over: CIImage(color: .white).cropped(to: portrait))
            return try XCTUnwrap(CameraPreviewMasks().update(video: video, depth: beyond,
                layers: [("figure", distance)])["figure"])
        }
        let narrow = try mask(boxWidth: 46), wide = try mask(boxWidth: 50)
        XCTAssertLessThan(pixel(narrow, x: 0.4, y: 0.5).a, 20)
        XCTAssertGreaterThan(pixel(wide, x: 0.6, y: 0.5).a, 235)
        XCTAssertGreaterThan(pixel(narrow, x: 0.49, y: 0.5).a, pixel(wide, x: 0.49, y: 0.5).a + 100)
    }

    func testFarAndInvalidDepthDoNotHideTheFigure() throws {
        let frame = try depth { x, _ in [Float(9), .nan, -.infinity, 0][x / 6] }
        let image = try render([figure(rect: CameraRect(x: 0, y: 0, width: 1, height: 1))], depth: frame)
        for x in [0.125, 0.375, 0.625, 0.875] {
            XCTAssertLessThan(pixel(image, x: x, y: 0.5).g, 30)
        }
    }

    func testUpsamplingInvalidDepthLeavesItsAreaVisibleWithoutLosingNearbyOcclusion() throws {
        let frame = try depth { x, y in (10...13).contains(x) && (12...19).contains(y) ? .nan : 1.2 }
        let image = try render([figure()], depth: frame)
        XCTAssertLessThan(pixel(image, x: 0.50, y: 0.50).g, 30)
        XCTAssertGreaterThan(pixel(image, x: 0.35, y: 0.50).g, 230)
    }

    func testEntirelyNearContourHidesEvenAtAVisibleEdge() throws {
        let frame = try depth { x, _ in x < 12 ? 1.2 : 3 }
        let outline = try visionMask(x: 8, y: 16, width: 42, height: 96)
        let layer = try figure()
        let depthOnly = try render([layer], depth: frame)
        let refined = try render([layer], depth: frame, outlines: [outline])
        XCTAssertLessThan(pixel(depthOnly, x: 0.515, y: 0.5).g, 30)
        XCTAssertGreaterThan(pixel(refined, x: 0.515, y: 0.5).g, 220)
    }

    func testEntirelyFarContourClearsOcclusionAtItsEdge() throws {
        let frame = try depth { x, _ in x < 12 ? 1.2 : 3 }
        let outline = try visionMask(x: 42, y: 16, width: 48, height: 96)
        let layer = try figure()
        let depthOnly = try render([layer], depth: frame)
        let refined = try render([layer], depth: frame, outlines: [outline])
        XCTAssertGreaterThan(pixel(depthOnly, x: 0.45, y: 0.5).g, 230)
        XCTAssertLessThan(pixel(refined, x: 0.45, y: 0.5).g, 40)
    }

    func testPartialFarContourUsesItsOffsetInTheFilm() throws {
        let frame = try depth { x, _ in x < 12 ? 1.2 : 3 }
        let outline = CIImage(color: .white).cropped(to: CGRect(x: 42, y: 16, width: 48, height: 96))
        let image = try render([figure()], depth: frame, outlines: [outline])
        XCTAssertLessThan(pixel(image, x: 0.45, y: 0.5).g, 40)
        XCTAssertGreaterThan(pixel(image, x: 0.35, y: 0.5).g, 230)
    }

    func testStraddlingContourPreservesDepthOcclusion() throws {
        let frame = try depth { x, _ in x < 12 ? 1.2 : 3 }
        let image = try render([figure()], depth: frame, outlines: [contour(x: 18, y: 16, width: 60, height: 96)])
        XCTAssertGreaterThan(pixel(image, x: 0.35, y: 0.5).g, 230)
        XCTAssertLessThan(pixel(image, x: 0.65, y: 0.5).g, 30)
    }

    func testNearContourWinsRegardlessOfOverlapOrder() throws {
        let frame = try depth { x, _ in x < 12 ? 1.2 : 3 }
        let near = contour(x: 8, y: 16, width: 42, height: 96)
        let far = contour(x: 46, y: 16, width: 42, height: 96)
        for outlines in [[near, far], [far, near]] {
            let image = try render([figure()], depth: frame, outlines: outlines)
            XCTAssertGreaterThan(pixel(image, x: 0.505, y: 0.5).g, 220)
        }
    }

    func testPhotoWithoutDepthStillDrawsLayersInOrderWithoutShadows() throws {
        let photo = try render([figure(shadow: true), figure(rect: CameraRect(x: 0.4, y: 0.4, width: 0.2, height: 0.2), color: .blue)])
        XCTAssertEqual(photo.width, 96)
        XCTAssertEqual(photo.height, 128)
        XCTAssertGreaterThan(pixel(photo, x: 0.5, y: 0.5).b, 230)
        XCTAssertGreaterThan(pixel(photo, x: 0.32, y: 0.32).r, 230)
        XCTAssertLessThan(pixel(photo, x: 0.32, y: 0.32).b, 30)
        XCTAssertGreaterThan(pixel(photo, x: 0.5, y: 0.77).g, 240)
    }

    func testUnsupportedDepthFormatFallsBackToFlatPhoto() throws {
        let frame = try depth(format: kCVPixelFormatType_OneComponent32Float) { _, _ in 1.2 }
        let layer = try figure(shadow: true)
        let withDepth = try render([layer], depth: frame)
        let flat = try render([layer])
        XCTAssertEqual(pixel(withDepth, x: 0.5, y: 0.5).g, pixel(flat, x: 0.5, y: 0.5).g)
        XCTAssertEqual(pixel(withDepth, x: 0.5, y: 0.755).g, pixel(flat, x: 0.5, y: 0.755).g)
    }

    func testPreviewBlendsConsecutiveFramesOnlyAtSameLayerDistance() throws {
        let near = try depth { _, _ in 1.2 }
        let far = try depth { _, _ in 3 }
        let video = CIImage(color: .white).cropped(to: portrait)
        let preview = CameraPreviewMasks()
        _ = preview.update(video: video, depth: near, layers: [("figure", distance)])
        let blend = try XCTUnwrap(preview.update(video: video, depth: far, layers: [("figure", distance)])["figure"])
        XCTAssertEqual(pixel(blend, x: 0.5, y: 0.5).a, 128, accuracy: 3)
        let reset = try XCTUnwrap(preview.update(video: video, depth: near,
            layers: [("figure", CameraDistance(meters: 2.5))])["figure"])
        XCTAssertLessThan(pixel(reset, x: 0.5, y: 0.5).a, 5)
    }

    func depth(_ width: Int = 24, _ height: Int = 32, orientation: CGImagePropertyOrientation = .up,
        format: OSType = kCVPixelFormatType_DepthFloat32, calibration: CameraCalibration? = nil,
        values: (Int, Int) -> Float) throws -> CameraDepthFrame {
        let pixels = try pixelBuffer(width, height, format: format, values: values)
        return CameraDepthFrame(pixels: pixels, orientation: orientation, calibration: calibration)
    }

    func testPreviewRedrawDoesNotBlendTheSameDepthTwice() throws {
        let preview = CameraPreviewMasks()
        let near = try depth { _, _ in 1 }
        let wall = try depth { _, _ in 3 }
        let video = CIImage(color: .white).cropped(to: portrait)
        let layer = CameraPreviewMasks.Layer(id: "one", image: try XCTUnwrap(context.createCGImage(video, from: portrait)),
            rect: full, distance: distance)
        _ = preview.update(video: video, orientation: .up, mirrored: false, depth: near, layers: [layer], time: 0)
        _ = preview.update(video: video, orientation: .up, mirrored: false, depth: wall, layers: [layer], time: 0.1)
        let redraw = preview.update(video: video, orientation: .up, mirrored: false, depth: wall,
            layers: [layer], light: CameraLight(a: 15), time: 0.1)
        let mask = try XCTUnwrap(redraw.masks[layer.id])
        XCTAssertEqual(pixel(mask, x: 0.5, y: 0.5).a, 128, accuracy: 3)
    }

    private func pixelBuffer(_ width: Int, _ height: Int, format: OSType,
        values: (Int, Int) -> Float) throws -> CVPixelBuffer {
        var buffer: CVPixelBuffer?
        XCTAssertEqual(CVPixelBufferCreate(nil, width, height, format, nil, &buffer), kCVReturnSuccess)
        let pixels = try XCTUnwrap(buffer)
        XCTAssertEqual(CVPixelBufferLockBaseAddress(pixels, []), kCVReturnSuccess)
        defer { CVPixelBufferUnlockBaseAddress(pixels, []) }
        let base = try XCTUnwrap(CVPixelBufferGetBaseAddress(pixels))
        for y in 0..<height {
            let row = (base + y * CVPixelBufferGetBytesPerRow(pixels)).assumingMemoryBound(to: Float.self)
            for x in 0..<width { row[x] = values(x, y) }
        }
        return pixels
    }

    func visionMask(x: Int, y: Int, width: Int, height: Int) throws -> CIImage {
        let pixels = try pixelBuffer(96, 128, format: kCVPixelFormatType_OneComponent32Float) { column, row in
            let filmY = 127 - row
            return (x..<(x + width)).contains(column) && (y..<(y + height)).contains(filmY) ? 1 : 0
        }
        let mask = CIImage(cvPixelBuffer: pixels, options: [.colorSpace: NSNull()])
        // Some Core Image backends already replicate the single channel. Exercise the red-only representation too.
        let zero = CIVector(x: 0, y: 0, z: 0, w: 0)
        return mask.applyingFilter("CIColorMatrix", parameters: ["inputGVector": zero, "inputBVector": zero])
    }

    func figure(rect: CameraRect? = nil, color: CIColor = .red, shadow: Bool = false) throws -> PhotoLayer {
        let rect = rect ?? full
        let sprite = CIImage(color: color).cropped(to: CGRect(x: 0, y: 0, width: 16, height: 16))
        return PhotoLayer(bytes: try encode(sprite, type: .png), rect: rect, distance: distance,
            shadow: shadow ? CameraShadow(figureRect: rect, distance: distance) : nil)
    }

    private func contour(x: Int, y: Int, width: Int, height: Int) -> CIImage {
        CIImage(color: .white).cropped(to: CGRect(x: x, y: y, width: width, height: height))
            .composited(over: CIImage(color: .black).cropped(to: portrait))
    }

    private func whitePhoto(extent: CGRect, orientation: CGImagePropertyOrientation = .up) throws -> Data {
        try encode(CIImage(color: .white).cropped(to: extent), type: .jpeg, orientation: orientation)
    }

    func encode(_ image: CIImage, type: UTType, orientation: CGImagePropertyOrientation = .up) throws -> Data {
        let pixels = try XCTUnwrap(context.createCGImage(image, from: image.extent))
        let data = NSMutableData()
        let destination = try XCTUnwrap(CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(destination, pixels, [kCGImagePropertyOrientation: orientation.rawValue] as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        return data as Data
    }

    func render(_ layers: [PhotoLayer], depth: CameraDepthFrame? = nil, photo: Data? = nil,
        outlines: [CIImage] = [], matchLight: Bool = false, light: CameraLight = .init(),
        gravity: CameraGravity? = nil) throws -> CGImage {
        let bytes = try CameraPhotoCompositor.render(photo ?? whitePhoto(extent: portrait), depth: depth,
            layers: layers, matchLight: matchLight, light: light, gravity: gravity, contours: { _ in outlines })
        let source = try XCTUnwrap(CGImageSourceCreateWithData(try XCTUnwrap(bytes) as CFData, nil))
        return try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil))
    }

    func pixel(_ image: CGImage, x: Double, y: Double) -> (r: Int, g: Int, b: Int, a: Int) {
        let rect = CGRect(x: Int(x * Double(image.width)), y: Int(y * Double(image.height)), width: 1, height: 1)
        let sample = image.cropping(to: rect)!
        var rgba = [UInt8](repeating: 0, count: 4)
        rgba.withUnsafeMutableBytes { bytes in
            let context = CGContext(data: bytes.baseAddress, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            context.draw(sample, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        }
        return (Int(rgba[0]), Int(rgba[1]), Int(rgba[2]), Int(rgba[3]))
    }
}
