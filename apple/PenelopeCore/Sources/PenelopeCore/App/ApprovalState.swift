import Foundation

public enum ApprovalEvent: Equatable, Sendable {
    public enum Tab: CaseIterable, Sendable { case pending, history, always }
    case open, dismiss, reload, back
    case tab(Tab), show(String), copyCommand(String, String)
    case choose(String, ApprovalChoice), checkScope(String), confirm(String, ApprovalChoice)
}

struct ApprovalState: Equatable, Sendable {
    struct Selection: Equatable, Sendable {
        let choice: ApprovalChoice
        let readyAt: TimeInterval
        var checked = false

        func ready(_ time: TimeInterval) -> Bool {
            time >= readyAt && (choice != .always || checked)
        }
    }

    struct Detail: Equatable, Sendable {
        let id: String
        enum Content: Equatable, Sendable {
            case waiting, failed
            indirect case loaded(HouseApprovalDetail)
            indirect case access(HouseAccessRow, [HouseAccessDetail.Field])
        }
        var content = Content.waiting
        var item: HouseApprovalDetail? {
            if case .loaded(let item) = content { return item }
            return nil
        }
        var loading: Int?
        var selection: Selection?
        var expired = false
        var copied: String?

        var accessDeadline: Date? {
            if case .access(let row, _) = content, row.status == .pending { return row.expiresAt }
            return nil
        }
    }

    enum Submission: Equatable, Sendable {
        case sending(generation: Int)
        case accepted(HouseApprovalAnswer)
        case closed, uncertain
    }

    var list: HouseApprovals?
    var loadedGeneration: Int?
    var listTicket = 0
    var detailTicket = 0
    var failed = false
    var arrival: String?
    var seen: [String: String] = [:]
    var tab = ApprovalEvent.Tab.pending
    var detail: Detail?
    var submissions: [String: Submission] = [:]

    var rows: [HouseApprovals.Row] {
        guard let list else { return [] }
        switch tab {
        case .pending: return list.pending
        case .history: return list.history
        case .always:
            return list.history.filter {
                if case .tool(let row) = $0 { return row.state.choice == .always }
                return false
            }
        }
    }

    var answerable: HouseApprovalDetail? {
        guard let detail, let item = detail.item, item.row.state.status == .pending,
            !detail.expired, detail.loading == nil else { return nil }
        switch submissions[detail.id] {
        case .sending, .closed, .accepted: return nil
        case .uncertain, nil: return item
        }
    }
}

extension AppReduction {
    mutating func reduceApprovalInbox() {
        guard case .connected = state.session else {
            state.approvals = ApprovalState()
            return
        }
        if snapshotReceived, let scope = previous.pushScope, state.pushScope != scope {
            state.approvals = ApprovalState()
        }
        if case .requestFinished(let generation, .answerApproval(let id, _), let reply) = event,
            state.approvals.submissions[id] == .sending(generation: generation) {
            switch reply {
            case .approvalAccepted(let answer): state.approvals.submissions[id] = .accepted(answer)
            case .failed(409, _): state.approvals.submissions[id] = .closed
            default: state.approvals.submissions[id] = .uncertain
            }
            if state.connection != nil { reloadApprovals() }
        }
        guard state.connection != nil else {
            state.approvals.detail?.selection = nil
            state.approvals.loadedGeneration = nil
            state.approvals.failed = false
            return
        }
        switch event {
        case .streamMessage(state.generation, .ready), .streamMessage(state.generation, .approvals), .approval(.reload):
            reloadApprovals()
        case .requestFinished(state.generation, .approvals(state.approvals.listTicket), let reply):
            guard case .approvals(let next) = reply else {
                state.approvals.failed = true
                return
            }
            state.approvals.loadedGeneration = state.generation
            let seen = state.approvals.seen
            if state.approvals.list != nil {
                if let fresh = next.pending.first(where: { seen[$0.id] == nil }) {
                    state.approvals.arrival = fresh.id
                } else if !next.pending.contains(where: { $0.id == state.approvals.arrival }) {
                    state.approvals.arrival = nil
                }
            }
            state.approvals.seen = seen.filter { $0.key.hasPrefix("access.") && next.unavailable.contains($0.value) }
            for row in next.pending { state.approvals.seen[row.id] = row.agentId }
            state.approvals.list = next
            if let id = state.approvals.detail?.id, !next.pending.contains(where: { $0.id == id }) {
                if id.hasPrefix("access.") {
                    guard case .access(let row) = next.history.first(where: { $0.id == id }) else {
                        state.approvals.detail = .init(id: id, content: .failed)
                        return
                    }
                    if state.approvals.detail?.content != .failed {
                        state.approvals.detail?.content = .access(row, [])
                        state.approvals.detail?.expired = false
                    }
                    return
                }
                state.approvals.detail?.selection = nil
                let submission = state.approvals.submissions[id]
                if submission == .uncertain || (submission == nil && state.approvals.detail?.item?.row.state.status == .pending) {
                    state.approvals.submissions[id] = .closed
                }
            }
        case .approval(.dismiss): state.approvals.arrival = nil
        default: break
        }
    }

    mutating func reduceApprovals() {
        guard state.navigation.showingApprovals else {
            state.approvals.detail = nil
            return
        }
        state.approvals.arrival = nil
        if let tab = navigationDecision.approvalTab {
            state.approvals.detail = nil
            state.approvals.tab = tab
        }
        switch event {
        case .approval(.back): state.approvals.detail = nil
        case .approval(.tab(let tab)) where state.approvals.detail == nil: state.approvals.tab = tab
        case .approval(.show(let id)) where state.approvals.detail == nil:
            guard state.approvals.rows.contains(where: { $0.id == id }) else { return }
            state.approvals.detail = .init(id: id)
            if state.connection != nil { loadApprovalDetail() }
        case .requestFinished(state.generation, .approval(let id, let ticket), let reply):
            guard var detail = state.approvals.detail, detail.id == id, detail.loading == ticket,
                state.connection != nil else { return }
            detail.loading = nil
            if case .access(let item) = reply {
                if case .access(let old, _) = detail.content, old.command != item.row.command { detail.copied = nil }
                if item.row.status == .pending, case .access(let old, _) = detail.content, old.status != .pending {
                    detail.content = .access(old, [])
                } else {
                    detail.content = .access(item.row, item.fields)
                    detail.expired = item.row.status == .pending && (wallNow.map { $0 >= item.row.expiresAt } ?? false)
                }
            } else if case .approval(let item) = reply {
                if detail.item != item { detail.selection = nil }
                detail.content = .loaded(item)
                detail.expired = item.row.state.status == .pending && (wallNow.map { $0 >= item.row.expiresAt } ?? false)
                if item.row.state.status != .pending { state.approvals.submissions[id] = nil }
            } else {
                detail.content = .failed
                detail.copied = nil
                detail.selection = nil
            }
            state.approvals.detail = detail
        default: break
        }
        guard state.connection != nil, let now = wallNow else { return }
        if let detail = state.approvals.detail, case .access(let row, _) = detail.content,
            let command = row.command, !detail.expired {
            if now >= row.expiresAt {
                state.approvals.detail?.expired = true
                reloadApprovals()
            } else if case .approval(.copyCommand(row.id, command)) = event, detail.loading == nil {
                let message = "コマンドをコピーしました。"
                state.approvals.detail?.copied = message
                effects.append(.copyText(command, announcement: message))
            }
            return
        }
        guard let item = state.approvals.answerable else { return }
        let id = item.row.id
        guard now < item.row.expiresAt else {
            state.approvals.detail?.expired = true
            state.approvals.detail?.selection = nil
            reloadApprovals()
            return
        }
        switch event {
        case .approval(.choose(id, let choice)) where item.request.choices.contains(choice):
            let readyAt = monotonicNow + 0.45
            state.approvals.detail?.selection = .init(choice: choice, readyAt: readyAt)
        case .approval(.checkScope(id)) where state.approvals.detail?.selection?.choice == .always:
            state.approvals.detail?.selection?.checked.toggle()
        case .approval(.confirm(id, let choice)):
            guard let selection = state.approvals.detail?.selection, selection.choice == choice,
                selection.ready(monotonicNow) else { return }
            state.approvals.detail?.selection = nil
            state.approvals.submissions[id] = .sending(generation: state.generation)
            request(.answerApproval(id, choice))
        default: break
        }
    }

    private mutating func reloadApprovals() {
        state.approvals.failed = false
        state.approvals.listTicket += 1
        request(.approvals(ticket: state.approvals.listTicket))
        loadApprovalDetail()
    }

    private mutating func loadApprovalDetail() {
        guard let id = state.approvals.detail?.id else { return }
        if case .sending = state.approvals.submissions[id] { return }
        if state.approvals.detail?.content == .failed { state.approvals.detail?.content = .waiting }
        state.approvals.detailTicket += 1
        state.approvals.detail?.loading = state.approvals.detailTicket
        request(.approval(id, ticket: state.approvals.detailTicket))
    }
}
