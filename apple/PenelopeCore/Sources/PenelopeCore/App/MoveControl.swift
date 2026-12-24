import Foundation

enum MovePhase: Equatable, Sendable {
    case idle, choosing
    case confirming(id: String, name: String)
    case sending(room: String)
    case alreadyThere(String), unavailable(String), full(String), denied(String), refused, unconfirmed
}

extension AppReduction {
    mutating func reduceMove() {
        if state.navigation.profile != previous.navigation.profile { state.move = .idle }
        guard let home = state.snapshot, let ref = state.navigation.profile, ref.kind == .agent,
            home.direct.contains(where: { $0.agentId == ref.id && $0.resident }),
            let (_, current) = home.profileResident(ref) else { state.move = .idle; return }

        if case .confirming(let id, let name) = state.move {
            if current?.id == id { state.move = .alreadyThere(name) }
            else if !home.rooms.contains(where: { $0.id == id }) { state.move = .unavailable(name) }
            else if state.connection == nil { state.move = .idle }
        } else if state.move == .choosing && state.connection == nil { state.move = .idle }

        switch event {
        case .moveOpened(ref.id):
            guard state.connection != nil, home.rooms.contains(where: { $0.id != current?.id }) else { return }
            switch state.move {
            case .choosing, .confirming, .sending: return
            default: break
            }
            state.moveAttempt += 1
            state.move = .choosing
        case .moveSelected(state.moveAttempt, let id):
            guard state.move == .choosing, id != current?.id, let room = home.rooms.first(where: { $0.id == id }),
                room.hasSpace else { return }
            state.move = .confirming(id: id, name: room.name)
        case .moveCancelled(state.moveAttempt):
            switch state.move {
            case .choosing, .confirming: state.move = .idle
            default: break
            }
        case .moveConfirmed(state.moveAttempt):
            guard case .confirming(let id, let name) = state.move else { return }
            state.move = .sending(room: name)
            request(.move(ref.id, room: id, attempt: state.moveAttempt))
        case .requestFinished(_, .move(ref.id, _, state.moveAttempt), let result):
            guard case .sending(let room) = state.move else { return }
            switch result {
            case .done: state.move = .idle
            case .failed(let status?, let reason) where (400..<500).contains(status):
                state.move = switch reason {
                case HouseErrors.roomFull: .full(room)
                case HouseErrors.roomAccessDenied: .denied(room)
                default: .refused
                }
            default: state.move = .unconfirmed
            }
        default: break
        }
    }
}

public struct MoveControlProps: Equatable, Sendable {
    public let action: ActionProps
    public let busy: Bool
    public let rooms: [ActionProps]?
    public let dismiss: ActionProps
    public let confirmation: AlertProps?
    public let message: String?
}

extension AppProps {
    static func moveControl(_ state: AppState, resident: HouseSnapshot.Resident, home: HouseSnapshot,
        room: HouseSnapshot.Room?) -> MoveControlProps {
        let attempt = state.moveAttempt
        let name = resident.nameBeforeParticle
        let destinations = home.rooms.filter { $0.id != room?.id }
        let dismiss = ActionProps(label: "やめる", event: .moveCancelled(attempt))
        var choices: [ActionProps]?
        var confirmation: AlertProps?
        var message: String?
        var busy = false
        switch state.move {
        case .idle: break
        case .choosing:
            choices = destinations.map {
                ActionProps(label: $0.hasSpace ? $0.name : "\($0.name)（満員）",
                    event: .moveSelected(attempt, room: $0.id), enabled: $0.hasSpace)
            }
        case .confirming(_, let room):
            confirmation = AlertProps(title: "\(name)を「\(room)」へ移しますか？", message: "移動したことを\(name)に知らせます。",
                confirm: ActionProps(label: "移す", event: .moveConfirmed(attempt)), dismiss: dismiss)
        case .sending: busy = true
        case .alreadyThere(let room): message = "\(name)はもう「\(room)」にいます。"
        case .unavailable(let room): message = "「\(room)」へは移せなくなりました。"
        case .full(let room): message = "\(room)は満員で入れませんでした。"
        case .denied(let room): message = "\(name)は「\(room)」に入る許可がありません。"
        case .refused: message = "\(name)を移せませんでした。"
        case .unconfirmed: message = "移動を確認できませんでした。\(name)の居場所を確かめてください。"
        }
        let action = ActionProps(label: "部屋へ移す", event: .moveOpened(resident.id),
            enabled: state.connection != nil && !destinations.isEmpty && !busy)
        return MoveControlProps(action: action, busy: busy, rooms: choices, dismiss: dismiss,
            confirmation: confirmation, message: message)
    }
}
