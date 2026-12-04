import Foundation

public struct TalkReactionProps: Equatable, Sendable, Identifiable {
    public let id: String
    public let emoji: String
    public let count: Int
    public let mine: Bool
    public let action: ActionProps
    public let people: ActionProps
}

public struct SpeechMenuProps: Equatable, Sendable {
    public let quick: [ReactionChoiceProps]
    public let picker: ActionProps?
    public let people: ActionProps?
    public let copy: ActionProps?
}

public struct ReactionChoiceProps: Equatable, Sendable, Identifiable {
    public let id: String
    public let emoji: String
    public let mine: Bool
    public let action: ActionProps
}

public struct ReactionPickerProps: Equatable, Sendable {
    public struct Section: Equatable, Sendable, Identifiable {
        public let id: String
        public let title: String
        public let choices: [ReactionChoiceProps]
    }

    public let query: String
    public let notice: String?
    public let empty: String?
    public let sections: [Section]

    public func queryChanged(_ text: String) -> AppEvent { .reactionQueryChanged(text) }
}

public struct ReactionPeopleProps: Equatable, Sendable {
    public struct Section: Equatable, Sendable, Identifiable {
        public let id: String
        public let emoji: String
        public let title: String
        public let people: [Person]
    }

    public struct Person: Equatable, Sendable, Identifiable {
        public let id: String
        public let name: String
        public let initial: String
        public let avatar: MediaProps?
        public let badge: String?
    }

    public let quote: String?
    public let empty: String?
    public let sections: [Section]
}

public enum ReactionSheetProps: Equatable, Sendable {
    case picker(ReactionPickerProps)
    case people(ReactionPeopleProps)

    public var close: AppEvent { .reactionSheetClosed }
}

extension AppProps {
    private static let emojiCategoryLabels = [
        "Smileys & Emotion": "顔と気持ち", "People & Body": "人と体", "Animals & Nature": "動物と自然",
        "Food & Drink": "食べ物と飲み物", "Travel & Places": "旅行と場所", "Activities": "活動",
        "Objects": "もの", "Symbols": "記号", "Flags": "旗",
    ]

    static func speechReactions(_ row: HouseConversationEvent, ref: ConversationRef, log: ConversationLog,
        home: HouseSnapshot, online: Bool, frequent: [String]) -> (chips: [TalkReactionProps], menu: SpeechMenuProps?, notice: String?) {
        guard row.kind == .speech else { return ([], nil, nil) }
        let edits = log.reactionEdits[row.id] ?? ReactionEdits()
        let groups = edits.shown(row.reactions ?? [], you: home.you)
        let active = online && row.reactionVersion != nil
        let mine = Set(groups.lazy.filter(\.mine).map(\.emoji))
        let limit = mine.count >= ReactionEdits.maximumPerSpeech
        let chips = groups.map { group in
            let names = group.actors.prefix(10).map { $0.name + ($0.ref == home.you.ref ? "（自分）" : "") }.joined(separator: "・")
            let remaining = group.count - min(10, group.actors.count)
            let label = "\(group.emoji)、\(group.count) 人: \(names)" + (remaining > 0 ? " ほか \(remaining) 人" : "")
            return TalkReactionProps(id: group.emoji, emoji: EmojiNames.glyph(group.emoji), count: group.count, mine: group.mine,
                action: ActionProps(label: label, event: .toggleReaction(ref, row.id, group.emoji),
                    enabled: active && edits.changes[group.emoji] == nil && (!limit || group.mine)),
                people: ActionProps(label: "誰が付けたか", event: .reactionPeopleOpened(ref, row.id, emoji: group.emoji)))
        }
        let menu = SpeechMenuProps(quick: row.reactions == nil ? [] : frequent.prefix(5).map {
            reactionChoice($0, ref: ref, id: row.id, mine: mine, active: active, edits: edits)
        }, picker: row.reactions == nil ? nil : ActionProps(label: "リアクションを付ける", event: .reactionPickerOpened(ref, row.id), enabled: active),
            people: groups.isEmpty ? nil : ActionProps(label: "リアクションを見る", event: .reactionPeopleOpened(ref, row.id, emoji: nil)),
            copy: row.text?.isEmpty == false ? ActionProps(label: "文字をコピー", event: .copySpeech(ref, row.id)) : nil)
        let notice = edits.failure?.notice ?? (limit ? ReactionEdits.Failure.limitNotice : nil)
        return (chips, menu, notice)
    }

    static func reactionSheet(_ ref: ConversationRef, log: ConversationLog, home: HouseSnapshot, state: AppState,
        frequent: [String]) -> ReactionSheetProps? {
        guard let sheet = state.talk.reactionSheet, let row = log.rows[sheet.id] else { return nil }
        let edits = log.reactionEdits[row.id] ?? ReactionEdits()
        let groups = edits.shown(row.reactions ?? [], you: home.you)
        let online = state.connection != nil
        switch sheet {
        case .picker(_, let query):
            let active = online && row.reactionVersion != nil
            let mine = Set(groups.lazy.filter(\.mine).map(\.emoji))
            let limit = mine.count >= ReactionEdits.maximumPerSpeech
            let notice = !active ? ReactionEdits.Failure.offline.notice : limit ? ReactionEdits.Failure.limitNotice : nil
            let sections: [(String, String, [String])]
            if query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                sections = [("frequent", "よく使う", frequent)] + EmojiNames.categories.map { key, names in
                    (key, emojiCategoryLabels[key] ?? key, names)
                }
            } else {
                let found = EmojiNames.search(query, frequent: frequent)
                sections = found.isEmpty ? [] : [("results", "「\(query)」 \(found.count) 件", found)]
            }
            return .picker(.init(query: query, notice: notice, empty: sections.isEmpty ? "当てはまる絵文字がありません。" : nil,
                sections: sections.map { key, label, names in
                    .init(id: key, title: label, choices: names.map {
                        reactionChoice($0, ref: ref, id: row.id, mine: mine, active: active, edits: edits)
                    })
                }))
        case .people(_, let first):
            let ordered = groups.sorted { ($0.emoji == first ? 0 : 1) < ($1.emoji == first ? 0 : 1) }
            let residents = Dictionary(home.residents.map { ($0.ref, $0) }, uniquingKeysWith: { first, _ in first })
            return .people(.init(quote: row.text?.isEmpty == false ? "\(row.actor.name)「\(row.text ?? "")」" : nil,
                empty: ordered.isEmpty ? "リアクションはまだありません。" : nil, sections: ordered.map { group in
                    .init(id: group.emoji, emoji: EmojiNames.glyph(group.emoji), title: ":\(group.emoji): \(group.count) 人",
                        people: group.actors.map { actor in
                            let avatar = face(residents[actor.ref] ?? actor).map { media(.avatar($0), state: state) }
                            return .init(id: "\(actor.kind.rawValue):\(actor.id)", name: actor.name, initial: String(actor.name.prefix(1)),
                                avatar: avatar, badge: actor.ref == home.you.ref ? "自分" : nil)
                        })
                }))
        }
    }

    private static func reactionChoice(_ emoji: String, ref: ConversationRef, id: String, mine: Set<String>,
        active: Bool, edits: ReactionEdits) -> ReactionChoiceProps {
        let selected = mine.contains(emoji)
        return .init(id: emoji, emoji: EmojiNames.glyph(emoji), mine: selected,
            action: .init(label: "\(emoji) を\(selected ? "外す" : "付ける")", event: .toggleReaction(ref, id, emoji),
                enabled: active && edits.changes[emoji] == nil && (selected || mine.count < ReactionEdits.maximumPerSpeech)))
    }
}
