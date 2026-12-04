import PenelopeCore
import SwiftUI
import UIKit

struct SpeechMenu: ViewModifier {
    let props: SpeechMenuProps
    let send: EventSink

    func body(content: Content) -> some View {
        let menu = content.contextMenu {
            if let picker = props.picker {
                ControlGroup {
                    ForEach(props.quick) { choice in
                        Button { send(choice.action.event) } label: {
                            Label {
                                Text(choice.action.label)
                            } icon: {
                                Image(uiImage: Self.menuIcon(choice.emoji))
                            }
                        }
                        .disabled(!choice.action.enabled)
                        .accessibilityAddTraits(choice.mine ? .isSelected : [])
                    }
                    menuButton(picker, title: "探す", icon: "face.smiling.inverse")
                }
                .controlGroupStyle(.palette)
                menuButton(picker, title: "絵文字を探す", icon: "face.smiling.inverse")
            }
            if let people = props.people { menuButton(people, title: people.label, icon: "person.2") }
            if let copy = props.copy { menuButton(copy, title: copy.label, icon: "doc.on.doc") }
        }
        if let picker = props.picker, picker.enabled {
            menu.accessibilityAction(named: Text(picker.label)) { send(picker.event) }
        } else {
            menu
        }
    }

    private func menuButton(_ action: ActionProps, title: String, icon: String) -> some View {
        Button { send(action.event) } label: { Label(title, systemImage: icon) }
            .disabled(!action.enabled)
    }

    private static func menuIcon(_ emoji: String) -> UIImage {
        let size = CGSize(width: 26, height: 26)
        let text = NSAttributedString(string: emoji, attributes: [.font: UIFont.systemFont(ofSize: 21)])
        let measured = text.size()
        let point = CGPoint(x: (size.width - measured.width) / 2, y: (size.height - measured.height) / 2)
        return UIGraphicsImageRenderer(size: size).image { _ in text.draw(at: point) }.withRenderingMode(.alwaysOriginal)
    }
}

struct ReactionChips: View {
    let chips: [TalkReactionProps]
    let picker: ActionProps?
    let own: Bool
    let send: EventSink
    @ScaledMetric(relativeTo: .body) private var height = 30.0

    var body: some View {
        ReactionFlow(trailing: own) {
            ForEach(chips) { chip in
                Button {
                    if chip.action.enabled { send(chip.action.event) }
                } label: {
                    HStack(spacing: 4) {
                        Text(chip.emoji).font(.body)
                        Text(chip.count.formatted()).font(.caption.weight(.bold)).monospacedDigit()
                    }
                    .foregroundStyle(chip.mine ? Palette.onInfoMuted : Palette.text)
                    .padding(.horizontal, 8)
                    .frame(minHeight: height)
                    .background(chip.mine ? Palette.infoMuted : Palette.neutral, in: Capsule())
                    .overlay { if chip.mine { Capsule().strokeBorder(Palette.info, lineWidth: 1.5) } }
                }
                .buttonStyle(.plain)
                .opacity(chip.action.enabled ? 1 : 0.65)
                .highPriorityGesture(LongPressGesture(minimumDuration: 0.45, maximumDistance: 8).onEnded { _ in
                    send(chip.people.event)
                })
                .accessibilityLabel(chip.action.label)
                .accessibilityAddTraits(chip.mine ? .isSelected : [])
                .accessibilityAction(named: Text(chip.people.label)) { send(chip.people.event) }
            }
            if let picker {
                Button { send(picker.event) } label: {
                    Image(systemName: "face.smiling")
                        .overlay(alignment: .topTrailing) {
                            Image(systemName: "plus.circle.fill").font(.caption2)
                                .background(Palette.surface, in: Circle())
                                .offset(x: 4, y: -2)
                        }
                        .padding(.horizontal, 10)
                        .frame(minHeight: height)
                        .background(Palette.neutral, in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(picker.label)
                .disabled(!picker.enabled)
            }
        }
    }
}

private struct ReactionFlow: Layout {
    let trailing: Bool
    private let gap: CGFloat = 6

    struct Line {
        var sizes: [CGSize] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func lines(_ subviews: Subviews, width: CGFloat) -> [Line] {
        var lines: [Line] = []
        var line = Line()
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if !line.sizes.isEmpty, line.width + gap + size.width > width {
                lines.append(line)
                line = Line()
            }
            if !line.sizes.isEmpty { line.width += gap }
            line.sizes.append(size)
            line.width += size.width
            line.height = max(line.height, size.height)
        }
        if !line.sizes.isEmpty { lines.append(line) }
        return lines
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let lines = lines(subviews, width: proposal.width ?? .infinity)
        return CGSize(width: lines.map(\.width).max() ?? 0,
            height: lines.map(\.height).reduce(0, +) + CGFloat(max(0, lines.count - 1)) * gap)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        var index = subviews.startIndex
        for line in lines(subviews, width: bounds.width) {
            var x = trailing ? bounds.maxX - line.width : bounds.minX
            for size in line.sizes {
                subviews[index].place(at: CGPoint(x: x, y: y + (line.height - size.height) / 2),
                    anchor: .topLeading, proposal: ProposedViewSize(size))
                index += 1
                x += size.width + gap
            }
            y += line.height + gap
        }
    }
}

struct TalkReactionSheet: View {
    let props: ReactionSheetProps
    let send: EventSink

    var body: some View {
        switch props {
        case .picker(let picker):
            NavigationStack {
                ReactionPicker(props: picker, send: send)
                    .navigationTitle("リアクションを選ぶ")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar { closeButton }
            }
            .presentationDetents([.medium, .large])
        case .people(let people):
            NavigationStack {
                ReactionPeople(props: people, send: send)
                    .navigationTitle("リアクション")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar { closeButton }
            }
            .presentationDetents([.medium])
        }
    }

    private var closeButton: some ToolbarContent {
        ToolbarItem(placement: .confirmationAction) {
            Button("閉じる") { send(props.close) }
        }
    }
}

private struct ReactionPicker: View {
    let props: ReactionPickerProps
    let send: EventSink
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .title2) private var cellHeight = 40.0

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                if let notice = props.notice {
                    Label(notice, systemImage: "info.circle").font(.footnote).foregroundStyle(Palette.textSecondary)
                }
                if let empty = props.empty {
                    Text(empty).font(.subheadline).foregroundStyle(Palette.textSecondary)
                }
                ForEach(props.sections) { section in
                    Text(section.title).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.textSecondary)
                        .accessibilityAddTraits(.isHeader)
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(minimum: 0), spacing: 4),
                        count: typeSize.isAccessibilitySize ? 4 : 7), spacing: 6) {
                        ForEach(section.choices) { choice in
                            Button { send(choice.action.event) } label: {
                                Text(choice.emoji).font(.title2)
                                    .frame(maxWidth: .infinity, minHeight: cellHeight)
                                    .contentShape(Rectangle())
                                    .background(choice.mine ? Palette.infoMuted : .clear, in: RoundedRectangle(cornerRadius: 8))
                                    .overlay {
                                        if choice.mine { RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.info, lineWidth: 1.5) }
                                    }
                            }
                            .buttonStyle(.plain)
                            .disabled(!choice.action.enabled)
                            .opacity(choice.action.enabled ? 1 : 0.45)
                            .accessibilityLabel(choice.action.label)
                            .accessibilityAddTraits(choice.mine ? .isSelected : [])
                        }
                    }
                }
            }
            .padding(16)
        }
        .background(Palette.surface)
        .searchable(text: Binding(get: { props.query }, set: { send(props.queryChanged($0)) }),
            placement: .navigationBarDrawer(displayMode: .always), prompt: "名前で探す（coffee・コーヒー）")
    }
}

private struct ReactionPeople: View {
    let props: ReactionPeopleProps
    let send: EventSink
    @ScaledMetric(relativeTo: .body) private var avatarSize = 28.0

    var body: some View {
        List {
            if let quote = props.quote {
                Text(quote).lineLimit(1).font(.subheadline).foregroundStyle(Palette.textSecondary)
                    .listRowBackground(Color.clear)
            }
            if let empty = props.empty { Text(empty).foregroundStyle(Palette.textSecondary) }
            ForEach(props.sections) { section in
                Section {
                    ForEach(section.people) { person in
                        HStack(spacing: 8) {
                            AvatarView(initial: person.initial, media: person.avatar, size: avatarSize, send: send)
                            Text(person.name)
                            if let badge = person.badge {
                                Text(badge).font(.caption).foregroundStyle(Palette.textSecondary)
                            }
                        }
                        .listRowBackground(Palette.neutral)
                        .accessibilityElement(children: .combine)
                    }
                } header: {
                    HStack(spacing: 6) {
                        Text(section.emoji).font(.title3).accessibilityHidden(true)
                        Text(section.title)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Palette.surface)
    }
}
