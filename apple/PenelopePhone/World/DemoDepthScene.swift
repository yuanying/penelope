#if DEBUG
    import CoreImage
    import ImageIO
    import PenelopeDepth
    import UIKit
    import UniformTypeIdentifiers

    struct DemoDepthScene {
        let photo: Data
        let video: CIImage
        let depth: CameraDepthFrame

        let gravity = CameraGravity(x: 0, y: -1, z: 0)

        @MainActor static func make(light: Bool) -> Self? {
            let width = 480, height = 640
            let orientation = CGImagePropertyOrientation.right
            let wall = 2.45
            let floorY = light ? (320 + 0.8 * 480 / wall) / Double(height) : 0.57
            let box = CGRect(x: 0.57, y: 0.66, width: 0.17, height: 0.19)
            let gap = CGRect(x: 0.51, y: 0.54, width: 0.035, height: 0.024)
            let desk = [CGRect(x: 0, y: 0.6375, width: 0.448, height: 0.035),
                CGRect(x: 0, y: 0.6725, width: 0.428, height: 0.065),
                CGRect(x: 0.343, y: 0.7375, width: 0.0375, height: 0.128)]

            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            format.opaque = true
            let image = UIGraphicsImageRenderer(size: CGSize(width: height, height: width), format: format).image { drawn in
                let ctx = drawn.cgContext
                ctx.translateBy(x: 0, y: CGFloat(width))
                ctx.rotate(by: -.pi / 2)
                ctx.scaleBy(x: CGFloat(width), y: CGFloat(height))
                func fill(_ box: CGRect, _ rgb: UInt32) {
                    ctx.setFillColor(red: Double(rgb >> 16) / 255, green: Double((rgb >> 8) & 255) / 255,
                        blue: Double(rgb & 255) / 255, alpha: 1)
                    ctx.fill(box)
                }
                fill(CGRect(x: 0, y: 0, width: 1, height: floorY), light ? 0xF2B67F : 0xE3DFD0)
                fill(CGRect(x: 0, y: floorY - 0.035, width: 1, height: 0.035), light ? 0xCE8B59 : 0xC4BEB0)
                fill(CGRect(x: 0.094, y: 0.1, width: 0.273, height: 0.292), 0xF7F2E5)
                fill(CGRect(x: 0.107, y: 0.113, width: 0.247, height: 0.264), 0x99BEC8)
                fill(CGRect(x: 0.225, y: 0.113, width: 0.012, height: 0.264), 0xF7F2E5)
                fill(CGRect(x: 0.107, y: 0.24, width: 0.247, height: 0.012), 0xF7F2E5)
                fill(CGRect(x: 0, y: floorY, width: 1, height: 1 - floorY), 0xBD9E7A)
                ctx.setStrokeColor(red: 0.55, green: 0.41, blue: 0.30, alpha: 0.40)
                ctx.setLineWidth(0.003)
                for x in stride(from: -0.25, through: 1.25, by: 0.25) {
                    ctx.move(to: CGPoint(x: 0.5 + (x - 0.5) * 0.36, y: floorY))
                    ctx.addLine(to: CGPoint(x: x, y: 1))
                }
                for y in [0.622, 0.706, 0.825, 0.967] where y > floorY {
                    ctx.move(to: CGPoint(x: 0, y: y))
                    ctx.addLine(to: CGPoint(x: 1, y: y))
                }
                ctx.strokePath()
                if light {
                    fill(box, 0x698586)
                    fill(CGRect(x: box.minX, y: box.minY, width: box.width, height: 0.025), 0x8BABA8)
                } else {
                    for (box, color) in zip(desk, [0x9C694B, 0x6E482F, 0x6E482F] as [UInt32]) { fill(box, color) }
                }
            }

            let encoded = NSMutableData()
            guard let sensor = image.cgImage,
                let destination = CGImageDestinationCreateWithData(encoded, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
            CGImageDestinationAddImage(destination, sensor, [kCGImagePropertyOrientation: orientation.rawValue,
                kCGImageDestinationLossyCompressionQuality: 0.96] as CFDictionary)
            guard CGImageDestinationFinalize(destination) else { return nil }

            var buffer: CVPixelBuffer?
            guard CVPixelBufferCreate(nil, height, width, kCVPixelFormatType_DepthFloat32, nil, &buffer) == kCVReturnSuccess,
                let buffer, CVPixelBufferLockBaseAddress(buffer, []) == kCVReturnSuccess else { return nil }
            defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
            guard let base = CVPixelBufferGetBaseAddress(buffer) else { return nil }
            let stride = CVPixelBufferGetBytesPerRow(buffer)
            for row in 0..<width {
                let pixels = (base + row * stride).assumingMemoryBound(to: Float.self)
                let x = 1 - (Double(row) + 0.5) / Double(width)
                for col in 0..<height {
                    let y = (Double(col) + 0.5) / Double(height)
                    let point = CGPoint(x: x, y: y)
                    if light {
                        pixels[col] = if box.contains(point) { 1.2 }
                        else if gap.contains(point) { .nan }
                        else if y < floorY { Float(wall) }
                        else { Float(0.8 * 480 / (Double(col) + 0.5 - 320)) }
                        continue
                    }
                    pixels[col] = if desk.contains(where: { $0.contains(point) }) { 1.2 }
                    else if y < floorY { 6 }
                    else { Float(4 - (y - floorY) / (1 - floorY) * 3.2) }
                }
            }
            return Self(photo: Data(referencing: encoded), video: CIImage(cgImage: sensor),
                depth: CameraDepthFrame(pixels: buffer, orientation: orientation,
                    calibration: CameraCalibration(fx: 480, fy: 480, cx: 320, cy: 240, reference: image.size)))
        }
    }
#endif
