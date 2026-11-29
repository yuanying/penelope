import PenelopeCore
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct TalkComposer: View {
    let props: ComposerProps
    let send: ComposerSink
    let focused: FocusState<Bool>.Binding
    // SwiftUI owns the auxiliary menu's presentation and the system picker's selection.
    @State private var showingActions = false
    @State private var photoSelection: [PhotosPickerItem] = []

    var body: some View {
        let send = self.send
        let events = EventSink { send(.event($0)) }
        VStack(alignment: .leading, spacing: 6) {
            if !props.addresses.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: 6) {
                        ForEach(Array(props.addresses.enumerated()), id: \.offset) { _, address in
                            Button { events(address.event) } label: {
                                Label(address.label, systemImage: "xmark.circle.fill")
                                    .font(.subheadline)
                                    .padding(.horizontal, 10)
                                    .frame(minHeight: 44)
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
            if !props.images.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        ForEach(props.images) { image in
                            ZStack(alignment: .topTrailing) {
                                if let preview = UIImage(data: image.preview) {
                                    Image(uiImage: preview)
                                        .resizable().scaledToFill()
                                        .frame(width: 72, height: 64)
                                        .clipShape(.rect(cornerRadius: 10))
                                        .accessibilityLabel(image.name)
                                }
                                Button { events(image.remove.event) } label: {
                                    Image(systemName: "xmark.circle.fill")
                                        .symbolRenderingMode(.palette)
                                        .foregroundStyle(Palette.text, Palette.surface)
                                        .frame(width: 44, height: 44, alignment: .topTrailing)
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
            ForEach(props.imageNotices, id: \.self) { notice in
                Text(notice).font(.subheadline).foregroundStyle(Palette.textSecondary)
            }
            if let sending = props.sendProgress {
                HStack(spacing: 8) {
                    ProgressView().accessibilityHidden(true)
                    Text(sending).font(.subheadline).foregroundStyle(Palette.textSecondary)
                }
            }
            HStack(alignment: .bottom, spacing: 8) {
                Button { showingActions = true } label: {
                    Image(systemName: "plus")
                        .font(.headline)
                        .frame(minWidth: 44, minHeight: 44)
                        .background(Palette.neutral, in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("追加")
                .disabled(!props.enabled)
                .popover(isPresented: $showingActions) {
                    composerActions(events)
                        .presentationCompactAdaptation(.popover)
                }
                .onChange(of: photoSelection) { _, selection in
                    guard !selection.isEmpty else { return }
                    photoSelection = []
                    showingActions = false
                    send(.images(.photos(selection), props.importImages))
                }
                TextField("メッセージ", text: Binding(get: { props.text }, set: { events(props.textChanged($0)) }), axis: .vertical)
                    .focused(focused)
                    .lineLimit(1...5)
                    .submitLabel(.return)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .frame(minHeight: 44)
                    .background(Palette.neutral, in: RoundedRectangle(cornerRadius: 20))
                    .disabled(!props.enabled)
                TalkButton(action: props.send, send: events, primary: true)
            }
        }
    }

    private func composerActions(_ events: EventSink) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if let pick = props.pick {
                Button {
                    showingActions = false
                    events(pick.event)
                } label: {
                    Label(pick.label, systemImage: "at")
                        .frame(minHeight: 44)
                }
                .disabled(!pick.enabled)
            }
            PhotosPicker(selection: $photoSelection, maxSelectionCount: props.imageSelectionLimit,
                selectionBehavior: .ordered, matching: .images, preferredItemEncoding: .current) {
                Label("写真", systemImage: "photo.on.rectangle")
                    .frame(minHeight: 44)
            }
            .disabled(!props.canAttachImages)
            PasteButton(supportedContentTypes: [.image]) { providers in
                showingActions = false
                send(.images(.paste(providers), props.importImages))
            }
            .labelStyle(.titleAndIcon)
            .disabled(!props.canAttachImages)
        }
        .padding(12)
    }
}

struct RecipientSheet: View {
    let props: RecipientPickerProps
    let send: EventSink

    var body: some View {
        NavigationStack {
            List {
                if let empty = props.empty { Text(empty).foregroundStyle(Palette.textSecondary) }
                ForEach(props.choices) { recipient in
                    Button { send(recipient.action.event) } label: {
                        HStack {
                            Text(recipient.action.label)
                            Spacer()
                            Image(systemName: recipient.selected ? "checkmark.circle.fill" : "circle")
                                .accessibilityHidden(true)
                        }
                    }
                    .disabled(!recipient.action.enabled)
                    .accessibilityAddTraits(recipient.selected ? .isSelected : [])
                }
            }
            .navigationTitle("宛先")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(props.close.label) { send(props.close.event) }
                }
            }
        }
        .tint(Palette.text)
        .presentationDetents([.medium, .large])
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
