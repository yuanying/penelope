import AVFoundation
import PenelopeCore
import SwiftUI

struct CameraPresentation {
    let props: CameraProps?
    let session: AVCaptureSession?
    let viewfinder: CameraViewfinder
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
                CameraView(props: props, session: presentation.session, viewfinder: presentation.viewfinder,
                    controls: presentation.controls, film: presentation.film, poses: presentation.poses)
                    .preferredColorScheme(.dark)
                    .interactiveDismissDisabled()
            }
        }
    }
}

private struct CameraView: View {
    let props: CameraProps
    let session: AVCaptureSession?
    let viewfinder: CameraViewfinder
    let controls: EventSink
    let film: EventSink
    let poses: EventSink

    // The gesture owns only the last touch. The mediator clamps each delta and keeps the angles.
    @GestureState private var previous: CGPoint?
    @AccessibilityFocusState private var azimuthFocused: Bool

    var body: some View {
        GeometryReader { geometry in
            camera
                .contentShape(Rectangle())
                .gesture(props.lightEditor.map { editor in
                    DragGesture(coordinateSpace: .global)
                        .updating($previous) { value, previous, _ in
                            let from = previous ?? value.startLocation
                            previous = value.location
                            if let event = editor.drag(dx: value.location.x - from.x, dy: value.location.y - from.y,
                                width: geometry.size.width) {
                                film(event)
                            }
                        }
                })
        }
    }

    private var camera: some View {
        VStack(spacing: 8) {
            header
            GeometryReader { geometry in
                let width = min(geometry.size.width, geometry.size.height * CameraPlacement.filmAspect)
                let size = CGSize(width: width, height: width / CameraPlacement.filmAspect)
                CameraFilmView(props: props, session: session, viewfinder: viewfinder, size: size, send: film)
                    .frame(width: size.width, height: size.height)
                    .clipped()
                    .overlay(alignment: .topLeading) {
                        if let editor = props.lightEditor { hemisphere(editor) }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            if let editor = props.lightEditor {
                Text(editor.guidance)
                    .font(.subheadline.weight(.medium))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 16)
                    .frame(minHeight: 69)
            } else {
                faces
            }
            HStack(spacing: 8) {
                Text(props.status)
                    .font(.caption)
                    .lineLimit(props.lightEditor == nil ? nil : 1)
                    .minimumScaleFactor(0.75)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("camera.status")
                if let action = props.statusAction {
                    Button(action.label) { controls(action.event) }.font(.caption.bold()).disabled(!action.enabled)
                }
            }
            .padding(.horizontal, 16)
            .frame(minHeight: 30)
            if let editor = props.lightEditor {
                lightBar(editor)
            } else {
                framing
                shutterBar
            }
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
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 4) {
                headerTools.hidden().overlay(alignment: .leading) { icon("xmark", props.close) }
                Spacer(minLength: 0)
                cameraTitle.fixedSize()
                Spacer(minLength: 0)
                headerTools
            }
            VStack(spacing: 0) {
                HStack {
                    icon("xmark", props.close)
                    Spacer(minLength: 0)
                    headerTools
                }
                cameraTitle
            }
        }
        .padding(.horizontal, 10)
    }

    private var cameraTitle: some View {
        Text(props.title).font(.headline).accessibilityAddTraits(.isHeader)
    }

    private var headerTools: some View {
        HStack(spacing: 4) {
            if let depth = props.depth {
                Button { controls(depth.action.event) } label: {
                    Label(depth.action.label, systemImage: "square.3.layers.3d")
                        .font(.subheadline.weight(.semibold))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .foregroundStyle(depth.on ? .black : .white)
                        .background(depth.on ? .white : .white.opacity(0.14), in: Capsule())
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .opacity(depth.action.enabled ? 1 : 0.4)
                .disabled(!depth.action.enabled)
                .accessibilityLabel(depth.action.label)
                .accessibilityValue(depth.accessibilityValue)
                .accessibilityHint(depth.hint ?? "")
                .accessibilityIdentifier("camera.depth")
            }
            Menu {
                let match = props.matchLight
                Toggle(match.action.label, isOn: Binding(get: { match.selected }, set: { _ in controls(match.action.event) }))
                    .accessibilityIdentifier("camera.matchLight")
                if let shadow = props.groundShadow {
                    Toggle(shadow.action.label, isOn: Binding(get: { shadow.selected }, set: { _ in controls(shadow.action.event) }))
                        .disabled(!shadow.action.enabled)
                        .accessibilityIdentifier("camera.groundShadow")
                }
                if let action = props.beginLight {
                    Button(action.label) { controls(action.event) }
                        .accessibilityIdentifier("camera.light.begin")
                }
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
        }
        .fixedSize(horizontal: true, vertical: false)
    }

    private func hemisphere(_ editor: CameraProps.LightEditor) -> some View {
        ZStack {
            Circle().fill(.black.opacity(0.6))
            Circle().strokeBorder(.white, lineWidth: 1)
            Circle().stroke(.white.opacity(0.45), lineWidth: 1).padding(12)
            Circle().fill(.white).frame(width: 3, height: 3)
            Circle().fill(.yellow).frame(width: 11, height: 11)
                .overlay { Circle().stroke(.black, lineWidth: 1) }
                .offset(x: 32 * editor.markerX, y: 32 * editor.markerY)
        }
        .frame(width: 64, height: 64)
        .padding(8)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func lightBar(_ editor: CameraProps.LightEditor) -> some View {
        HStack(spacing: 12) {
            if let action = props.flip { icon("arrow.triangle.2.circlepath.camera", action) }
            Text(editor.display)
                .font(.headline.monospacedDigit())
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                .frame(maxWidth: .infinity)
                .accessibilityRepresentation {
                    HStack {
                        Text("光の方位")
                            .accessibilityValue(editor.azimuthValue)
                            .accessibilityIdentifier("camera.light.azimuth")
                            .accessibilityFocused($azimuthFocused)
                            .accessibilityAdjustableAction { direction in
                                controls(editor.adjustAzimuth(increase: direction == .increment))
                            }
                        Text("光の高さ")
                            .accessibilityValue(editor.elevationValue)
                            .accessibilityIdentifier("camera.light.elevation")
                            .accessibilityAdjustableAction { direction in
                                controls(editor.adjustElevation(increase: direction == .increment))
                            }
                    }
                }
            Button(editor.done.label) { controls(editor.done.event) }
                .font(.headline)
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .fixedSize()
                .accessibilityIdentifier("camera.light.done")
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 74)
        .frame(minHeight: 132, alignment: .bottom)
        .onAppear {
            azimuthFocused = true
            AccessibilityNotification.Announcement(editor.guidance).post()
        }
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

struct CameraPreview: UIViewRepresentable {
    let session: AVCaptureSession
    let mirrored: Bool

    func makeUIView(context: Context) -> Host { Host() }

    func updateUIView(_ view: Host, context: Context) {
        if view.preview.session !== session {
            view.preview.videoGravity = .resizeAspectFill
            view.preview.session = session
        }
        view.preview.connection?.applyPortraitOrientation(mirrored: mirrored)
    }

    final class Host: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var preview: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
    }
}
