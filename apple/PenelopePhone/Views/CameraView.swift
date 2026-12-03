import AVFoundation
import PenelopeCore
import SwiftUI

struct CameraPresentation {
    let props: CameraProps?
    let session: AVCaptureSession?
    let controls: EventSink
    let film: EventSink
    let poses: EventSink
}

extension View {
    func houseCamera(_ presentation: CameraPresentation) -> some View {
        fullScreenCover(isPresented: Binding(get: { presentation.props != nil }, set: {
            if !$0, let props = presentation.props { presentation.controls(props.close.event) }
        })) {
            if let props = presentation.props {
                CameraView(props: props, session: presentation.session, controls: presentation.controls,
                    film: presentation.film, poses: presentation.poses)
                    .preferredColorScheme(.dark)
                    .interactiveDismissDisabled()
            }
        }
    }
}

private struct CameraView: View {
    let props: CameraProps
    let session: AVCaptureSession?
    let controls: EventSink
    let film: EventSink
    let poses: EventSink

    var body: some View {
        VStack(spacing: 8) {
            header
            GeometryReader { geometry in
                let width = min(geometry.size.width, geometry.size.height * CameraPlacement.filmAspect)
                let size = CGSize(width: width, height: width / CameraPlacement.filmAspect)
                viewfinder(size)
                    .frame(width: size.width, height: size.height)
                    .clipped()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            faces
            HStack(spacing: 8) {
                Text(props.status)
                    .font(.caption)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("camera.status")
                if let action = props.statusAction {
                    Button(action.label) { controls(action.event) }.font(.caption.bold()).disabled(!action.enabled)
                }
            }
            .padding(.horizontal, 16)
            .frame(minHeight: 30)
            framing
            shutterBar
        }
        .padding(.bottom, 10)
        .foregroundStyle(.white)
        .background(Color.black.ignoresSafeArea())
        .sheet(isPresented: Binding(get: { props.poseList != nil }, set: { shown in
            if !shown, let list = props.poseList { poses(list.close.event) }
        })) {
            if let list = props.poseList { poseSheet(list) }
        }
        .overlay {
            if let done = props.doneReviewing, let data = props.lastPhoto, let image = UIImage(data: data) {
                VStack(spacing: 16) {
                    Text("撮った写真").font(.headline).accessibilityAddTraits(.isHeader)
                    Image(uiImage: image).resizable().scaledToFit().accessibilityLabel("撮った写真")
                    Button(done.label) { controls(done.event) }
                        .buttonStyle(.borderedProminent)
                }
                .padding(16)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(.black)
                .accessibilityAddTraits(.isModal)
            }
        }
    }

    private var header: some View {
        HStack {
            icon("xmark", props.close)
            Spacer()
            Text("カメラ").font(.headline).accessibilityAddTraits(.isHeader)
            Spacer()
            Menu {
                ForEach(props.arrangement, id: \.label) { action in
                    Button(action.label) { controls(action.event) }.disabled(!action.enabled)
                }
                if let action = props.discard {
                    Button(action.label, role: .destructive) { controls(action.event) }.disabled(!action.enabled)
                }
            } label: {
                Image(systemName: "ellipsis.circle").font(.title3).frame(width: 44, height: 44)
            }
            .accessibilityLabel("立ち絵の操作")
            .disabled(props.arrangement.isEmpty && props.discard == nil)
        }
        .padding(.horizontal, 10)
    }

    private func viewfinder(_ size: CGSize) -> some View {
        ZStack(alignment: .topLeading) {
            Color(white: 0.13)
            if let backdrop = props.background, let image = UIImage(data: backdrop) {
                Image(uiImage: image).resizable().scaledToFill()
                    .frame(width: size.width, height: size.height)
                    .clipped()
                    .accessibilityHidden(true)
            } else if props.showsLivePreview, let session {
                CameraPreview(session: session, mirrored: props.mirrorsPreview).accessibilityHidden(true)
            }
            ForEach(props.layers) { layer in
                CameraLayerView(props: layer, film: size, send: film)
            }
        }
        .accessibilityLabel("ファインダー")
    }

    private var faces: some View {
        ScrollView(.horizontal) {
            HStack(alignment: .top, spacing: 14) {
                Button { controls(props.clear.event) } label: {
                    faceBadge(label: props.clear.label, selected: props.noneSelected, focused: props.noneSelected, detail: nil) {
                        Image(systemName: "person.crop.circle.badge.minus").font(.title3).frame(width: 38, height: 38)
                    }
                }
                .accessibilityAddTraits(props.noneSelected ? [.isSelected] : [])
                ForEach(props.faces) { face in
                    Button { controls(face.action.event) } label: {
                        faceBadge(label: face.action.label, selected: face.selected, focused: face.focused, detail: face.detail) {
                            AvatarView(initial: face.initial, media: face.avatar, size: 38, send: controls)
                        }
                    }
                    .accessibilityLabel(face.action.label)
                    .accessibilityHint(face.detail ?? "")
                    .accessibilityAddTraits(face.selected ? [.isSelected] : [])
                }
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 16)
            .padding(.vertical, 3)
        }
        .scrollIndicators(.hidden)
    }

    private func faceBadge<Content: View>(label: String, selected: Bool, focused: Bool, detail: String?,
        @ViewBuilder content: () -> Content) -> some View {
        VStack(spacing: 4) {
            ZStack(alignment: .bottomTrailing) {
                content().accessibilityHidden(true)
                    .padding(3)
                    .background(.white.opacity(0.12), in: Circle())
                    .overlay { Circle().strokeBorder(focused ? .cyan : .white.opacity(0.25), lineWidth: focused ? 2 : 1) }
                if selected {
                    Image(systemName: "checkmark.circle.fill").font(.caption).symbolRenderingMode(.palette)
                        .foregroundStyle(.black, .cyan).accessibilityHidden(true)
                } else if label != props.clear.label {
                    Image(systemName: detail == nil ? "plus.circle.fill" : "clock.fill")
                        .font(.caption).symbolRenderingMode(.palette)
                        .foregroundStyle(.white, .black.opacity(0.8)).accessibilityHidden(true)
                }
            }
            Text(label).font(.caption).lineLimit(1)
        }
    }

    private var framing: some View {
        HStack(spacing: 4) {
            ForEach(props.framing) { choice in
                Button { controls(choice.action.event) } label: {
                    Text(choice.action.label).font(.subheadline.weight(choice.selected ? .semibold : .regular))
                        .padding(.horizontal, 3)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .foregroundStyle(choice.selected ? .black : .white.opacity(choice.action.enabled ? 1 : 0.45))
                        .background(choice.selected ? .white : .clear, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(!choice.action.enabled)
                .accessibilityAddTraits(choice.selected ? [.isSelected] : [])
            }
        }
        .padding(3)
        .background(.white.opacity(0.13), in: Capsule())
        .padding(.horizontal, 16)
    }

    private var shutterBar: some View {
        ZStack {
            HStack {
                if let action = props.review, let data = props.lastPhoto, let image = UIImage(data: data) {
                    Button { controls(action.event) } label: {
                        Image(uiImage: image).resizable().scaledToFill()
                            .frame(width: 48, height: 48).clipShape(.rect(cornerRadius: 9))
                    }
                    .accessibilityLabel(action.label)
                }
                if let action = props.flip { icon("arrow.triangle.2.circlepath.camera", action) }
                Spacer()
                cameraTool("arrow.trianglehead.clockwise", props.next)
                cameraTool("figure.stand", props.poses)
            }
            .padding(.horizontal, 14)
            Button { controls(props.shutter.event) } label: {
                ZStack {
                    Circle().strokeBorder(.white, lineWidth: 2).frame(width: 68, height: 68)
                    Circle().fill(.white.opacity(props.shutter.enabled ? 1 : 0.35)).frame(width: 57, height: 57)
                    if props.takingPhoto { ProgressView().tint(.white) }
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel(props.shutter.label)
            .disabled(!props.shutter.enabled)
            .padding(.vertical, 3)
        }
    }

    private func cameraTool(_ name: String, _ action: ActionProps) -> some View {
        Button { controls(action.event) } label: {
            VStack(spacing: 4) {
                Image(systemName: name).font(.body.weight(.semibold))
                    .frame(width: 44, height: 44)
                    .background(.white.opacity(0.14), in: Circle())
                Text(action.label).font(.caption2).lineLimit(1)
            }
            .foregroundStyle(.white.opacity(action.enabled ? 1 : 0.4))
        }
        .buttonStyle(.plain)
        .disabled(!action.enabled)
        .accessibilityLabel(action.label)
    }

    private func icon(_ name: String, _ action: ActionProps) -> some View {
        Button { controls(action.event) } label: {
            Image(systemName: name).font(.title3)
                .frame(width: 44, height: 44)
                .foregroundStyle(.white.opacity(action.enabled ? 1 : 0.4))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(action.label)
        .disabled(!action.enabled)
    }

    private func poseSheet(_ list: CameraProps.Poses) -> some View {
        NavigationStack {
            List(list.rows) { row in
                HStack(spacing: 10) {
                    OutfitSampleView(media: row.sample, send: poses)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(row.name).font(.body.weight(.medium))
                        if row.fullOnly { Text("全身だけ").font(.caption).foregroundStyle(.secondary) }
                        if let detail = row.detail { Text(detail).font(.caption).foregroundStyle(.secondary) }
                    }
                    Spacer(minLength: 0)
                    if let action = row.action {
                        Button(action.label) { poses(action.event) }
                            .buttonStyle(.bordered)
                            .font(.subheadline)
                            .disabled(!action.enabled)
                    }
                }
            }
            .navigationTitle("\(list.name)のポーズ")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("閉じる") { poses(list.close.event) }.accessibilityLabel(list.close.label)
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
}

private struct CameraLayerView: View {
    let props: CameraProps.Layer
    let film: CGSize
    let send: EventSink

    // A gesture previews the new layout locally; its final value goes through the mediator.
    @GestureState private var drag = CGSize.zero
    @GestureState private var zoom: CGFloat = 1

    @ViewBuilder private var art: some View {
        if let bytes = props.image, let image = UIImage(data: bytes) {
            Image(uiImage: image).resizable()
        } else {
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
        }
    }

    private var placementGesture: some Gesture {
        DragGesture(coordinateSpace: .global).simultaneously(with: MagnifyGesture())
            .updating($drag) { value, drag, _ in drag = value.first?.translation ?? .zero }
            .updating($zoom) { value, zoom, _ in zoom = value.second?.magnification ?? 1 }
            .onEnded { value in
                guard film.width > 0, film.height > 0 else { return }
                let drag = value.first?.translation ?? .zero
                let scale = Double(value.second?.magnification ?? 1)
                send(props.placed(dragX: Double(drag.width / film.width), dragY: Double(drag.height / film.height), scale: scale))
            }
    }

    var body: some View {
        let box = props.rect
        let position = CGPoint(x: CGFloat(box.x + box.width / 2) * film.width, y: CGFloat(box.y + box.height / 2) * film.height)
        art.frame(width: CGFloat(box.width) * film.width, height: CGFloat(box.height) * film.height)
        .overlay {
            if props.focused && props.image != nil {
                RoundedRectangle(cornerRadius: 7).strokeBorder(.cyan.opacity(0.85), lineWidth: 1.5)
            }
        }
        .overlay(alignment: .top) {
            if props.used {
                Text("撮った絵").font(.caption2.bold()).padding(4).background(.black.opacity(0.75), in: Capsule())
            }
        }
        .contentShape(Rectangle())
        .scaleEffect(zoom, anchor: .bottom)
        .position(position)
        .offset(drag)
        .onTapGesture { send(props.focus) }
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
    }
}

private struct CameraPreview: UIViewRepresentable {
    let session: AVCaptureSession
    let mirrored: Bool

    func makeUIView(context: Context) -> Host {
        let host = Host()
        host.preview.session = session
        host.preview.videoGravity = .resizeAspectFill
        host.mirrored = mirrored
        host.orient()
        return host
    }

    func updateUIView(_ view: Host, context: Context) {
        view.mirrored = mirrored
        view.orient()
    }

    final class Host: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var preview: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
        var mirrored = false

        override func layoutSubviews() {
            super.layoutSubviews()
            orient()
        }

        func orient() {
            guard let connection = preview.connection else { return }
            if connection.isVideoRotationAngleSupported(90) { connection.videoRotationAngle = 90 }
            if connection.isVideoMirroringSupported {
                connection.automaticallyAdjustsVideoMirroring = false
                connection.isVideoMirrored = mirrored
            }
        }
    }
}
