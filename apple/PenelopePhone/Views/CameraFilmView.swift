import AVFoundation
import PenelopeCore
import PenelopeDepth
import SwiftUI

struct CameraFilmView: View {
    let props: CameraProps
    let session: AVCaptureSession?
    let viewfinder: CameraViewfinder
    let size: CGSize
    let send: EventSink

    // Only the ongoing gesture is local. The mediator applies the distance on release.
    @GestureState private var sliderPosition: Double?
    // Cache decoded art so a new depth frame does not decode the same image again.
    @State private var artwork: [String: CameraArtwork] = [:]

    // Placement stays transient until the finger lifts. The art and its shadow use the same rectangle.
    @GestureState private var placement: FilmPlacement?

    private func rect(for layer: CameraProps.Layer) -> CameraRect {
        guard let placement, placement.id == layer.id else { return layer.rect }
        return placement.rect(layer.rect)
    }

    private var scene: CameraViewfinder.Scene {
        let layers = props.layers.compactMap { layer -> CameraPreviewMasks.Layer? in
            guard let art = artwork[layer.id], art.bytes == layer.image, let image = art.image.cgImage else { return nil }
            let rect = rect(for: layer)
            let distance = distance(for: layer)
            let shadow = layer.shadow == nil ? nil : distance.map { CameraShadow(figureRect: rect, distance: $0) }
            return .init(id: layer.id, image: image, rect: rect, distance: distance, shadow: shadow)
        }
        return .init(id: props.id, mirrored: props.showsLivePreview && props.mirrorsPreview,
            layers: layers, light: props.light, matchLight: props.matchLight.selected)
    }

    private func distance(for layer: CameraProps.Layer) -> CameraDistance? {
        if let sliderPosition, layer.focused, layer.distance != nil { return CameraDistance(position: sliderPosition) }
        return layer.distance
    }

    var body: some View {
        let scene = scene
        let ready = props.showsLivePreview || props.background != nil
        let update = ready ? viewfinder.display.update(for: scene) : nil
        let depth = update?.hasDepth == true ? update?.frame : nil
        let editing = props.lightEditor != nil
        ZStack(alignment: .topLeading) {
            ZStack(alignment: .topLeading) {
                backdrop
                    .accessibilityHidden(true)
                if let shadow = depth?.shadow, scene.layers.contains(where: { $0.shadow != nil }) {
                    Image(decorative: shadow, scale: 1).resizable()
                        .frame(width: size.width, height: size.height)
                        .blendMode(.multiply)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
                ForEach(props.layers) { layer in
                    let original = scene.layers.first { $0.id == layer.id }
                    let matched = scene.matchLight ? update?.frame.images[layer.id] : nil
                    CameraFilmLayer(props: layer, size: size, rect: original?.rect ?? rect(for: layer),
                        image: matched ?? original?.image, mask: depth?.masks[layer.id],
                        editing: editing, placement: $placement, send: send)
                }
            }
            .contentShape(Rectangle())
            .simultaneousGesture(SpatialTapGesture().onEnded { tapped(at: $0.location) }, isEnabled: !editing)
            if let probe = props.probe {
                CameraProbeMark(probe: probe, size: size)
                    .id(probe.number)
                    .allowsHitTesting(false)
            }
            if let distance = props.distance {
                slider(distance)
            }
        }
        .frame(width: size.width, height: size.height)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("ファインダー")
        .onChange(of: Dictionary(uniqueKeysWithValues: props.layers.compactMap { layer in
            layer.image.map { (layer.id, $0) }
        }), initial: true) { _, images in
            artwork = images.compactMapValues { bytes in
                artwork.values.first { $0.bytes == bytes } ?? CameraArtwork(bytes)
            }
        }
        .onChange(of: ready ? scene : nil, initial: true) { _, scene in viewfinder.setScene(scene) }
        .onDisappear { viewfinder.setScene(nil) }
    }

    @ViewBuilder private var backdrop: some View {
        if let backdrop = props.background, let image = UIImage(data: backdrop) {
            Image(uiImage: image).resizable().scaledToFill()
                .frame(width: size.width, height: size.height)
                .clipped()
        } else if props.showsLivePreview, let session {
            CameraPreview(session: session, mirrored: props.mirrorsPreview)
                .id(props.mirrorsPreview)
        } else {
            Color(white: 0.13)
        }
    }

    private func tapped(at location: CGPoint) {
        guard size.width > 0, size.height > 0 else { return }
        let point = CameraPoint(x: location.x / size.width, y: location.y / size.height)
        for layer in props.layers.reversed() {
            let box = rect(for: layer).inFilm(size)
            guard box.contains(location) else { continue }
            if props.measuresTaps, let art = artwork[layer.id], !art.isOpaque(at: CGPoint(
                x: (location.x - box.minX) / box.width, y: (location.y - box.minY) / box.height)) { continue }
            send(layer.focus)
            return
        }
        if props.measuresTaps { send(props.measure(point)) }
    }

    private func slider(_ distance: CameraProps.Distance) -> some View {
        let position = sliderPosition ?? distance.value.position
        let top = size.height * 0.3
        let travel = size.height * 0.6
        let knob = top + (1 - position) * travel
        let width: CGFloat = 44
        let x = size.width - 8 - width / 2
        let padding: CGFloat = 22
        let display = sliderPosition.map { String(format: "%.1f m", locale: Locale(identifier: "en_US_POSIX"),
            CameraDistance(position: $0).meters) } ?? distance.display
        return ZStack(alignment: .topLeading) {
            ZStack(alignment: .topLeading) {
                Capsule().fill(.black.opacity(0.35))
                    .frame(width: 36, height: travel + 2 * padding)
                    .position(x: x, y: top + travel / 2)
                Capsule().fill(.white.opacity(0.55))
                    .frame(width: 2, height: travel)
                    .position(x: x, y: top + travel / 2)
                Text("奥").font(.caption2).position(x: x, y: max(9, top - 13))
                Text("手前").font(.caption2).position(x: x, y: min(size.height - 9, top + travel + 13))
                Circle().fill(.white).frame(width: 15, height: 15).position(x: x, y: knob)
                Text(display).font(.caption.monospacedDigit().bold())
                    .padding(.horizontal, 8).padding(.vertical, 4)
                    .background(.black.opacity(0.72), in: Capsule())
                    .fixedSize()
                    .frame(width: max(0, x - 23), alignment: .trailing)
                    .position(x: max(0, x - 23) / 2, y: knob)
            }
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
            .allowsHitTesting(false)
            .accessibilityHidden(true)

            Color.clear.contentShape(Rectangle())
                .frame(width: width, height: travel + 2 * padding)
                .gesture(DragGesture(minimumDistance: 0)
                    .updating($sliderPosition) { value, position, _ in
                        position = sliderValue(y: value.location.y, padding: padding, travel: travel)
                    }
                    .onEnded { value in
                        send(distance.changed(position: sliderValue(y: value.location.y, padding: padding, travel: travel)))
                    })
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(distance.accessibilityLabel)
                .accessibilityValue(distance.accessibilityValue)
                .accessibilityIdentifier("camera.distance")
                .accessibilityAdjustableAction { direction in
                    switch direction {
                    case .increment: send(distance.changed(position: position + 0.05))
                    case .decrement: send(distance.changed(position: position - 0.05))
                    @unknown default: break
                    }
                }
                .position(x: x, y: top + travel / 2)
        }
    }

    private func sliderValue(y: CGFloat, padding: CGFloat, travel: CGFloat) -> Double {
        min(1, max(0, 1 - (y - padding) / max(1, travel)))
    }
}

private struct CameraArtwork {
    let bytes: Data
    let image: UIImage

    init?(_ bytes: Data) {
        guard let image = UIImage(data: bytes) else { return nil }
        self.bytes = bytes
        self.image = image
    }

    func isOpaque(at point: CGPoint) -> Bool {
        guard let pixels = image.cgImage else { return true }
        guard pixels.width > 0, pixels.height > 0 else { return false }
        let x = max(0, min(pixels.width - 1, Int(point.x * CGFloat(pixels.width))))
        let y = max(0, min(pixels.height - 1, Int(point.y * CGFloat(pixels.height))))
        guard let sample = pixels.cropping(to: CGRect(x: x, y: y, width: 1, height: 1)) else { return false }
        var rgba: UInt32 = 0
        return withUnsafeMutableBytes(of: &rgba) { buffer in
            let context = CGContext(data: buffer.baseAddress, width: 1, height: 1, bitsPerComponent: 8,
                bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue)
            context?.draw(sample, in: CGRect(x: 0, y: 0, width: 1, height: 1))
            return Double(buffer[3]) / 255 >= 0.1
        }
    }
}

private struct FilmPlacement {
    let id: String
    let dx: Double
    let dy: Double
    let zoom: Double

    func rect(_ box: CameraRect) -> CameraRect {
        let width = box.width * zoom
        let height = box.height * zoom
        return CameraRect(x: box.x + (box.width - width) / 2 + dx,
            y: box.y + box.height - height + dy, width: width, height: height)
    }
}

private struct CameraFilmLayer: View {
    let props: CameraProps.Layer
    let size: CGSize
    let rect: CameraRect
    let image: CGImage?
    let mask: CGImage?
    let editing: Bool
    let placement: GestureState<FilmPlacement?>
    let send: EventSink

    private var placementGesture: some Gesture {
        DragGesture(coordinateSpace: .global).simultaneously(with: MagnifyGesture())
            .updating(placement) { value, placement, _ in
                guard size.width > 0, size.height > 0 else { return }
                let translation = value.first?.translation ?? .zero
                placement = FilmPlacement(id: props.id, dx: translation.width / size.width,
                    dy: translation.height / size.height, zoom: Double(value.second?.magnification ?? 1))
            }
            .onEnded { value in
                guard size.width > 0, size.height > 0 else { return }
                let translation = value.first?.translation ?? .zero
                send(props.placed(dragX: translation.width / size.width, dragY: translation.height / size.height,
                    scale: Double(value.second?.magnification ?? 1)))
            }
    }

    var body: some View {
        let box = rect.inFilm(size)
        ZStack(alignment: .topLeading) {
            if let image {
                Image(decorative: image, scale: 1).resizable()
                    .frame(width: box.width, height: box.height)
                    .position(x: box.midX, y: box.midY)
                    .frame(width: size.width, height: size.height)
                    .mask {
                        if let mask { Image(decorative: mask, scale: 1).resizable() }
                        else { Color.white }
                    }
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
            if !editing { layerControls(in: box) }
        }
        .frame(width: size.width, height: size.height)
    }

    private func layerControls(in box: CGRect) -> some View {
        ZStack(alignment: .top) {
            Color.clear
            if image == nil {
                VStack(spacing: 5) {
                    Text(props.name).font(.subheadline.bold())
                    if let state = props.placeholder { Text(state) }
                    Text("いま撮ると写りません")
                }
                .font(.caption)
                .multilineTextAlignment(.center)
                .padding(4)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(.black.opacity(0.48), in: .rect(cornerRadius: 12))
                .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(.white.opacity(0.9), style: StrokeStyle(dash: [5, 4])) }
            } else if props.focused {
                RoundedRectangle(cornerRadius: 7).strokeBorder(.cyan.opacity(0.85), lineWidth: 1.5)
            }
            if props.used {
                Text("撮った絵").font(.caption2.bold()).padding(4).background(.black.opacity(0.75), in: Capsule())
            }
        }
        .frame(width: box.width, height: box.height)
        .contentShape(Rectangle())
        .gesture(placementGesture)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(props.name)
        .accessibilityAddTraits(props.focused ? [.isSelected] : [])
        .accessibilityAction { send(props.focus) }
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: send(props.placed(scale: 1.1))
            case .decrement: send(props.placed(scale: 0.9))
            @unknown default: break
            }
        }
        .position(x: box.midX, y: box.midY)
    }
}

private struct CameraProbeMark: View {
    let probe: CameraProps.Probe
    let size: CGSize
    // A new probe number creates a new ring with its own animation.
    @State private var expanded = false

    var body: some View {
        let x = probe.point.x * size.width
        let y = probe.point.y * size.height
        ZStack(alignment: .topLeading) {
            Circle().strokeBorder(.white, lineWidth: 2)
                .frame(width: expanded ? 44 : 16, height: expanded ? 44 : 16)
                .opacity(expanded ? 0 : 1)
                .position(x: x, y: y)
                .accessibilityHidden(true)
            if let display = probe.display {
                ProbeLabelLayout(anchor: CGPoint(x: x, y: y - 28)) {
                    Text(display).font(.caption.bold())
                        .padding(.horizontal, 8).padding(.vertical, 4)
                        .background(.black.opacity(0.75), in: Capsule())
                        .accessibilityIdentifier("camera.probe")
                }
            }
        }
        .frame(width: size.width, height: size.height)
        .onAppear { withAnimation(.easeOut(duration: 0.6)) { expanded = true } }
        .onChange(of: probe.display, initial: true) { _, display in
            if let display { AccessibilityNotification.Announcement(display).post() }
        }
    }
}

private struct ProbeLabelLayout: Layout {
    let anchor: CGPoint

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        proposal.replacingUnspecifiedDimensions()
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let label = subviews.first else { return }
        let size = label.sizeThatFits(ProposedViewSize(width: max(0, bounds.width - 8), height: nil))
        label.place(at: CGPoint(x: bounds.minX + max(4, min(bounds.width - size.width - 4, anchor.x - size.width / 2)),
            y: bounds.minY + max(4, min(bounds.height - size.height - 4, anchor.y - size.height / 2))), proposal: ProposedViewSize(size))
    }
}

private extension CameraRect {
    func inFilm(_ size: CGSize) -> CGRect {
        CGRect(x: x * size.width, y: y * size.height, width: width * size.width, height: height * size.height)
    }
}
