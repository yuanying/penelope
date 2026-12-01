import Foundation

struct WakeTarget: Equatable, Sendable {
    let resident: ResidentRef
    let wakeAt: String
}

struct WakeInteraction: Equatable, Sendable {
    enum Phase: Equatable, Sendable {
        case confirming, sending, waiting, expired, refused, unsupported
    }

    let target: WakeTarget
    let attempt: Int
    var phase: Phase
}

extension AppState {
    var wakeTarget: WakeTarget? {
        guard let home = snapshot, let ref = talk.profile, ref.kind == .agent,
            let direct = home.direct.first(where: { $0.agentId == ref.id }),
            let (resident, room) = home.profileResident(ref),
            let sleep = resident.profilePresence(in: room, direct: direct).status?.sleep, sleep.state == .asleep,
            let wakeAt = sleep.wakeAt else { return nil }
        return WakeTarget(resident: ref, wakeAt: wakeAt)
    }

    mutating func reduceWake(_ event: AppEvent) -> [AppEffect] {
        if let wake, wake.target != wakeTarget || (wake.phase == .confirming && connection == nil) {
            self.wake = nil
        }
        switch event {
        case .wakeRequested(let resident, let wakeAt):
            guard connection != nil, let target = wakeTarget, target.resident == resident, target.wakeAt == wakeAt,
                wake?.phase != .confirming, wake?.phase != .sending, wake?.phase != .waiting else { break }
            wakeAttempt += 1
            wake = WakeInteraction(target: target, attempt: wakeAttempt, phase: .confirming)
        case .wakeCancelled(let attempt):
            if wake?.phase == .confirming && wake?.attempt == attempt { wake = nil }
        case .wakeConfirmed(let attempt):
            guard let wake, wake.phase == .confirming, wake.attempt == attempt,
                case .connected(let origin) = session else { break }
            self.wake?.phase = .sending
            return [.houseRequest(origin, generation: generation,
                .wake(wake.target.resident.id, wakeAt: wake.target.wakeAt, attempt: attempt))]
        case .requestFinished(_, .wake(_, _, let attempt), let result):
            guard wake?.phase == .sending, wake?.attempt == attempt else { break }
            switch result {
            case .wakeAccepted(let deadline):
                wake?.phase = .waiting
                return [.waitForWake(attempt, until: deadline)]
            case .failed(_, "deployment-unsupported"): wake?.phase = .unsupported
            default: wake?.phase = .refused
            }
        case .wakeExpired(let attempt):
            if wake?.phase == .waiting && wake?.attempt == attempt { wake?.phase = .expired }
        default: break
        }
        return []
    }
}

public struct WakeControlProps: Equatable, Sendable {
    public let action: ActionProps
    public let message: String?
    public let busy: Bool
    public let confirmation: AlertProps?
}

extension AppProps {
    static func wakeControl(_ state: AppState, resident: HouseSnapshot.Resident,
        direct: HouseSnapshot.Direct?, sleep: HouseSnapshot.Sleep?) -> WakeControlProps? {
        guard direct != nil, let sleep, sleep.state != .awake else { return nil }
        let phase = state.wake?.phase
        let busy = phase == .sending || phase == .waiting
        let message: String? = if sleep.state == .fallingAsleep {
            "記憶を整理しています"
        } else {
            switch phase {
            case .sending: "起床の要求を送っています…"
            case .waiting: "起床を待っています…"
            case .expired: "起床を確認できませんでした。"
            case .unsupported: "このエージェントの配置は、家から起こす操作に対応していません。"
            case .refused: "起こせませんでした。相手の状態を確認してください。"
            default: nil
            }
        }
        let confirmation = state.wake.flatMap { wake -> AlertProps? in
            guard wake.phase == .confirming else { return nil }
            return AlertProps(title: "\(resident.name)を起こしますか？", message: "予定の時刻より早く起こします。",
                confirm: ActionProps(label: "起こす", event: .wakeConfirmed(wake.attempt)),
                dismiss: ActionProps(label: "やめる", event: .wakeCancelled(wake.attempt)))
        }
        let target = state.wakeTarget
        let action = ActionProps(label: "起こす", event: .wakeRequested(resident.ref, wakeAt: target?.wakeAt),
            enabled: target != nil && state.connection != nil && !busy && confirmation == nil)
        return WakeControlProps(action: action, message: message, busy: busy, confirmation: confirmation)
    }
}
