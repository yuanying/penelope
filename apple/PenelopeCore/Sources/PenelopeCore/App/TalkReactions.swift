import Foundation

enum ReactionSheet: Equatable, Sendable {
    case picker(id: String, query: String)
    case people(id: String, emoji: String?)

    var id: String {
        switch self {
        case .picker(let id, _), .people(let id, _): id
        }
    }
}

struct ReactionEdits: Equatable, Sendable {
    static let maximumPerSpeech = ContractLimits.houseReactionLimitPerUser

    struct Change: Equatable, Sendable {
        enum Phase: Equatable, Sendable { case requesting, echoed, awaitingEcho }

        let ticket: Int
        let sent: Bool
        var wanted: Bool
        var phase: Phase = .requesting
        var unseenOpposite = false

        var showsIntent: Bool { phase != .echoed || wanted != sent }
    }

    enum Failure: Equatable, Sendable {
        case limit, gone
        case offline(emoji: String, adding: Bool)
        case refused(emoji: String, adding: Bool)

        static let limitNotice = "1 つの発言に付けられるのは 1 人 \(ReactionEdits.maximumPerSpeech) 個までです。どれかを外すと付けられます。"

        var retry: (emoji: String, adding: Bool)? {
            switch self {
            case .offline(let emoji, let adding), .refused(let emoji, let adding): (emoji, adding)
            case .limit, .gone: nil
            }
        }

        static let offlineNotice = "接続が戻ると付け外しできます。"

        var notice: String {
            switch self {
            case .limit: Self.limitNotice
            case .gone: "この発言には、もう付けられません。"
            case .offline: Self.offlineNotice
            case .refused(let emoji, let adding):
                "\(EmojiNames.glyph(emoji)) を\(adding ? "付けられません" : "外せません")でした。"
            }
        }
    }

    var changes: [String: Change] = [:]
    var failure: Failure?

    func shown(_ confirmed: [HouseReactionGroup], you: HouseSnapshot.Resident) -> [HouseReactionGroup] {
        var groups = confirmed
        for (emoji, change) in changes.sorted(by: { $0.value.ticket < $1.value.ticket }) where change.showsIntent {
            if let index = groups.firstIndex(where: { $0.emoji == emoji }) {
                guard change.wanted != groups[index].mine else { continue }
                groups[index].mine = change.wanted
                if change.wanted {
                    groups[index].actors.append(you)
                    groups[index].count += 1
                } else if groups[index].count > 1 {
                    groups[index].actors.removeAll { $0.ref == you.ref }
                    groups[index].count -= 1
                } else {
                    groups.remove(at: index)
                }
            } else if change.wanted {
                groups.append(.init(emoji: emoji, count: 1, actors: [you], mine: true))
            }
        }
        return groups
    }
}

extension HouseConversationEvent {
    mutating func mergeReactions(_ groups: [HouseReactionGroup], version: Int) {
        guard version > (reactionVersion ?? -1) else { return }
        let positions = Dictionary((reactions ?? []).enumerated().map { ($0.element.emoji, $0.offset) },
            uniquingKeysWith: { first, _ in first })
        reactions = groups.sorted { (positions[$0.emoji] ?? positions.count) < (positions[$1.emoji] ?? positions.count) }
        reactionVersion = version
    }

    func hasOwnReaction(_ emoji: String) -> Bool {
        reactions?.contains { $0.emoji == emoji && $0.mine } == true
    }
}

extension ConversationLog {
    mutating func merge(_ update: HouseReactionUpdate) {
        guard var row = rows[update.id] else {
            if update.reactionVersion > (earlyReactions[update.id]?.reactionVersion ?? -1) {
                earlyReactions[update.id] = update
            }
            return
        }
        guard row.kind == .speech, row.seq == update.seq, update.reactionVersion > (row.reactionVersion ?? -1) else { return }
        row.mergeReactions(update.reactions, version: update.reactionVersion)
        rows[row.id] = row
        settleEchoes(for: row)
    }

    mutating func cancelReactionEdits() {
        reactionEdits = reactionEdits.compactMapValues { edits in
            let pending = edits.changes.filter { $0.value.phase == .requesting || $0.value.wanted != $0.value.sent }
                .max { $0.value.ticket < $1.value.ticket }
            let failure = pending.map { ReactionEdits.Failure.offline(emoji: $0.key, adding: $0.value.wanted) } ?? edits.failure
            return failure.map { ReactionEdits(failure: $0) }
        }
    }

    mutating func resetReactions() {
        earlyReactions.removeAll()
        for id in rows.keys { rows[id]?.reactionVersion = nil }
    }

    mutating func settleEchoes(for row: HouseConversationEvent) {
        guard var edits = reactionEdits[row.id] else { return }
        for (emoji, change) in edits.changes {
            guard change.sent == row.hasOwnReaction(emoji) else {
                edits.changes[emoji]?.unseenOpposite = false
                continue
            }
            guard !change.unseenOpposite else { continue }
            switch change.phase {
            case .requesting: edits.changes[emoji]?.phase = .echoed
            case .awaitingEcho: edits.changes[emoji] = nil
            case .echoed: break
            }
        }
        saveReactions(edits, for: row.id)
    }

    mutating func saveReactions(_ edits: ReactionEdits, for id: String) {
        reactionEdits[id] = edits.changes.isEmpty && edits.failure == nil ? nil : edits
    }
}
