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
        guard let home = snapshot, let ref = navigation.profile, ref.kind == .agent,
            let direct = home.direct.first(where: { $0.agentId == ref.id }),
            direct.connected, !direct.paused, let (resident, room) = home.profileResident(ref),
            let sleep = resident.profilePresence(in: room, direct: direct).sleep, sleep.state == .asleep,
            let wakeAt = sleep.wakeAt else { return nil }
        return WakeTarget(resident: ref, wakeAt: wakeAt)
    }
}

extension AppReduction {
    mutating func reduceWake() {
        if let wake = state.wake, wake.target != state.wakeTarget || (wake.phase == .confirming && state.connection == nil) {
            state.wake = nil
        }
        switch event {
        case .wakeRequested(let resident, let wakeAt):
            guard state.connection != nil, let target = state.wakeTarget, target.resident == resident, target.wakeAt == wakeAt,
                state.wake?.phase != .confirming, state.wake?.phase != .sending, state.wake?.phase != .waiting else { break }
            state.wakeAttempt += 1
            state.wake = WakeInteraction(target: target, attempt: state.wakeAttempt, phase: .confirming)
        case .wakeCancelled(let attempt):
            if state.wake?.phase == .confirming && state.wake?.attempt == attempt { state.wake = nil }
        case .wakeConfirmed(let attempt):
            guard let wake = state.wake, wake.phase == .confirming, wake.attempt == attempt,
                case .connected = state.session else { break }
            state.wake?.phase = .sending
            request(.wake(wake.target.resident.id, wakeAt: wake.target.wakeAt, attempt: attempt))
        case .requestFinished(_, .wake(_, _, let attempt), let result):
            guard state.wake?.phase == .sending, state.wake?.attempt == attempt else { break }
            switch result {
            case .wakeAccepted(let deadline):
                state.wake?.phase = .waiting
                effects.append(.waitForWake(attempt, until: deadline))
            case .failed(_, HouseErrors.deploymentUnsupported): state.wake?.phase = .unsupported
            default: state.wake?.phase = .refused
            }
        case .wakeExpired(let attempt):
            if state.wake?.phase == .waiting && state.wake?.attempt == attempt { state.wake?.phase = .expired }
        default: break
        }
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
