import PenelopeCore
import SwiftUI

struct FloorView: View {
    let props: FloorProps
    let send: EventSink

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
                    SettingsButton(action: props.settings, send: send)
                }
                if props.loading {
                    ProgressView()
                        .frame(maxWidth: .infinity)
                        .padding()
                } else {
                    ForEach(props.rooms) { room in RoomTile(props: room) }
                    VStack(alignment: .leading, spacing: 10) {
                        Text("出かけている")
                            .font(.headline)
                            .accessibilityAddTraits(.isHeader)
                        if let empty = props.awayEmpty {
                            Text(empty)
                                .font(.subheadline)
                                .foregroundStyle(Palette.textSecondary)
                        }
                        ForEach(props.away) { resident in ResidentRow(props: resident) }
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
                    Label(notice, systemImage: "wifi.slash")
                        .font(.subheadline)
                        .foregroundStyle(Palette.onWarningMuted)
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Palette.warningMuted, in: RoundedRectangle(cornerRadius: 10))
                }
                if let dock = props.dock {
                    ConversationDock(props: dock)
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
            ForEach(props.residents) { resident in ResidentRow(props: resident) }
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
        }
        .padding(14)
        .modifier(TileStyle(highlighted: props.here != nil))
    }

    private var name: some View {
        Text(props.name).font(.headline).accessibilityAddTraits(.isHeader)
    }

    private var capacity: some View {
        Text(props.capacity).font(.caption).foregroundStyle(Palette.textSecondary)
    }
}

private struct ResidentRow: View {
    let props: ResidentProps
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var avatarSize = 32.0

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 8))

        return layout {
            HStack(spacing: 8) {
                Text(props.initial)
                    .font(.subheadline.weight(.semibold))
                    .frame(width: avatarSize, height: avatarSize)
                    .background(Palette.neutral, in: RoundedRectangle(cornerRadius: 9))
                    .overlay(alignment: .bottomTrailing) {
                        if props.sleep != nil {
                            Image(systemName: "moon.fill")
                                .font(.caption2)
                                .padding(2)
                                .background(Palette.accent, in: Circle())
                                .foregroundStyle(Palette.onAccent)
                        }
                    }
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(props.name).font(.subheadline.weight(.semibold))
                    if let state = props.sleep ?? props.presence {
                        Text(state)
                            .font(.caption)
                            .foregroundStyle(Palette.textSecondary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let direct = props.direct {
                HStack(spacing: 6) {
                    Text(direct.title)
                        .font(.caption.weight(.medium))
                    if let unread = direct.unread { UnreadBadge(props: unread) }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(Palette.neutral, in: RoundedRectangle(cornerRadius: 8))
                .accessibilityElement(children: .combine)
            }
        }
    }
}

private struct ConversationDock: View {
    let props: DockProps

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "bubble.left.and.bubble.right")
                .font(.title3)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text("会話を開く").font(.subheadline.weight(.semibold))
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
        .accessibilityElement(children: .combine)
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
