import Foundation

public struct OutingPlaceProps: Equatable, Sendable {
    public let name: String
    public let time: String?
}

public struct AwayPartyProps: Equatable, Sendable {
    public let owner: ResidentProps
    public let title: String
    public let companions: [ResidentProps]
}

public struct CompanionProps: Equatable, Sendable {
    public let title: String?
    public let place: OutingPlaceProps?
    public let action: ActionProps
    public let note: String?
}

extension AppProps {
    static func togetherWith(_ home: HouseSnapshot) -> String { "\(home.you.name) と一緒にいる" }

    static func outingPlace(_ home: HouseSnapshot, calendar: Calendar, now: Date?) -> OutingPlaceProps? {
        guard let outing = home.locationSharing?.outing else { return nil }
        guard let place = currentPlace(outing.location, now: now) else {
            return OutingPlaceProps(name: "居場所は分かりません", time: nil)
        }
        return OutingPlaceProps(name: place.place, time: wakeTime(place.measuredAt, calendar: calendar))
    }

    static func outingTitle(_ home: HouseSnapshot, now: Date?) -> String {
        guard home.outingOpen, let place = currentPlace(home.locationSharing?.outing?.location, now: now) else { return "外出先" }
        return "外出先・\(place.place)"
    }

    static func companion(_ agent: HouseSnapshot.Resident, in home: HouseSnapshot, state: AppState,
        calendar: Calendar, now: Date?, inDirect: Bool = false
    ) -> CompanionProps? {
        guard home.locationSharing != nil, let peer = home.direct.first(where: { $0.agentId == agent.id }) else { return nil }
        let together = peer.outing == true
        if inDirect, !together, !home.bothAway(with: agent.id) { return nil }

        let unsupported = "このエージェントの配置は外出先の会話に対応していません。"
        let blocked: String?
        if together { blocked = nil }
        else if let room = home.mine { blocked = "あなたは\(room.name)にいます。部屋を出ると一緒に出かけられます。" }
        else if let room = home.profileResident(agent.ref)?.room {
            blocked = "\(agent.name)は\(room.name)にいます。ふたりとも出かけているときに一緒に出かけられます。"
        } else if peer.send == .unsupported { blocked = unsupported }
        // compat(until: v0.50.0): Only houses without direct.resident send in-room.
        else if !home.bothAway(with: agent.id) || peer.send == .inRoom { blocked = "ふたりとも出かけているときに一緒に出かけられます。" }
        else { blocked = nil }

        let pending: Bool
        let failure: String?
        switch state.talk.companionChanges[agent.id] {
        case .pending: pending = true; failure = nil
        case .failed(.unsupported) where !together: pending = false; failure = unsupported
        case .failed(.notAway) where !together: pending = false; failure = "ふたりとも出かけているときに一緒に出かけられます。"
        case .failed(.other): pending = false; failure = "変更を確認できませんでした。もう一度お試しください。"
        default: pending = false; failure = nil
        }
        let label = pending ? "変更中…" : together ? "外す" : "一緒に出かける"
        let note = together ? nil : "自分が部屋に入ると、\(agent.name)も空きがあれば同じ部屋に入ります。"
        let place = outingPlace(home, calendar: calendar, now: now)
        return CompanionProps(title: together ? togetherWith(home) : nil,
            place: together && place?.time != nil ? place : nil,
            action: ActionProps(label: label, event: .companionChanged(agent.id, together: !together),
                enabled: state.connection != nil && !pending && blocked == nil),
            note: blocked ?? failure ?? note)
    }
}
