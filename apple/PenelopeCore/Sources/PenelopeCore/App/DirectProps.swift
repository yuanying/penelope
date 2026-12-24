import Foundation

public struct TabBarProps: Equatable, Sendable {
    public let selected: AppTab
    public let homeUnread: BadgeProps?
    public let approvals: ApprovalEntryProps?
    public let dmUnread: BadgeProps?
    public let me: ResidentProfileProps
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
}

extension AppProps {
    static func tabBar(_ state: AppState, calendar: Calendar, now: Date?) -> TabBarProps? {
        guard let home = state.snapshot else { return nil }
        let unread = home.unread
        return TabBarProps(selected: state.navigation.tab,
            homeUnread: badge(unread.rooms.values.reduce(unread.outing ?? 0, +)),
            approvals: approvalEntry(state, calendar: calendar, now: now),
            dmUnread: badge(unread.dms.values.reduce(0, +)),
            me: personProfile(home.you, in: home, state: state, calendar: calendar, now: now))
    }

    static func dmList(_ state: AppState) -> DMListProps? {
        guard let home = state.snapshot, !home.direct.isEmpty else { return nil }
        var residents: [DMListProps.Row] = []
        var detached: [DMListProps.Row] = []
        for peer in home.direct {
            guard let agent = home.dmAgent(peer), let link = directLink(agent, in: home) else { continue }
            let faceURL = face(agent, expression: peer.sleeping && !peer.paused ? "sleepy" : nil)
            let row = DMListProps.Row(id: agent.id, name: agent.name, avatar: faceURL.map { media(.avatar($0), state: state) },
                initial: String(agent.name.prefix(1)), detail: dmDetail(peer, in: home), open: link.action, unread: link.unread)
            if peer.resident { residents.append(row) } else { detached.append(row) }
        }
        return DMListProps(residents: residents, detached: detached)
    }

    static func dmDetail(_ peer: HouseSnapshot.Direct, in home: HouseSnapshot) -> String {
        if peer.paused { return "停止中" }
        if peer.sleeping { return "寝ています" }
        if peer.outing == true { return "あなたと同行中" }
        if !peer.resident {
            if peer.send != .ready { return "送信できません" }
            return peer.connected ? "DM できます" : "未接続・発言は届け待ちになります"
        }
        let ref = ResidentRef(kind: .agent, id: peer.agentId)
        if let room = home.profileResident(ref)?.room { return "\(room.name)にいます" }
        return "出かけています"
    }
}
