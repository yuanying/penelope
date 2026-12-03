import AVFoundation
import PenelopeCore
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct TalkComposer: View {
    private enum Layout {
        static let screenInset: CGFloat = 12
        static let spacing: CGFloat = 8
        static let inset: CGFloat = 4
        static let cornerRadius: CGFloat = 22
        static let iconSize: CGFloat = 18
        static let circleSize: CGFloat = 36
        static let targetSize: CGFloat = 44
        static let previewSize = CGSize(width: 72, height: 64)
    }

    let props: ComposerProps
    let send: ComposerSink
    let focused: FocusState<Bool>.Binding
    // SwiftUI owns the auxiliary menu, system pickers and the camera permission alert.
    @State private var showingActions = false
    @State private var photoSelection: [PhotosPickerItem] = []
    @State private var showingCamera = false
    @State private var showingCameraDenied = false

    var body: some View {
        let send = self.send
        let events = EventSink { send(.event($0)) }
        let expanded = focused.wrappedValue
        VStack(alignment: .leading, spacing: Layout.spacing) {
            if !props.addresses.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: Layout.spacing) {
                        ForEach(Array(props.addresses.enumerated()), id: \.offset) { _, address in
                            Button { events(address.event) } label: {
                                Label(address.label, systemImage: "xmark.circle.fill")
                                    .font(.subheadline)
                                    .padding(.horizontal, Layout.spacing)
                                    .frame(minHeight: Layout.targetSize)
                                    .background(Palette.neutral, in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("\(address.label) を宛先から外す")
                            .disabled(!address.enabled)
                        }
                    }
                }
                .scrollIndicators(.hidden)
            }
            if let sizes = props.imageSizes {
                HStack(spacing: Layout.spacing) {
                    imagePreviews(events)
                    imageSizeMenu(sizes, events)
                }
            }
            ForEach(props.imageNotices, id: \.self) { notice in
                Text(notice).font(.subheadline).foregroundStyle(Palette.textSecondary)
            }
            if let sending = props.sendProgress {
                HStack(spacing: Layout.spacing) {
                    ProgressView().accessibilityHidden(true)
                    Text(sending).font(.subheadline).foregroundStyle(Palette.textSecondary)
                }
            }
            VStack(spacing: 0) {
                HStack(spacing: 0) {
                    if !expanded { attachmentButton }
                    TextField("メッセージ", text: Binding(get: { props.text }, set: { events(props.textChanged($0)) }), axis: .vertical)
                        .focused(focused)
                        .lineLimit(1...(expanded ? 5 : 1))
                        .submitLabel(.return)
                        .padding(.horizontal, Layout.inset)
                        .padding(.vertical, Layout.spacing)
                        .frame(minHeight: Layout.targetSize)
                        .disabled(!props.enabled)
                    if !expanded && props.showsSendWhenCollapsed {
                        sendButton(events)
                    }
                }
                if expanded {
                    HStack(spacing: 0) {
                        attachmentButton
                        if let recipients = props.recipients { recipientMenu(recipients, events) }
                        Spacer(minLength: 0)
                        sendButton(events)
                    }
                }
            }
            .padding(Layout.inset)
            .background {
                let outline = RoundedRectangle(cornerRadius: Layout.cornerRadius)
                ZStack {
                    outline.fill(Palette.background)
                    outline.strokeBorder(Palette.border)
                }
            }
        }
        .padding(.horizontal, Layout.screenInset)
        .onChange(of: photoSelection) { _, selection in
            guard !selection.isEmpty else { return }
            photoSelection = []
            showingActions = false
            send(.images(.photos(selection), props.importImages))
        }
        .fullScreenCover(isPresented: $showingCamera) {
            CameraPicker(usePhoto: { photo in
                showingCamera = false
                send(.images(.camera(photo), props.importImages))
            }, cancel: { showingCamera = false })
            .ignoresSafeArea()
        }
        .alert("カメラを使えません", isPresented: $showingCameraDenied) {
            Button("閉じる", role: .cancel) {}
        } message: {
            Text("iPhone の設定でカメラへのアクセスを許可すると、撮影した写真を添付できます。")
        }
    }

    private func imagePreviews(_ events: EventSink) -> some View {
        ScrollView(.horizontal) {
            HStack(spacing: Layout.spacing) {
                ForEach(props.images) { image in
                    ZStack(alignment: .topTrailing) {
                        if let preview = UIImage(data: image.preview) {
                            Image(uiImage: preview)
                                .resizable().scaledToFill()
                                .frame(width: Layout.previewSize.width, height: Layout.previewSize.height)
                                .clipShape(.rect(cornerRadius: Layout.spacing))
                                .accessibilityLabel(image.name)
                        }
                        Button { events(image.remove.event) } label: {
                            Image(systemName: "xmark.circle.fill")
                                .symbolRenderingMode(.palette)
                                .foregroundStyle(Palette.text, Palette.surface)
                                .frame(width: Layout.targetSize, height: Layout.targetSize, alignment: .topTrailing)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(image.remove.label)
                        .disabled(!image.remove.enabled)
                    }
                }
            }
        }
        .scrollIndicators(.hidden)
    }

    private func imageSizeMenu(_ sizes: ImageSizePickerProps, _ events: EventSink) -> some View {
        Menu {
            ForEach(sizes.choices) { size in
                Button { events(size.action.event) } label: {
                    if size.selected { Label(size.action.label, systemImage: "checkmark") }
                    else { Text(size.action.label) }
                }
                .accessibilityAddTraits(size.selected ? [.isSelected] : [])
                .disabled(!size.action.enabled)
            }
        } label: {
            HStack(spacing: Layout.inset) {
                Text("サイズ \(sizes.selection)")
                Image(systemName: "chevron.up.chevron.down").imageScale(.small)
            }
            .font(.subheadline)
            .padding(.horizontal, Layout.spacing)
            .frame(minHeight: Layout.targetSize)
        }
        .buttonStyle(.plain)
        .menuOrder(.fixed)
        .accessibilityLabel("画像のサイズ")
        .accessibilityValue(sizes.selection)
        .disabled(!sizes.enabled)
    }

    private var attachmentButton: some View {
        Button { showingActions = true } label: { toolbarIcon("plus", fill: Palette.neutral) }
            .buttonStyle(.plain)
            .accessibilityLabel("添付")
            .disabled(!props.enabled)
            .popover(isPresented: $showingActions) {
                attachmentActions
                    .presentationCompactAdaptation(.popover)
            }
    }

    private var attachmentActions: some View {
        VStack(alignment: .leading, spacing: 4) {
            PhotosPicker(selection: $photoSelection, maxSelectionCount: props.imageSelectionLimit,
                selectionBehavior: .ordered, matching: .images, preferredItemEncoding: .current) {
                Label("写真", systemImage: "photo.on.rectangle")
                    .frame(minHeight: Layout.targetSize)
            }
            .disabled(!props.canAttachImages)
            #if !targetEnvironment(simulator)
                if UIImagePickerController.isSourceTypeAvailable(.camera) {
                    Button(action: openCamera) {
                        Label("カメラ", systemImage: "camera")
                            .frame(minHeight: Layout.targetSize)
                    }
                    .disabled(!props.canAttachImages)
                }
            #endif
            PasteButton(supportedContentTypes: [.image]) { providers in
                showingActions = false
                send(.images(.paste(providers), props.importImages))
            }
            .labelStyle(.titleAndIcon)
            .disabled(!props.canAttachImages)
        }
        .padding(12)
    }

    private func openCamera() {
        showingActions = false
        Task { @MainActor in
            let allowed = switch AVCaptureDevice.authorizationStatus(for: .video) {
            case .authorized: true
            case .notDetermined: await AVCaptureDevice.requestAccess(for: .video)
            default: false
            }
            if allowed { showingCamera = true } else { showingCameraDenied = true }
        }
    }

    private func recipientMenu(_ props: RecipientPickerProps, _ events: EventSink) -> some View {
        Menu {
            if let empty = props.empty { Text(empty) }
            ForEach(props.choices) { recipient in
                Toggle(recipient.action.label, isOn: Binding(get: { recipient.selected }, set: { _ in events(recipient.action.event) }))
                    .menuActionDismissBehavior(.enabled)
                    .disabled(!recipient.action.enabled)
            }
        } label: {
            toolbarIcon("at")
        }
        .buttonStyle(.plain)
        .menuOrder(.fixed)
        .accessibilityLabel("宛先")
        .disabled(!props.enabled)
    }

    private func sendButton(_ events: EventSink) -> some View {
        let action = props.send
        return Button { events(action.event) } label: {
            toolbarIcon("arrow.up", foreground: action.enabled ? Palette.onAccent : Palette.textSecondary.opacity(0.65),
                fill: action.enabled ? Palette.accent : .clear)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(action.label)
        .disabled(!action.enabled)
    }

    private func toolbarIcon(_ symbol: String, foreground: Color = Palette.text, fill: Color = .clear) -> some View {
        Image(systemName: symbol)
            .font(.system(size: Layout.iconSize, weight: .semibold))
            .foregroundStyle(foreground)
            .frame(width: Layout.circleSize, height: Layout.circleSize)
            .background(fill, in: Circle())
            .frame(width: Layout.targetSize, height: Layout.targetSize)
            .contentShape(Rectangle())
    }
}

struct FailedSpeechView: View {
    let props: SendFailureProps
    let send: EventSink

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Label(props.notice, systemImage: "exclamationmark.triangle")
                .font(.subheadline.weight(.semibold))
            if props.expanded {
                ScrollView { Text(props.text).font(.subheadline).frame(maxWidth: .infinity, alignment: .leading) }
                    .frame(maxHeight: 96)
            } else {
                Text(props.text).font(.subheadline).lineLimit(3)
            }
            if !props.imageNames.isEmpty {
                Label(props.imageNames.joined(separator: "、"), systemImage: "photo")
                    .font(.subheadline)
                    .foregroundStyle(Palette.textSecondary)
            }
            ViewThatFits(in: .horizontal) {
                HStack { actions }
                VStack(alignment: .leading, spacing: 4) { actions }
            }
        }
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.neutral, in: RoundedRectangle(cornerRadius: 10))
    }

    @ViewBuilder private var actions: some View {
        TalkButton(action: props.expand, send: send)
        TalkButton(action: props.retry, send: send)
        TalkButton(action: props.restore, send: send)
        TalkButton(action: props.dismiss, send: send)
    }
}
