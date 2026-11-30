import PenelopeCore
import SwiftUI
import UIKit

struct TalkView: View {
    let props: TalkProps
    let header: EventSink
    let timeline: EventSink
    let footer: EventSink
    let composer: EventSink
    let composerInput: ComposerSink
    let roster: EventSink
    let image: EventSink
    let profile: ResidentProfileProps?
    let profileEvents: EventSink
    @FocusState private var editorFocused: Bool

    var body: some View {
        VStack(spacing: 0) {
            TalkTimeline(props: props.timeline, send: timeline) { editorFocused = false }
            Divider()
            VStack(alignment: .leading, spacing: 8) {
                Group {
                    if let notice = props.notice {
                        Label(notice, systemImage: "exclamationmark.circle")
                            .font(.subheadline)
                            .foregroundStyle(Palette.onWarningMuted)
                            .padding(8)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Palette.warningMuted, in: RoundedRectangle(cornerRadius: 10))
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
        .navigationSubtitle(props.subtitle)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if let show = props.showResidents {
                    Button(show.label) { header(show.event) }.disabled(!show.enabled)
                }
                if let resident = props.directResident {
                    AvatarView(initial: resident.initial, media: resident.avatar, size: 32, send: header)
                    if !resident.personalPages.isEmpty { PersonalPageMenu(actions: resident.personalPages, send: header) }
                }
            }
        }
        .sheet(isPresented: Binding(get: { props.roster != nil }, set: {
            if !$0, let room = props.roster { roster(room.close.event) }
        })) {
            if let room = props.roster {
                RoomRosterView(props: room, send: roster)
                    .residentProfileSheet(profile, send: profileEvents)
            }
        }
        .sheet(isPresented: Binding(get: { props.image != nil }, set: {
            if !$0, let item = props.image { image(item.close) }
        })) {
            if let item = props.image { TalkImageSheet(props: item, send: image) }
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
                        Text(props.description).font(.subheadline).foregroundStyle(Palette.textSecondary)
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
                Text("\(movement)　\(props.time)").font(.caption).foregroundStyle(Palette.textSecondary)
                    .multilineTextAlignment(.center)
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
