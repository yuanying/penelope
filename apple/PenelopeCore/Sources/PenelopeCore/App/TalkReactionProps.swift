import Foundation

public struct TalkReactionProps: Equatable, Sendable, Identifiable {
    public let id: String
    public let emoji: String
    public let count: Int
    public let mine: Bool
    public let label: String
    public let toggle: ActionProps?
    public let hint: String?
    public let people: ActionProps
}

public struct SpeechMenuProps: Equatable, Sendable {
    public let quick: [ReactionChoiceProps]
    public let picker: ActionProps?
    public let people: ActionProps?
    public let copy: ActionProps?
}

public struct ReactionNoticeProps: Equatable, Sendable {
    public let text: String
    public let retry: ActionProps?
    public let dismiss: ActionProps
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

private enum ReactionQuote {
    private static let formatting: [(String, String)] = [
        (#"(?m)^ {0,3}(?:[`~]{3,}[^\n]*|#{1,6}[ \t]+|>[ \t]?|[-+*][ \t]+|\d+[.)][ \t]+)"#, ""),
        (#"!?\[([^\]\n]+)\]\([^\n)]*\)"#, "$1"),
        (#"(\*{1,3}|_{1,3}|~~|`+)(?=\S)(.+?)(?<=\S)\1"#, "$2"),
    ]

    static func text(_ source: String) -> String? {
        let plain = formatting.reduce(source) { text, rule in
            text.replacingOccurrences(of: rule.0, with: rule.1, options: .regularExpression)
        }
        let line = plain.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return line.isEmpty ? nil : String(EmojiNames.renderShortcodes(AttributedString(line)).characters)
    }
}

extension AppProps {
    private static let emojiCategoryLabels = [
        "Smileys & Emotion": "顔と気持ち", "People & Body": "人と体", "Animals & Nature": "動物と自然",
        "Food & Drink": "食べ物と飲み物", "Travel & Places": "旅行と場所", "Activities": "活動",
        "Objects": "もの", "Symbols": "記号", "Flags": "旗",
    ]

    static func speechReactions(_ row: HouseConversationEvent, ref: ConversationRef, log: ConversationLog,
        home: HouseSnapshot, online: Bool, frequent: [String]) -> (chips: [TalkReactionProps], menu: SpeechMenuProps?, notice: ReactionNoticeProps?) {
        guard row.kind == .speech else { return ([], nil, nil) }
        let edits = log.reactionEdits[row.id] ?? ReactionEdits()
        let groups = edits.shown(row.reactions ?? [], you: home.you)
        let permitsChanges = home.permitsReactionChanges(in: ref)
        let active = online && row.reactionVersion != nil
        let mine = Set(groups.lazy.filter(\.mine).map(\.emoji))
        let limit = mine.count >= ReactionEdits.maximumPerSpeech
        let chips = groups.map { group in
            let names = group.actors.prefix(10).map { $0.name + ($0.ref == home.you.ref ? "（自分）" : "") }.joined(separator: "・")
            let remaining = group.count - min(10, group.actors.count)
            let label = "\(group.emoji)、\(group.count) 人: \(names)" + (remaining > 0 ? " ほか \(remaining) 人" : "")
            let toggle = permitsChanges ? ActionProps(label: label, event: .toggleReaction(ref, row.id, group.emoji),
                enabled: active && (!limit || group.mine)) : nil
            let hint: String?
            if !permitsChanges { hint = "入室すると付け外しできます。" }
            else if !active { hint = ReactionEdits.Failure.offlineNotice }
            else if limit && !group.mine { hint = ReactionEdits.Failure.limitNotice }
            else { hint = nil }
            return TalkReactionProps(id: group.emoji, emoji: EmojiNames.glyph(group.emoji), count: group.count, mine: group.mine,
                label: label, toggle: toggle, hint: hint,
                people: ActionProps(label: "誰が付けたか", event: .reactionPeopleOpened(ref, row.id, emoji: group.emoji)))
        }
        let offersPicker = permitsChanges && active && row.reactions != nil
        let menu = SpeechMenuProps(quick: offersPicker ? frequent.prefix(5).map {
            reactionChoice($0, ref: ref, id: row.id, mine: mine, active: active)
        } : [], picker: offersPicker ? ActionProps(label: "リアクションを付ける", event: .reactionPickerOpened(ref, row.id)) : nil,
            people: groups.isEmpty ? nil : ActionProps(label: "リアクションを見る", event: .reactionPeopleOpened(ref, row.id, emoji: nil)),
            copy: row.text?.isEmpty == false ? ActionProps(label: "文字をコピー", event: .copySpeech(ref, row.id)) : nil)
        let notice = permitsChanges ? edits.failure.map { failure in
            ReactionNoticeProps(text: failure.notice,
                retry: failure.retry.map { _ in ActionProps(label: "もう一度", event: .retryReaction(ref, row.id), enabled: active) },
                dismiss: ActionProps(label: "閉じる", event: .dismissReactionFailure(ref, row.id)))
        } : nil
        return (chips, menu.picker != nil || menu.people != nil || menu.copy != nil ? menu : nil, notice)
    }

    static func reactionSheet(_ ref: ConversationRef, log: ConversationLog, home: HouseSnapshot, state: AppState,
        frequent: [String]) -> ReactionSheetProps? {
        guard let sheet = state.navigation.reactionSheet, let row = log.rows[sheet.id] else { return nil }
        let edits = log.reactionEdits[row.id] ?? ReactionEdits()
        let groups = edits.shown(row.reactions ?? [], you: home.you)
        let online = state.connection != nil
        switch sheet {
        case .picker(_, let query):
            let active = online && row.reactionVersion != nil
            let mine = Set(groups.lazy.filter(\.mine).map(\.emoji))
            let limit = mine.count >= ReactionEdits.maximumPerSpeech
            let notice = !active ? ReactionEdits.Failure.offlineNotice : limit ? ReactionEdits.Failure.limitNotice : nil
            let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
            let sections: [(String, String, [String])]
            if search.isEmpty {
                sections = [("frequent", "よく使う", frequent)] + EmojiNames.categories.map { key, names in
                    (key, emojiCategoryLabels[key] ?? key, names)
                }
            } else {
                let found = EmojiNames.search(search, frequent: frequent)
                sections = found.isEmpty ? [] : [("results", "「\(search)」 \(found.count) 件", found)]
            }
            return .picker(.init(query: query, notice: notice, empty: sections.isEmpty ? "当てはまる絵文字がありません。" : nil,
                sections: sections.map { key, label, names in
                    .init(id: key, title: label, choices: names.map {
                        reactionChoice($0, ref: ref, id: row.id, mine: mine, active: active)
                    })
                }))
        case .people(_, let first):
            let ordered = groups.sorted { ($0.emoji == first ? 0 : 1) < ($1.emoji == first ? 0 : 1) }
            let residents = Dictionary(home.residents.map { ($0.ref, $0) }, uniquingKeysWith: { first, _ in first })
            let quote = row.text.flatMap(ReactionQuote.text).map { "\(row.actor.name)「\($0)」" }
            return .people(.init(quote: quote,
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
        active: Bool) -> ReactionChoiceProps {
        let selected = mine.contains(emoji)
        return .init(id: emoji, emoji: EmojiNames.glyph(emoji), mine: selected,
            action: .init(label: "\(emoji) を\(selected ? "外す" : "付ける")", event: .toggleReaction(ref, id, emoji),
                enabled: active && (selected || mine.count < ReactionEdits.maximumPerSpeech)))
    }
}
