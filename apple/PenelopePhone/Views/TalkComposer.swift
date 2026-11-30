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
        let expanded = focused.wrappedValue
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
            VStack(spacing: 0) {
                HStack(spacing: 0) {
                    if !expanded { attachmentButton }
                    TextField("メッセージ", text: Binding(get: { props.text }, set: { events(props.textChanged($0)) }), axis: .vertical)
                        .focused(focused)
                        .lineLimit(1...(expanded ? 5 : 1))
                        .submitLabel(.return)
                        .padding(.horizontal, expanded ? 12 : 4)
                        .padding(.vertical, 10)
                        .frame(minHeight: 44)
                        .disabled(!props.enabled)
                    if !expanded && props.showsSendWhenCollapsed {
                        TalkButton(action: props.send, send: events, primary: true)
                    }
                }
                if expanded {
                    HStack(spacing: 4) {
                        attachmentButton
                        if let recipients = props.recipients { recipientMenu(recipients, events) }
                        Spacer(minLength: 0)
                        TalkButton(action: props.send, send: events, primary: true)
                    }
                }
            }
            .padding(4)
            .background(Palette.neutral, in: RoundedRectangle(cornerRadius: 24))
        }
        .onChange(of: photoSelection) { _, selection in
            guard !selection.isEmpty else { return }
            photoSelection = []
            showingActions = false
            send(.images(.photos(selection), props.importImages))
        }
    }

    private var attachmentButton: some View {
        Button { showingActions = true } label: { toolbarIcon("plus") }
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

    private func toolbarIcon(_ symbol: String) -> some View {
        Image(systemName: symbol)
            .font(.headline)
            .frame(minWidth: 44, minHeight: 44)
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
