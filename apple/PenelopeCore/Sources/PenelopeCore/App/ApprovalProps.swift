import Foundation

public struct ApprovalEntryProps: Equatable, Sendable {
    public let action: ActionProps
    public let selected: Bool
    public let count: String?
    public let urgent: Bool
    public let accessibilityLabel: String
}

public struct ApprovalBannerProps: Equatable, Sendable {
    public let message: String
    public let open: ActionProps
    public let dismiss: ActionProps
}

public struct ApprovalProps: Equatable, Sendable {
    public struct Option: Equatable, Sendable {
        public let action: ActionProps
        public let selected: Bool
        public var scope: String? = nil
    }

    public struct Row: Equatable, Sendable, Identifiable {
        public let id: String
        public let name: String
        public let initial: String
        public let avatar: MediaProps?
        public let source: String
        public let title: String
        public let summary: String
        public let status: String
        public let show: AppEvent
    }

    public struct Receipt: Equatable, Sendable {
        public let answer: String
        public let answeredAt: String?
        public let outcome: String
        public let reason: String?
        public let delivery: String
        public let scope: String?
    }

    public struct Detail: Equatable, Sendable {
        public struct Field: Equatable, Sendable {
            public let label: String
            public let value: String
        }
        public let row: Row
        public let requested: String
        public let expires: String
        public let asker: String
        public let question: String
        public let fields: [Field]
        public let effect: String
        public let receipt: Receipt?
        public var choices: [Option] = []
        public var unavailable: String?
        public var checkScope: Option?
        public var confirm: ActionProps?
    }

    public let close: ActionProps
    public var back: ActionProps?
    public var tabs: [Option] = []
    public var hint: String?
    public var rows: [Row] = []
    public var detail: Detail?
    public var message: String?
    public var reload: ActionProps?
}

private extension ApprovalChoice {
    var label: String {
        switch self {
        case .once: "この 1 回だけ許す"
        case .always: "いつも許す"
        case .deny: "断る"
        }
    }
    var past: String {
        switch self {
        case .once: "この 1 回だけ許しました"
        case .always: "いつも許しました"
        case .deny: "断りました"
        }
    }
}

private extension HouseApprovalRow.State {
    var outcome: String {
        switch status {
        case .pending: "承認待ち"
        case .running: "実行待ち"
        case .succeeded: "実行成功"
        case .failed: "実行失敗"
        case .unknown: "結果不明"
        case .denied, .expired: "実行なし"
        }
    }
}

private extension AppState {
    func requester(_ id: String) -> HouseSnapshot.Resident? {
        guard let home = snapshot else { return nil }
        if let peer = home.direct.first(where: { $0.agentId == id }) { return home.dmAgent(peer) }
        return home.profileResident(.init(kind: .agent, id: id))?.resident
    }
}

extension AppProps {
    public static func nextApprovalRefresh(_ state: AppState, after now: Date, monotonicNow: TimeInterval) -> Date? {
        guard state.connection != nil else { return nil }
        let soon = state.approvals.list?.pending.first?.expiresAt.addingTimeInterval(-86_400)
        let deadline = state.approvals.answerable?.row.expiresAt
        let ready = state.approvals.detail?.selection.map { now.addingTimeInterval($0.readyAt - monotonicNow) }
        return [soon, deadline, ready].compactMap { $0 }.filter { $0 > now }.min()
    }

    static func approvalOverlay(_ state: AppState, calendar: Calendar, now: Date?, monotonicNow: TimeInterval) -> RootProps.ApprovalOverlay {
        if let desk = approvals(state, calendar: calendar, now: now, monotonicNow: monotonicNow) { return .open(desk) }
        let canRetry = state.approvals.failed && state.connection != nil && !state.navigation.showingSettings
        let retry = canRetry ? ActionProps(label: "承認の一覧を再取得", event: .approval(.reload)) : nil
        return .closed(approvalBanner(state), retry)
    }

    static func approvalEntry(_ state: AppState, calendar: Calendar, now: Date?) -> ApprovalEntryProps? {
        guard let list = state.approvals.list, list.enabled else { return nil }
        let first = list.pending.first?.expiresAt
        let soon = first.map { $0.timeIntervalSince(now ?? .distantPast) <= 86_400 } ?? false
        let label = first.map { "承認待ち \(list.pending.count) 件、最短の回答期限 \(approvalTime($0, calendar))" } ?? "承認の窓口"
        let selected = state.navigation.showingApprovals
        return .init(action: .init(label: "承認", event: .approval(selected ? .close : .open)), selected: selected,
            count: badge(list.pending.count)?.text, urgent: soon, accessibilityLabel: label)
    }

    private static func approvalBanner(_ state: AppState) -> ApprovalBannerProps? {
        guard !state.navigation.showingApprovals, !state.navigation.showingSettings,
            let id = state.approvals.arrival, let row = state.approvals.list?.pending.first(where: { $0.id == id }) else { return nil }
        let name = state.requester(row.agentId)?.name ?? row.agentId
        return .init(message: "\(name)から承認の依頼です", open: .init(label: "窓口を開く", event: .approval(.open)),
            dismiss: .init(label: "あとで", event: .approval(.dismiss)))
    }

    static func approvalLink(_ state: AppState, resident: HouseSnapshot.Resident) -> ActionProps? {
        guard resident.kind == .agent, let list = state.approvals.list else { return nil }
        let count = list.pending.filter { $0.agentId == resident.id }.count
        return count == 0 ? nil : .init(label: "承認待ち \(count) 件・窓口で見る", event: .approval(.open))
    }

    private static func approvals(_ state: AppState, calendar: Calendar, now: Date?, monotonicNow: TimeInterval) -> ApprovalProps? {
        let desk = state.approvals
        guard state.navigation.showingApprovals, let list = desk.list else { return nil }
        let retry = ActionProps(label: "状態を再取得", event: .approval(.reload), enabled: state.connection != nil)
        var props = ApprovalProps(close: .init(label: "閉じる", event: .approval(.close)))
        if desk.failed {
            props.reload = .init(label: "一覧を更新できません。再取得", event: .approval(.reload), enabled: state.connection != nil)
        }
        guard let detail = desk.detail else {
            props.tabs = ApprovalEvent.Tab.allCases.map { tab in
                let label = switch tab {
                case .pending: "承認待ち \(list.pending.count)"
                case .history: "履歴"
                case .always: "いつも許した記録"
                }
                return .init(action: .init(label: label, event: .approval(.tab(tab))), selected: tab == desk.tab)
            }
            props.hint = switch desk.tab {
            case .pending: "回答期限が近い順です。期限を過ぎると自動で断ります。"
            case .history: "回答や期限切れの新しい順です。"
            case .always: "回答時の記録です。現在も有効かは家では分かりません。"
            }
            props.rows = desk.rows.map { approvalRow($0, state, calendar) }
            if props.rows.isEmpty { props.message = desk.tab == .pending ? "承認待ちはありません。" : "記録はありません。" }
            return props
        }
        props.back = .init(label: "一覧に戻る（承認待ち \(list.pending.count) 件）", event: .approval(.back))
        let submission = desk.submissions[detail.id]
        if case .sending = submission { props.message = "回答を送っています…"; return props }
        guard state.connection != nil else { props.message = "再接続を待っています。"; return props }
        guard let item = detail.item else {
            if detail.content == .failed {
                var answer = ""
                if case .accepted(let receipt) = submission { answer = "\(receipt.choice.past)　\(approvalTime(receipt.answeredAt, calendar))\n" }
                props.message = answer + "依頼の状態を確認できません。回答は送り直しません。"
                props.reload = retry
            } else { props.message = "確認しています…" }
            return props
        }
        let row = approvalRow(item.row, state, calendar)
        let request = item.request
        var fields = request.fields.map { ApprovalProps.Detail.Field(label: $0.label, value: $0.value) }
        if let tool = item.row.tool { fields.append(.init(label: "道具", value: tool)) }
        var body = ApprovalProps.Detail(row: row, requested: approvalTime(item.row.requestedAt, calendar),
            expires: approvalTime(item.row.expiresAt, calendar), asker: "\(item.row.source.asker)からの問い",
            question: request.question, fields: fields, effect: request.effect, receipt: receipt(item, row, state, calendar))
        if body.receipt == nil {
            if detail.expired || now.map({ $0 >= item.row.expiresAt }) == true {
                props.message = "回答期限に達しました。結果を待っています。"
                props.reload = retry
            } else if detail.loading != nil {
                props.message = "確認しています…"
            } else if desk.answerable != nil {
                if submission == .uncertain { props.message = "家では未回答です。もう一度選んでください。" }
                let selection = detail.selection
                body.choices = request.choices.map { choice in
                    .init(action: .init(label: choice.label, event: .approval(.choose(row.id, choice))),
                        selected: selection?.choice == choice, scope: choice == .always ? request.always.scope : nil)
                }
                body.unavailable = request.always.unavailable.map { "いつも許せない理由　\($0)" }
                if let selection {
                    var label = "\(row.name)の依頼を\(selection.choice.label)"
                    if selection.choice == .always, let scope = request.always.scope {
                        label += "\n" + scope
                        body.checkScope = .init(action: .init(label: "この範囲で次回から確認せずに実行することを確かめました",
                            event: .approval(.checkScope(row.id))), selected: selection.checked)
                    }
                    body.confirm = .init(label: label, event: .approval(.confirm(row.id, selection.choice)), enabled: selection.ready(monotonicNow))
                }
            } else {
                props.message = "回答の控えを待っています。"
                props.reload = retry
            }
        }
        props.detail = body
        return props
    }

    private static func approvalRow(_ row: HouseApprovalRow, _ state: AppState, _ calendar: Calendar) -> ApprovalProps.Row {
        let agent = state.requester(row.agentId)
        let name = agent?.name ?? row.agentId
        let status = switch row.state.status {
        case .pending: "回答期限　\(approvalTime(row.expiresAt, calendar))"
        case .expired: "回答期限切れ"
        default: (row.state.choice?.past ?? "") + "　" + row.state.outcome
        }
        return .init(id: row.id, name: name, initial: String(name.prefix(1)), avatar: face(agent).map { media(.avatar($0), state: state) },
            source: row.source.name, title: row.title, summary: row.summary, status: status, show: .approval(.show(row.id)))
    }

    private static func receipt(_ item: HouseApprovalDetail, _ row: ApprovalProps.Row, _ state: AppState,
        _ calendar: Calendar) -> ApprovalProps.Receipt? {
        let result = item.row.state
        guard result.status != .pending else { return nil }
        let sleeping = state.snapshot?.direct.first { $0.agentId == item.row.agentId }?.sleeping == true
            || state.requester(item.row.agentId)?.status.map { $0.sleep.state != .awake } == true
        let delivery = switch result.delivery?.status {
        case nil: "実行結果待ち"
        case .pending: sleeping ? "届け待ち（就寝中）" : "届け待ち"
        case .delivered: "配置が受領"
        case .expired: "配信期限切れ"
        }
        let at = result.delivery?.at.map { "　" + approvalTime($0, calendar) } ?? ""
        return .init(answer: result.status == .expired ? "回答期限切れで自動で断りました" : result.choice?.past ?? "回答済み",
            answeredAt: result.answeredAt.map { "回答日時　" + approvalTime($0, calendar) }, outcome: result.outcome,
            reason: result.reason, delivery: "\(row.name)への配送　\(delivery)\(at)", scope: result.choice == .always ? item.request.always.scope : nil)
    }

    private static func approvalTime(_ date: Date, _ calendar: Calendar) -> String {
        let parts = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: date)
        return String(format: "%d/%02d/%02d %02d:%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0, parts.hour ?? 0, parts.minute ?? 0)
    }
}
