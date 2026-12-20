import Foundation

struct ResidenceChange: Equatable, Sendable {
    enum Phase: Equatable, Sendable {
        case confirming(ResidenceAction, Int)
        case sending(ResidenceAction, Int)
        case waiting(paused: Bool, until: Date)
        case unconfirmed(paused: Bool)
        case failed(String?)
    }

    var phase: Phase?
    var returnAfter: Date?

    var nextDeadline: Date? {
        guard case .waiting(_, let until) = phase else { return returnAfter }
        return min(until, returnAfter ?? until)
    }

    func allows(_ action: ResidenceAction, peer: HouseSnapshot.Direct, online: Bool) -> Bool {
        guard online, peer.residenceChoices.contains(action), action != .join || returnAfter == nil,
            peer.resident == true || (peer.connected && peer.send == .ready) else { return false }
        switch phase {
        case .sending, .waiting: return false
        case .confirming(let choice, _): return action == choice
        default: return true
        }
    }
}

private extension HouseSnapshot.Direct {
    var residenceChoices: [ResidenceAction] {
        // compat(until: v0.50.0): Only houses with resident and paused support these controls.
        guard let resident, let paused else { return [] }
        if resident { return [.leave] }
        return paused ? [.resume] : [.stop, .join]
    }
}

extension AppReduction {
    mutating func reduceResidence() {
        guard case .connected = state.session else { state.residences = [:]; return }
        switch event {
        case .residenceRequested(let id, let action):
            guard state.navigation.selected == .dm(id), let peer = state.snapshot?.direct.first(where: { $0.agentId == id }) else { break }
            var change = state.residences[id] ?? ResidenceChange()
            if case .confirming = change.phase { break }
            guard change.allows(action, peer: peer, online: state.connection != nil) else { break }
            state.residenceAttempt += 1
            change.phase = .confirming(action, state.residenceAttempt)
            state.residences[id] = change
        case .residenceCancelled(let attempt):
            if case .dm(let id) = state.navigation.selected, case .confirming(_, attempt) = state.residences[id]?.phase {
                state.residences[id]?.phase = nil
            }
        case .residenceConfirmed(let attempt):
            guard case .dm(let id) = state.navigation.selected, let change = state.residences[id],
                case .confirming(let action, attempt) = change.phase,
                let peer = state.snapshot?.direct.first(where: { $0.agentId == id }),
                change.allows(action, peer: peer, online: state.connection != nil) else { break }
            state.residences[id]?.phase = .sending(action, attempt)
            request(.residence(id, action, attempt: attempt))
        case .requestFinished(_, .residence(let id, let action, let attempt), let result):
            guard var change = state.residences[id], change.phase == .sending(action, attempt) else { break }
            switch result {
            case .pauseAccepted(let deadline):
                change.phase = .waiting(paused: action == .stop, until: deadline)
                if action == .stop {
                    let safe = deadline.addingTimeInterval(5)
                    change.returnAfter = max(change.returnAfter ?? safe, safe)
                }
            case .done: change.phase = nil
            case .failed(_, let reason): change.phase = .failed(reason)
            default: change.phase = .failed(nil)
            }
            state.residences[id] = change
        default: break
        }

        for (id, var change) in state.residences {
            guard let peer = state.snapshot?.direct.first(where: { $0.agentId == id }) else {
                state.residences[id] = nil
                continue
            }
            if let until = change.returnAfter, let wallNow, wallNow >= until { change.returnAfter = nil }
            switch change.phase {
            case .confirming(let action, _):
                if state.navigation.selected != .dm(id) || state.navigation.profile != nil ||
                    !change.allows(action, peer: peer, online: state.connection != nil) { change.phase = nil }
            case .waiting(let paused, let until):
                if peer.paused == paused { change.phase = nil }
                else if let wallNow, wallNow >= until { change.phase = .unconfirmed(paused: paused) }
            case .unconfirmed(let paused):
                if peer.paused == paused || peer.resident == true { change.phase = nil }
            case .failed:
                if state.navigation.selected != .dm(id) { change.phase = nil }
            default: break
            }
            state.residences[id] = change == ResidenceChange() ? nil : change
        }
        if let next = state.residences.values.compactMap(\.nextDeadline).min(),
            event == .residenceTick || next != previous.residences.values.compactMap(\.nextDeadline).min() {
            effects.append(.waitForResidence(until: next))
        }
    }
}

public struct ResidenceProps: Equatable, Sendable {
    public let personalPage: ActionProps?
    public let actions: [ActionProps]
    public let message: String?
    public let confirmation: AlertProps?
}

extension AppProps {
    static func residenceControl(_ state: AppState, peer: HouseSnapshot.Direct, agent: HouseSnapshot.Resident) -> ResidenceProps? {
        let choices = peer.residenceChoices
        guard !choices.isEmpty else { return nil }
        let change = state.residences[peer.agentId] ?? ResidenceChange()
        let online = state.connection != nil
        let actions = choices.map { action in
            ActionProps(label: action.label, event: .residenceRequested(peer.agentId, action),
                enabled: change.allows(action, peer: peer, online: online))
        }
        var confirmation: AlertProps?
        let message: String?
        switch change.phase {
        case .confirming(let action, let attempt):
            confirmation = AlertProps(title: action.title(agent.name), message: action.explanation,
                confirm: ActionProps(label: action.label, event: .residenceConfirmed(attempt)),
                destructive: action == .leave || action == .stop,
                dismiss: ActionProps(label: "やめる", event: .residenceCancelled(attempt)))
            message = nil
        case .sending: message = "依頼を送っています…"
        case .waiting(let paused, _): message = paused ? "停止を依頼中" : "再開を依頼中"
        case .unconfirmed(let paused): message = paused ? "停止したか確認できませんでした。" : "再開したか確認できませんでした。"
        case .failed(let reason):
            message = switch reason {
            case "agent-resident": "家に住んでいる間は停止できません。"
            case "agent-paused": "停止中か、停止依頼の期限が過ぎるまでは家に戻せません。"
            case "agent-falling-asleep": "記憶を整理している間は停止できません。"
            case "pause-status-unavailable": "状態を確認できません。接続を待ってください。"
            default: "変更を確認できませんでした。"
            }
        case nil:
            if !online || (peer.resident == false && (!peer.connected || peer.send != .ready)) {
                message = "状態を確認できません。"
            } else if change.returnAfter != nil, choices.contains(.join) {
                message = "停止依頼の期限が過ぎるまでは家に戻せません。"
            } else { message = nil }
        }
        return ResidenceProps(personalPage: WebLink.url(agent.personalUrl).map(personalPage),
            actions: actions, message: message, confirmation: confirmation)
    }
}

private extension ResidenceAction {
    var label: String {
        switch self {
        case .leave: "家から離す"
        case .join: "家に戻す"
        case .stop: "停止"
        case .resume: "再開する"
        }
    }

    func title(_ name: String) -> String {
        switch self {
        case .leave: "\(name)を家から離しますか？"
        case .join: "\(name)を家に戻しますか？"
        case .stop: "\(name)を停止しますか？"
        case .resume: "\(name)を再開しますか？"
        }
    }

    var explanation: String {
        switch self {
        case .leave: "部屋や同行から外れ、間取りに出なくなります。DM は続けられます。服やたんすは残ります。"
        case .join: "「出かけている」に戻り、ほかの住人にも見えるようになります。自動で部屋には入らず、DM も公開されません。"
        case .stop: "走っている作業（サブエージェントを含む）は中断します。未処理の出来事も停止中の新着も失われ、再開しても戻りません。DM は送れなくなりますが、履歴は残ります。"
        case .resume: "家を離れたまま、DM と新しい通知を受け取れるようになります。中断した作業は自動で続きません。"
        }
    }
}
