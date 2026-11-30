import Foundation

public struct ResidentRef: Hashable, Sendable {
    let kind: HouseSnapshot.Resident.Kind
    let id: String

    var key: String { "\(kind.rawValue):\(id)" }
}

extension HouseSnapshot.Resident {
    var ref: ResidentRef { ResidentRef(kind: kind, id: id) }
}

extension HouseSnapshot {
    func profileResident(_ ref: ResidentRef) -> (resident: Resident, room: Room?)? {
        guard ref != you.ref else { return nil }
        for room in rooms {
            if let resident = room.occupants.first(where: { $0.ref == ref }) { return (resident, room) }
        }
        return away.first { $0.ref == ref }.map { ($0, nil) }
    }
}

public struct ResidentProfileProps: Equatable, Sendable {
    public struct Sleepiness: Equatable, Sendable {
        public let fraction: Double
        public let text: String
        public let accessibilityLabel: String
    }

    public let name: String
    public let initial: String
    public let avatar: MediaProps?
    public let state: String?
    public let activity: String?
    public let mood: String?
    public let sleepiness: Sleepiness?
    public let location: String?
    public let direct: ConversationLabelProps?
    public let personalPage: ActionProps?
    public let close: ActionProps
}

extension AppProps {
    static func profileAction(_ resident: HouseSnapshot.Resident, in home: HouseSnapshot) -> ActionProps? {
        guard resident.ref != home.you.ref else { return nil }
        return ActionProps(label: "\(resident.name)のプロフィールを開く", event: .profileOpened(resident.ref))
    }

    static func directLink(_ resident: HouseSnapshot.Resident, in home: HouseSnapshot) -> ConversationLabelProps? {
        guard resident.kind == .agent, home.contains(.dm(resident.id)) else { return nil }
        return ConversationLabelProps(action: ActionProps(label: "1対1", event: .conversationOpened(.dm(resident.id))),
            unread: badge(home.unread.dms[resident.id]))
    }

    static func profile(_ state: AppState, calendar: Calendar) -> ResidentProfileProps? {
        guard let home = state.snapshot, let ref = state.talk.profile,
            let (resident, room) = home.profileResident(ref) else { return nil }
        let initial = String(resident.name.prefix(1))
        let close = ActionProps(label: "プロフィールを閉じる", event: .profileClosed(ref))
        if resident.kind == .person {
            return ResidentProfileProps(name: resident.name, initial: initial,
                avatar: WebLink.url(resident.avatarUrl).map { media(.avatar($0), state: state) },
                state: resident.connected == true ? "画面を開いている" : "つながっていない",
                activity: nil, mood: nil, sleepiness: nil, location: nil, direct: nil, personalPage: nil, close: close)
        }

        let direct = home.direct.first { $0.agentId == resident.id }
        let disconnected = resident.connected == false || (room != nil ? resident.status == nil : direct?.connected == false)
        let status = !disconnected && (room != nil || direct != nil) ? resident.status : nil
        let sleeping = status.map { $0.sleep.state != .awake } ?? false
        let portrait = face(resident, expression: sleeping ? "sleepy" : resident.expression)
        let label: String?
        if disconnected {
            label = "接続が切れている"
        } else if sleeping {
            let wake = status?.sleep.wakeAt.flatMap { wakeTime($0, calendar: calendar) }
            label = wake.map { "寝ている・\($0) に起きる" } ?? "寝ている"
        } else {
            label = status.map { _ in "起きている" }
        }
        let mood = status?.mood.flatMap { $0.isEmpty ? nil : "「\($0)」" }
        let sleepiness = status?.sleepiness.map { value in
            let percent = min(100, max(0, value))
            let number = Int(percent.rounded())
            return ResidentProfileProps.Sleepiness(fraction: percent / 100, text: String(number),
                accessibilityLabel: "眠気 \(number)（上限は 100）")
        }
        return ResidentProfileProps(name: resident.name, initial: initial,
            avatar: portrait.map { media(.avatar($0), state: state) }, state: label,
            activity: sleeping ? nil : activity(status?.activity), mood: mood, sleepiness: sleepiness,
            location: room.map { "\($0.name)にいる" } ?? "出かけている",
            direct: directLink(resident, in: home), personalPage: WebLink.url(resident.personalUrl).map(personalPage), close: close)
    }
}
