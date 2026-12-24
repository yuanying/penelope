import Foundation

public struct ResidentRef: Hashable, Sendable {
    let kind: HouseSnapshot.Resident.Kind
    let id: String

    var key: String { "\(kind.rawValue):\(id)" }
}

extension HouseSnapshot.Resident {
    public var ref: ResidentRef { ResidentRef(kind: kind, id: id) }

    func profilePresence(in room: HouseSnapshot.Room?, direct: HouseSnapshot.Direct?)
        -> (disconnected: Bool, status: HouseSnapshot.Status?, sleep: HouseSnapshot.Sleep?) {
        let disconnected = connected == false || direct?.connected == false || (room != nil && status == nil)
        guard !disconnected, room != nil || direct != nil else { return (disconnected, nil, nil) }
        guard let direct else { return (false, status, status?.sleep) }
        // compat(until: v0.54.0): Older houses omit sleep on connected direct rows.
        if direct.sleep == nil { return (false, status, status?.sleep) }
        return (false, status, direct.sleep)
    }

    var nameBeforeParticle: String {
        guard let ascii = name.last?.asciiValue, (32...126).contains(ascii) else { return name }
        return name + " "
    }
}

extension HouseSnapshot {
    func profileResident(_ ref: ResidentRef) -> (resident: Resident, room: Room?)? {
        if ref == you.ref { return (you, mine) }
        for room in rooms {
            if let resident = room.occupants.first(where: { $0.ref == ref }) { return (resident, room) }
        }
        if let resident = away.first(where: { $0.ref == ref }) { return (resident, nil) }
        guard ref.kind == .agent, let peer = direct.first(where: { !$0.resident && $0.agentId == ref.id }),
            let agent = dmAgent(peer) else { return nil }
        return (agent, nil)
    }
}

public struct ResidentProfileProps: Equatable, Sendable {
    public struct Sleepiness: Equatable, Sendable {
        public let fraction: Double
        public let text: String
        public let accessibilityLabel: String
    }

    public struct Outfit: Equatable, Sendable {
        public let name: String
        public let sample: MediaProps?
        public let changed: String?
    }

    public let name: String
    public let initial: String
    public let avatar: MediaProps?
    public let state: String?
    public let showsConnectionDot: Bool
    public let activity: String?
    public let mood: String?
    public let moodFace: MediaProps?
    public let outfit: Outfit?
    public let camera: ActionProps?
    public let sleepiness: Sleepiness?
    public let wake: WakeControlProps?
    public var sleep: SleepControlProps?
    public var sleepAdjustment: String?
    public var move: MoveControlProps?
    public let location: String?
    public let whereabouts: WhereaboutsProps?
    public let personStatus: PersonStatusProps?
    public var approval: ActionProps?
    public let direct: ConversationLabelProps?
    public let personalPage: ActionProps?
    public let companion: CompanionProps?
    public let close: ActionProps?
}

extension AppProps {
    static func profileAction(_ resident: HouseSnapshot.Resident, in home: HouseSnapshot) -> ActionProps? {
        guard home.profileResident(resident.ref) != nil else { return nil }
        let event: AppEvent = resident.ref == home.you.ref ? .ownProfileOpened : .profileOpened(resident.ref)
        return ActionProps(label: "\(resident.name)のプロフィールを開く", event: event)
    }

    static func directLink(_ resident: HouseSnapshot.Resident, in home: HouseSnapshot) -> ConversationLabelProps? {
        guard resident.kind == .agent, home.contains(.dm(resident.id)) else { return nil }
        return ConversationLabelProps(action: ActionProps(label: "DM", event: .conversationOpened(.dm(resident.id))),
            unread: badge(home.unread.dms[resident.id]))
    }

    static func personProfile(_ resident: HouseSnapshot.Resident, in home: HouseSnapshot, state: AppState,
        calendar: Calendar, now: Date?) -> ResidentProfileProps {
        let isOwner = resident.ref == home.you.ref
        let status = isOwner ? "この画面を開いている" : resident.connected == true ? "画面を開いている" : "つながっていない"
        return ResidentProfileProps(name: resident.name, initial: String(resident.name.prefix(1)),
            avatar: face(resident).map { media(.avatar($0), state: state) },
            state: status, showsConnectionDot: isOwner && state.connection != nil,
            activity: nil, mood: nil, moodFace: nil, outfit: nil, camera: nil, sleepiness: nil, wake: nil, location: nil,
            whereabouts: isOwner ? whereabouts(home, state: state, calendar: calendar, now: now) : nil,
            personStatus: resident.personStatus.map { personStatus($0, editor: isOwner ? state : nil, calendar: calendar, now: now) },
            direct: nil, personalPage: nil, companion: nil,
            close: isOwner ? nil : ActionProps(label: "プロフィールを閉じる", event: .profileClosed(resident.ref)))
    }

    static func profile(_ state: AppState, calendar: Calendar, now: Date?) -> ResidentProfileProps? {
        guard let home = state.snapshot, let ref = state.navigation.profile,
            let (resident, room) = home.profileResident(ref) else { return nil }
        if resident.kind == .person {
            return personProfile(resident, in: home, state: state, calendar: calendar, now: now)
        }
        let initial = String(resident.name.prefix(1))
        let close = ActionProps(label: "プロフィールを閉じる", event: .profileClosed(ref))
        let direct = home.direct.first { $0.agentId == resident.id }
        let (disconnected, status, sleep) = resident.profilePresence(in: room, direct: direct)
        let sleeping = sleep.map { $0.state != .awake } ?? false
        let portrait = face(resident, expression: sleeping ? "sleepy" : resident.expression)
        let label: String?
        if direct?.paused == true {
            label = "停止中"
        } else if disconnected {
            label = "接続が切れている"
        } else if sleeping {
            let phase = sleep?.state == .fallingAsleep ? "寝つく間" : "寝ている"
            let wake = sleep?.wakeAt.flatMap { wakeTime($0, calendar: calendar) }
            label = wake.map { "\(phase)・\($0) に起きる" } ?? phase
        } else {
            label = sleep.map { _ in "起きている" }
        }
        let mood = status?.mood.flatMap { $0.isEmpty ? nil : "「\($0)」" }
        let sleepiness = status?.sleepiness.map { value in
            let percent = min(100, max(0, value))
            let number = Int(percent.rounded())
            return ResidentProfileProps.Sleepiness(fraction: percent / 100, text: String(number),
                accessibilityLabel: "眠気 \(number)（上限は 100）")
        }
        let moodFace = mood.flatMap { _ in
            (status?.moodFace ?? (resident.outfit == nil ? nil : "neutral"))
                .flatMap { face(resident, expression: $0) }.map { media(.avatar($0), state: state) }
        }
        let camera = home.cameraConversation(for: ref).map {
            ActionProps(label: "一緒に撮る", event: .camera(.open($0, resident: ref.id)))
        }
        let outfit = resident.outfit.map { outfit in
            ResidentProfileProps.Outfit(name: outfit.name,
                sample: outfit.sample.map { media(.sample(agent: resident.id, digest: $0), state: state) },
                changed: wakeTime(outfit.changedAt, calendar: calendar).map { "\($0) に着替えました" })
        }
        return ResidentProfileProps(name: resident.name, initial: initial,
            avatar: portrait.map { media(.avatar($0), state: state) }, state: label, showsConnectionDot: false,
            activity: sleeping ? nil : activity(status?.activity), mood: mood, moodFace: moodFace, outfit: outfit, camera: camera, sleepiness: sleepiness,
            wake: wakeControl(state, resident: resident, direct: direct, sleep: sleep),
            sleep: sleeping ? nil : direct.map { sleepControl(state, resident: resident, peer: $0, now: now) },
            sleepAdjustment: sleepAdjustment(state, calendar: calendar),
            move: direct?.resident == true ? moveControl(state, resident: resident, home: home, room: room) : nil,
            location: direct?.resident == false ? "家を離れている" : room.map { "\($0.name)にいる" } ?? "出かけている",
            whereabouts: nil,
            personStatus: nil, approval: approvalLink(state, resident: resident), direct: directLink(resident, in: home), personalPage: WebLink.url(resident.personalUrl).map(personalPage),
            companion: companion(resident, in: home, state: state, calendar: calendar, now: now), close: close)
    }
}
