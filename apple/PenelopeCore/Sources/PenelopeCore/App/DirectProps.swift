import Foundation

public struct AccountBarProps: Equatable, Sendable {
    public let initial: String
    public let avatar: MediaProps?
    public let profile: ActionProps?
    public let approvals: ApprovalEntryProps?
    public let direct: ConversationLabelProps?
    public let viewingDM: Bool
}

public struct DMListProps: Equatable, Sendable {
    public struct Row: Equatable, Sendable, Identifiable {
        public let id: String
        public let name: String
        public let avatar: MediaProps?
        public let initial: String
        public let detail: String
        public let open: ActionProps
        public let unread: BadgeProps?
    }

    public let residents: [Row]
    public let detached: [Row]
    public let close: ActionProps
}

extension AppProps {
    static func accountBar(_ state: AppState, calendar: Calendar, now: Date?) -> AccountBarProps? {
        guard let home = state.snapshot else { return nil }
        let you = home.you
        let dm = home.direct.isEmpty ? nil : ConversationLabelProps(
            action: ActionProps(label: "DM", event: state.navigation.dm == .list ? .conversationClosed : .dmListOpened),
            unread: badge(home.unread.dms.values.reduce(0, +)))
        return AccountBarProps(initial: String(you.name.prefix(1)), avatar: face(you).map { media(.avatar($0), state: state) },
            profile: profileAction(you, in: home), approvals: approvalEntry(state, calendar: calendar, now: now),
            direct: dm, viewingDM: state.navigation.dm != nil)
    }

    static func dmList(_ state: AppState) -> DMListProps? {
        guard state.navigation.dm == .list, let home = state.snapshot else { return nil }
        var residents: [DMListProps.Row] = []
        var detached: [DMListProps.Row] = []
        for peer in home.direct {
            guard let agent = home.dmAgent(peer), let link = directLink(agent, in: home) else { continue }
            let faceURL = face(agent, expression: peer.sleeping && peer.paused != true ? "sleepy" : nil)
            let row = DMListProps.Row(id: agent.id, name: agent.name, avatar: faceURL.map { media(.avatar($0), state: state) },
                initial: String(agent.name.prefix(1)), detail: dmDetail(peer, in: home), open: link.action, unread: link.unread)
            if peer.resident == false { detached.append(row) } else { residents.append(row) }
        }
        return DMListProps(residents: residents, detached: detached, close: ActionProps(label: "DM を閉じる", event: .conversationClosed))
    }

    static func dmDetail(_ peer: HouseSnapshot.Direct, in home: HouseSnapshot) -> String {
        if peer.paused == true { return "停止中" }
        if peer.sleeping { return "寝ています" }
        if peer.outing == true { return "あなたと同行中" }
        if peer.resident == false {
            if peer.send != .ready { return "送信できません" }
            return peer.connected ? "DM できます" : "未接続・発言は届け待ちになります"
        }
        let ref = ResidentRef(kind: .agent, id: peer.agentId)
        if let room = home.profileResident(ref)?.room { return "\(room.name)にいます" }
        return "出かけています"
    }
}
