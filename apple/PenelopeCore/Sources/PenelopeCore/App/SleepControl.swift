import Foundation

enum SleepPhase: Equatable, Sendable {
    case idle
    case confirming(Date), sending(Date), waiting(Date, until: Date)
    case adjusted(String)
    case invalid, pending, refused, unconfirmed

    static let limit = TimeInterval(ContractLimits.houseSleepMaxMs) / 1000

    static func allows(_ date: Date, now: Date) -> Bool {
        date > now && date.timeIntervalSince(now) <= limit
    }
}

private extension HouseSnapshot.Direct {
    var canSleep: Bool { connected && !paused && sleep?.state == .awake }
}

extension AppReduction {
    func suggestedWake(after now: Date) -> Date {
        Date(timeIntervalSince1970: (floor(now.timeIntervalSince1970 / 60) + 8 * 60) * 60)
    }

    mutating func reduceSleep() {
        if state.navigation.profile != previous.navigation.profile { state.sleep = .idle }
        guard let ref = state.navigation.profile, ref.kind == .agent,
            let peer = state.snapshot?.direct.first(where: { $0.agentId == ref.id }) else { state.sleep = .idle; return }

        let available = peer.canSleep && state.connection != nil
        if case .confirming = state.sleep, !available { state.sleep = .idle }
        if let sleep = peer.sleep, sleep.state != .awake, let actual = sleep.wakeAt {
            switch state.sleep {
            case .sending(let requested), .waiting(let requested, _):
                if let date = AppProps.timestamp(actual), floor(date.timeIntervalSince1970 / 60) < floor(requested.timeIntervalSince1970 / 60) {
                    state.sleep = .adjusted(actual)
                } else { state.sleep = .idle }
            case .adjusted(actual): break
            default: state.sleep = .idle
            }
        } else if case .adjusted = state.sleep { state.sleep = .idle }

        switch event {
        case .sleepRequested(ref.id):
            guard available, let wallNow else { return }
            switch state.sleep {
            case .confirming, .sending, .waiting: return
            default: break
            }
            state.sleepAttempt += 1
            state.sleep = .confirming(suggestedWake(after: wallNow))
        case .sleepTimeChanged(state.sleepAttempt, let date):
            if case .confirming = state.sleep { state.sleep = .confirming(date) }
        case .sleepCancelled(state.sleepAttempt):
            if case .confirming = state.sleep { state.sleep = .idle }
        case .sleepConfirmed(state.sleepAttempt):
            guard case .confirming(let date) = state.sleep, let wallNow, SleepPhase.allows(date, now: wallNow) else { return }
            state.sleep = .sending(date)
            request(.sleep(ref.id, wakeAt: date.ISO8601Format(), attempt: state.sleepAttempt))
        case .requestFinished(_, .sleep(ref.id, _, state.sleepAttempt), let result):
            guard case .sending(let date) = state.sleep else { return }
            switch result {
            case .sleepAccepted(let deadline): state.sleep = .waiting(date, until: deadline)
            case .failed(let status?, let reason) where (400..<500).contains(status):
                state.sleep = switch reason {
                case HouseErrors.invalidSleep: .invalid
                case HouseErrors.sleepPending: .pending
                default: .refused
                }
            default: state.sleep = .unconfirmed
            }
        default: break
        }
        if case .waiting(_, let deadline) = state.sleep, let wallNow, wallNow >= deadline { state.sleep = .unconfirmed }
    }
}

public struct SleepControlProps: Equatable, Sendable {
    public struct Confirmation: Equatable, Sendable {
        public let title: String
        public let wakeAt: Date
        public let hint: String
        public let confirm: ActionProps
        public let dismiss: ActionProps
        let attempt: Int

        public func changeTime(_ date: Date) -> AppEvent { .sleepTimeChanged(attempt, date) }
    }

    public let action: ActionProps
    public let busy: Bool
    public let confirmation: Confirmation?
    public let message: String?
}

extension AppProps {
    public static func nextSleepRefresh(_ state: AppState, after now: Date) -> Date? {
        switch state.sleep {
        case .confirming(let date):
            let earliest = date.addingTimeInterval(-SleepPhase.limit)
            if earliest > now { return earliest }
            return date > now ? date : nil
        case .waiting(_, let deadline): return deadline
        default: return nil
        }
    }

    static func sleepAdjustment(_ state: AppState, calendar: Calendar) -> String? {
        guard case .adjusted(let actual) = state.sleep, let time = wakeTime(actual, calendar: calendar) else { return nil }
        return "起きる予定は \(time) です。指定より早い時刻です。"
    }

    static func sleepControl(_ state: AppState, resident: HouseSnapshot.Resident, peer: HouseSnapshot.Direct,
        now: Date?) -> SleepControlProps {
        let range = "今より後、12 時間先までの時刻を選んでください。"
        var confirmation: SleepControlProps.Confirmation?
        var message: String?
        var busy = false
        switch state.sleep {
        case .confirming(let date):
            let attempt = state.sleepAttempt
            let valid = now.map { SleepPhase.allows(date, now: $0) } ?? false
            confirmation = .init(title: "\(resident.nameBeforeParticle)を寝かせますか？", wakeAt: date,
                hint: valid ? range : "この時刻は選べません。今より後、12 時間先までの時刻にしてください。",
                confirm: ActionProps(label: "寝かせる", event: .sleepConfirmed(attempt), enabled: valid),
                dismiss: ActionProps(label: "やめる", event: .sleepCancelled(attempt)), attempt: attempt)
        case .sending: busy = true; message = "就寝を依頼しています…"
        case .waiting: busy = true; message = "就寝を依頼中"
        case .invalid: message = range
        case .pending: message = "別の起床時刻で就寝を依頼中です。"
        case .refused: message = "寝かせられませんでした。相手の状態を確認してください。"
        case .unconfirmed: message = "就寝を確認できませんでした。相手の状態を確認してください。"
        default: break
        }
        let action = ActionProps(label: "寝かせる", event: .sleepRequested(peer.agentId),
            enabled: state.connection != nil && peer.canSleep && !busy && confirmation == nil)
        return SleepControlProps(action: action, busy: busy, confirmation: confirmation, message: message)
    }
}
