import PenelopeCore
import SwiftUI
import UIKit

struct TalkView: View {
    let props: TalkProps
    let header: EventSink
    let residence: EventSink
    let companion: EventSink
    let timeline: EventSink
    let footer: EventSink
    let composer: EventSink
    let composerInput: ComposerSink
    let roster: EventSink
    let image: EventSink
    let reactions: EventSink
    let widgets: EventSink
    let widgetFrames: EventSink
    let profile: ResidentProfileProps?
    let profileEvents: EventSink
    let profileStatusEvents: EventSink
    let profileOwnerEvents: EventSink
    let profileCamera: CameraPresentation
    @FocusState private var editorFocused: Bool

    var body: some View {
        VStack(spacing: 0) {
            if let control = props.residence {
                ResidenceView(props: control, send: residence)
                Divider()
            }
            if let band = props.companion {
                CompanionBand(props: band, send: companion)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                    .background(Palette.surface)
                Divider()
            }
            if let entry = props.widgets {
                WidgetEntryView(props: entry, send: widgets)
                Divider()
            } else if let retry = props.retryWidgets {
                TalkButton(action: retry, send: widgets)
            }
            TalkTimeline(props: props.timeline, send: timeline) { editorFocused = false }
            Divider()
            VStack(alignment: .leading, spacing: 8) {
                Group {
                    if let notice = props.notice {
                        TalkNoticeView(text: notice, symbol: "exclamationmark.circle", dismiss: props.dismissNotice, send: footer)
                    }
                    if let status = props.status {
                        Text(status).font(.subheadline).foregroundStyle(Palette.textSecondary)
                    }
                    if props.failures.count > 1 {
                        ScrollView {
                            VStack(spacing: 8) {
                                ForEach(props.failures) { FailedSpeechView(props: $0, send: composer) }
                            }
                        }
                        .frame(maxHeight: 168)
                    } else if let failure = props.failures.first {
                        FailedSpeechView(props: failure, send: composer)
                    }
                    if let movement = props.movement { TalkButton(action: movement, send: footer) }
                }
                .padding(.horizontal, 16)
                if let editor = props.composer {
                    if let privacy = props.privacy {
                        Label(privacy, systemImage: "lock")
                            .font(.caption.weight(.semibold))
                            .padding(.horizontal, 16)
                    }
                    TalkComposer(props: editor, send: composerInput, focused: $editorFocused)
                }
            }
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.surface)
        }
        .foregroundStyle(Palette.text)
        .background(Palette.background.ignoresSafeArea())
        .navigationTitle(props.title)
        .navigationSubtitle(props.outingFaces.isEmpty ? props.subtitle : "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .toolbar {
            if !props.outingFaces.isEmpty {
                ToolbarItem(placement: .principal) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(props.title).font(.subheadline.weight(.semibold)).lineLimit(2)
                        Text(props.subtitle).font(.caption2).foregroundStyle(Palette.textSecondary).lineLimit(1)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(.isHeader)
                }
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                if !props.outingFaces.isEmpty {
                    HStack(spacing: -4) {
                        ForEach(props.outingFaces) { person in
                            AvatarView(initial: person.initial, media: person.avatar, size: 26, send: header)
                                .overlay { RoundedRectangle(cornerRadius: 7).strokeBorder(Palette.border) }
                        }
                    }
                    .accessibilityHidden(true)
                }
                if let show = props.showResidents {
                    Button { header(show.event) } label: {
                        Label(show.label, systemImage: "person.2")
                    }
                    .disabled(!show.enabled)
                }
                if let resident = props.directResident {
                    ProfileAvatarButton(action: resident.openProfile, send: header) {
                        AvatarView(initial: resident.initial, media: resident.avatar, size: 32, send: header)
                    }
                }
            }
        }
        .sheet(isPresented: Binding(get: { props.widgetSheet != nil }, set: {
            if !$0, let sheet = props.widgetSheet { widgets(sheet.close) }
        })) {
            if let sheet = props.widgetSheet {
                RoomWidgetSheetView(props: sheet, send: widgets, frames: widgetFrames)
            }
        }
        .sheet(isPresented: Binding(get: { props.roster != nil }, set: {
            if !$0, let room = props.roster { roster(room.close.event) }
        })) {
            if let room = props.roster {
                RoomRosterView(props: room, send: roster)
                    .residentProfileSheet(profile, send: profileEvents, statusEvents: profileStatusEvents,
                        ownerEvents: profileOwnerEvents, camera: profileCamera)
            }
        }
        .sheet(isPresented: Binding(get: { props.image != nil }, set: {
            if !$0, let item = props.image { image(item.close) }
        })) {
            if let item = props.image { TalkImageSheet(props: item, send: image) }
        }
        .sheet(isPresented: Binding(get: { props.reactionSheet != nil }, set: {
            if !$0, let sheet = props.reactionSheet { reactions(sheet.close) }
        })) {
            if let sheet = props.reactionSheet { TalkReactionSheet(props: sheet, send: reactions) }
        }
    }
}

private struct RoomRosterView: View {
    let props: RoomRosterProps
    let send: EventSink

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if !props.description.isEmpty {
                        Text(verbatim: props.description).font(.subheadline).foregroundStyle(Palette.textSecondary)
                        ViewThatFits(in: .horizontal) {
                            HStack { descriptionActions }.fixedSize(horizontal: true, vertical: false)
                            VStack(alignment: .leading) { descriptionActions }
                        }
                        if let error = props.failure { Text(error).font(.footnote).foregroundStyle(Palette.danger) }
                    }
                    ForEach(props.residents) { resident in ResidentRow(props: resident, send: send) }
                    if let leave = props.leave { TalkButton(action: leave, send: send) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(16)
            }
            .navigationTitle(props.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button(props.close.label) { send(props.close.event) } }
            }
        }
        .tint(Palette.text)
        .presentationDetents([.medium, .large])
        .onChange(of: props.failure) {
            if let message = props.failure { AccessibilityNotification.Announcement(message).post() }
        }
        .alert(props.confirmation?.title ?? "", isPresented: .constant(props.confirmation != nil),
            presenting: props.confirmation) { alert in
            if let confirm = alert.confirm {
                Button(confirm.label, role: .destructive) { send(confirm.event) }
            }
            Button(alert.dismiss.label, role: .cancel) { send(alert.dismiss.event) }
        } message: { Text($0.message) }
    }

    @ViewBuilder private var descriptionActions: some View {
        if let byline = props.byline { Text(byline).font(.caption).foregroundStyle(Palette.textSecondary) }
        if let reset = props.reset {
            Button(reset.label) { send(reset.event) }.font(.footnote).underline()
                .frame(minHeight: 44).disabled(!reset.enabled)
        }
    }
}

private struct TalkTimeline: View {
    let props: TimelineProps
    let send: EventSink
    let dismissKeyboard: () -> Void
    private struct VerticalExtent: Equatable {
        let content: CGFloat
        let viewport: CGFloat
    }

    // The reader's scroll position and near-end state belong to this timeline's layout.
    @State private var position = ScrollPosition(idType: String.self, edge: .bottom)
    @State private var followingEnd = true

    var body: some View {
        ScrollView {
            VStack(spacing: 12) {
                Group {
                    if let older = props.older { TalkButton(action: older, send: send) }
                    if let note = props.historyNote {
                        Text(note).font(.subheadline).foregroundStyle(Palette.textSecondary)
                    }
                    if let retry = props.retryHistory { TalkButton(action: retry, send: send) }
                }
                .padding(.horizontal, 16)
                LazyVStack(spacing: 12) {
                    ForEach(props.rows) { row in
                        SpeechRow(props: row, send: send).padding(.horizontal, 16)
                    }
                }
                .scrollTargetLayout()
            }
            .padding(.vertical, 12)
        }
        .contentShape(Rectangle())
        .simultaneousGesture(TapGesture().onEnded { dismissKeyboard() })
        .scrollDismissesKeyboard(.interactively)
        .scrollPosition($position)
        .onScrollTargetVisibilityChange(idType: String.self, threshold: 0.01) {
            send(props.visibilityChanged($0))
        }
        .onScrollPhaseChange { previous, phase, context in
            if phase == .interacting {
                followingEnd = false
            } else if phase == .idle, previous != .idle, previous != .tracking {
                let geometry = context.geometry
                followingEnd = geometry.contentSize.height - geometry.visibleRect.maxY < 72
            }
        }
        .onScrollGeometryChange(for: VerticalExtent.self) { geometry in
            VerticalExtent(content: geometry.contentSize.height, viewport: geometry.containerSize.height)
        } action: { _, _ in
            if followingEnd, position.edge != .bottom { position.scrollTo(edge: .bottom) }
        }
        .onChange(of: props.scrollToEndRevision) {
            followingEnd = true
            position.scrollTo(edge: .bottom)
        }
    }
}

private struct SpeechRow: View {
    let props: TalkRowProps
    let send: EventSink
    @ScaledMetric(relativeTo: .body) private var avatarSize = 24.0

    var body: some View {
        VStack(spacing: 8) {
            if let day = props.day {
                Text(day).font(.caption.weight(.semibold)).foregroundStyle(Palette.textSecondary)
                    .padding(.vertical, 3)
            }
            if let movement = props.movement {
                if let action = props.openProfile {
                    Button { send(action.event) } label: { systemLine(movement) }
                        .buttonStyle(.plain)
                } else {
                    systemLine(movement)
                }
            } else {
                VStack(alignment: props.own ? .trailing : .leading, spacing: 5) {
                    if !props.own {
                        HStack(spacing: 7) {
                            ProfileAvatarButton(action: props.openProfile, send: send) {
                                AvatarView(initial: props.initial, media: props.avatar, size: avatarSize, send: send)
                            }
                            Text(props.speaker).font(.caption.weight(.semibold))
                            time
                        }
                    }
                    if let menu = props.speechMenu {
                        bubble.modifier(SpeechMenu(props: menu, send: send))
                    } else {
                        bubble
                    }
                    if !props.reactions.isEmpty {
                        ReactionChips(chips: props.reactions, picker: props.speechMenu?.picker, own: props.own, send: send)
                    }
                    if let notice = props.reactionNotice {
                        ReactionNotice(props: notice, send: send)
                    }
                    if props.own { time }
                    if let delivery = props.delivery {
                        Label(delivery, systemImage: "exclamationmark.circle")
                            .font(.caption).foregroundStyle(Palette.onWarningMuted)
                            .padding(.horizontal, 6).padding(.vertical, 4)
                            .background(Palette.warningMuted, in: RoundedRectangle(cornerRadius: 6))
                    }
                }
                .padding(props.own ? .leading : .trailing, 24)
                .frame(maxWidth: .infinity, alignment: props.own ? .trailing : .leading)
            }
        }
    }

    private var bubble: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !props.addresses.isEmpty {
                Text(props.addresses.joined(separator: "　"))
                    .font(.subheadline.weight(.semibold))
            }
            if !props.text.isEmpty { SpeechMarkdown(source: props.text, send: send) }
            ForEach(props.images) { attachment in TalkImageTile(props: attachment, send: send) }
        }
        .padding(10)
        .background(props.own ? Palette.neutral : Palette.surface, in: RoundedRectangle(cornerRadius: 12))
    }

    private func systemLine(_ text: String) -> some View {
        Text("\(text)　\(props.time)")
            .underline(props.openProfile != nil)
            .font(.caption).foregroundStyle(Palette.textSecondary)
            .multilineTextAlignment(.center)
    }

    private var time: some View {
        Text(props.time).font(.caption2).foregroundStyle(Palette.textSecondary).monospacedDigit()
    }
}

struct AvatarView: View {
    let initial: String
    let media: MediaProps?
    let size: CGFloat
    let send: EventSink

    var body: some View {
        Group {
            if let data = media?.data, let image = UIImage(data: data) {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                Text(initial).font(.subheadline.weight(.semibold))
            }
        }
        .frame(width: size, height: size)
        .background(Palette.neutral, in: RoundedRectangle(cornerRadius: 8))
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .accessibilityHidden(true)
        .task(id: media?.load) { if let load = media?.load { send(load) } }
    }
}

struct TalkNoticeView: View {
    let text: String
    let symbol: String
    let dismiss: ActionProps?
    let send: EventSink

    var body: some View {
        HStack(alignment: .center, spacing: 8) {
            Label(text, systemImage: symbol)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let dismiss {
                Button { send(dismiss.event) } label: {
                    Image(systemName: "xmark")
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(dismiss.label)
            }
        }
        .font(.subheadline)
        .foregroundStyle(Palette.onWarningMuted)
        .padding(8)
        .background(Palette.warningMuted, in: RoundedRectangle(cornerRadius: 10))
    }
}

struct TalkButton: View {
    let action: ActionProps
    let send: EventSink

    var body: some View {
        Button { send(action.event) } label: {
            Text(action.label)
                .font(.subheadline.weight(.semibold))
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .foregroundStyle(Palette.text)
                .background(Palette.neutral, in: RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .opacity(action.enabled ? 1 : 0.5)
        .disabled(!action.enabled)
    }
}
