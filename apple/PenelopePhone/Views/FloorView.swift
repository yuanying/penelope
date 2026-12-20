import PenelopeCore
import SwiftUI

struct FloorView: View {
    let props: FloorProps
    let header: EventSink
    let rooms: EventSink
    let away: EventSink
    let dock: EventSink

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack(alignment: .top, spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(props.name)
                            .font(.largeTitle.bold())
                            .accessibilityAddTraits(.isHeader)
                        Text("間取り")
                            .font(.subheadline)
                            .foregroundStyle(Palette.textSecondary)
                    }
                    Spacer(minLength: 0)
                    if let profile = props.ownProfile {
                        Button { header(profile.event) } label: {
                            Image(systemName: "person.crop.circle")
                                .font(.title3)
                                .frame(width: 44, height: 44)
                                .background(Palette.surface, in: RoundedRectangle(cornerRadius: 10))
                                .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(Palette.border) }
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(profile.label)
                    }
                    SettingsButton(action: props.settings, send: header)
                }
                if props.loading {
                    ProgressView()
                        .frame(maxWidth: .infinity)
                        .padding()
                } else {
                    ForEach(props.rooms) { room in RoomTile(props: room, send: rooms) }
                    VStack(alignment: .leading, spacing: 10) {
                        Text("出かけている")
                            .font(.headline)
                            .accessibilityAddTraits(.isHeader)
                        if let empty = props.awayEmpty {
                            Text(empty)
                                .font(.subheadline)
                                .foregroundStyle(Palette.textSecondary)
                        }
                        if let party = props.awayParty { AwayPartyView(props: party, send: away) }
                        ForEach(props.away) { resident in ResidentRow(props: resident, send: away) }
                        if let history = props.outingHistory { ConversationButton(props: history, send: away) }
                    }
                    .padding(14)
                    .modifier(TileStyle())
                }
            }
            .padding(16)
            .frame(maxWidth: 600)
            .frame(maxWidth: .infinity)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(alignment: .leading, spacing: 8) {
                if let notice = props.notice {
                    TalkNoticeView(text: notice, symbol: props.dismissNotice == nil ? "wifi.slash" : "exclamationmark.circle",
                        dismiss: props.dismissNotice, send: dock)
                }
                if let conversation = props.dock {
                    ConversationDock(props: conversation, send: dock)
                } else if let empty = props.dockEmpty {
                    Text(empty)
                        .font(.subheadline)
                        .foregroundStyle(Palette.textSecondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .frame(maxWidth: 600)
            .frame(maxWidth: .infinity)
            .background(Palette.background)
        }
        .foregroundStyle(Palette.text)
        .background(Palette.background.ignoresSafeArea())
    }
}

private struct RoomTile: View {
    let props: RoomProps
    let send: EventSink

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline) {
                    name.fixedSize()
                    Spacer(minLength: 8)
                    capacity.fixedSize()
                }
                VStack(alignment: .leading, spacing: 4) {
                    name
                    capacity
                }
            }
            if !props.description.isEmpty {
                Text(props.description)
                    .font(.subheadline)
                    .foregroundStyle(Palette.textSecondary)
            }
            ForEach(props.residents) { resident in ResidentRow(props: resident, send: send) }
            if let speech = props.lastSpeech {
                Text(speech)
                    .font(.subheadline)
                    .lineLimit(1)
                    .foregroundStyle(Palette.textSecondary)
            }
            if let here = props.here {
                Label(here, systemImage: "location.fill")
                    .font(.caption.weight(.semibold))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(Palette.accent, in: Capsule())
                    .foregroundStyle(Palette.onAccent)
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { actions }
                VStack(alignment: .leading, spacing: 4) { actions }
            }
        }
        .padding(14)
        .modifier(TileStyle(highlighted: props.here != nil))
    }

    @ViewBuilder private var actions: some View {
        ConversationButton(props: props.open, send: send)
        if let enter = props.enter { TalkButton(action: enter, send: send) }
    }

    private var name: some View {
        Text(props.name).font(.headline).accessibilityAddTraits(.isHeader)
    }

    private var capacity: some View {
        Text(props.capacity).font(.caption).foregroundStyle(Palette.textSecondary)
    }
}

struct ResidentRow: View {
    let props: ResidentProps
    let send: EventSink
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var avatarSize = 32.0

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 8))

        return layout {
            HStack(spacing: 8) {
                ProfileAvatarButton(action: props.openProfile, send: send) {
                    AvatarView(initial: props.initial, media: props.avatar, size: avatarSize, send: send)
                        .overlay(alignment: .topLeading) {
                            if let mark = props.approvalMark {
                                Text(mark).font(.caption2.bold()).padding(3)
                                    .foregroundStyle(Palette.onWarningMuted).background(Palette.warningMuted, in: Circle())
                                    .offset(x: -avatarSize / 6, y: -avatarSize / 6)
                            }
                        }
                        .overlay(alignment: .bottomTrailing) {
                            if props.sleep != nil {
                                Image(systemName: "moon.fill")
                                    .font(.caption2)
                                    .padding(2)
                                    .background(Palette.accent, in: Circle())
                                    .foregroundStyle(Palette.onAccent)
                                    .overlay { Circle().strokeBorder(Palette.border) }
                                    .offset(x: avatarSize / 6, y: avatarSize / 6)
                            }
                        }
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(props.name).font(.subheadline.weight(.semibold))
                    if let note = props.note {
                        Text(note).font(.caption).lineLimit(1).foregroundStyle(Palette.textSecondary)
                    }
                    if let state = props.sleep ?? props.presence {
                        Text(state)
                            .font(.caption)
                            .foregroundStyle(Palette.textSecondary)
                    }
                    if let place = props.place { OutingPlaceLine(props: place) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if !props.personalPages.isEmpty { PersonalPageMenu(actions: props.personalPages, send: send) }
            if let direct = props.direct { ConversationButton(props: direct, send: send) }
        }
    }
}

struct PersonalPageMenu: View {
    let actions: [ActionProps]
    let send: EventSink

    var body: some View {
        Menu {
            ForEach(actions, id: \.label) { action in
                Button(action.label) { send(action.event) }.disabled(!action.enabled)
            }
        } label: {
            Image(systemName: "arrow.up.right.square")
                .frame(minWidth: 44, minHeight: 44)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("個人のページ")
    }
}

private struct ConversationDock: View {
    let props: DockProps
    let send: EventSink

    var body: some View {
        Button { send(props.action.event) } label: {
            HStack(spacing: 10) {
                Image(systemName: "bubble.left.and.bubble.right")
                    .font(.title3)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(props.action.label).font(.subheadline.weight(.semibold))
                    Text(props.room).font(.caption.weight(.semibold))
                    Text(props.preview)
                        .font(.caption)
                        .foregroundStyle(Palette.textSecondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                if let unread = props.unread { UnreadBadge(props: unread) }
            }
            .padding(12)
            .modifier(TileStyle())
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(.plain)
        .disabled(!props.action.enabled)
    }
}

struct ConversationButton: View {
    let props: ConversationLabelProps
    let send: EventSink

    var body: some View {
        Button { send(props.action.event) } label: {
            HStack(spacing: 6) {
                Text(props.action.label)
                if let unread = props.unread { UnreadBadge(props: unread) }
            }
            .font(.subheadline.weight(.medium))
            .padding(.horizontal, 10)
            .frame(minHeight: 44)
            .background(Palette.neutral, in: RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .disabled(!props.action.enabled)
    }
}

private struct UnreadBadge: View {
    let props: BadgeProps

    var body: some View {
        Text(props.text)
            .font(.caption2.weight(.bold))
            .monospacedDigit()
            .padding(.horizontal, 6)
            .padding(.vertical, 3)
            .foregroundStyle(Palette.onAccent)
            .background(Palette.accent, in: Capsule())
            .accessibilityLabel(props.accessibilityLabel)
    }
}

private struct TileStyle: ViewModifier {
    var highlighted = false

    func body(content: Content) -> some View {
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.surface, in: RoundedRectangle(cornerRadius: 12))
            .overlay {
                RoundedRectangle(cornerRadius: 12)
                    .strokeBorder(highlighted ? Palette.accent : Palette.border, lineWidth: highlighted ? 1.5 : 1)
            }
    }
}
