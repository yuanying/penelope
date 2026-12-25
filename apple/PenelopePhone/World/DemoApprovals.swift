#if DEBUG
    import Foundation
    import PenelopeCore

    @MainActor
    final class DemoApprovals {
        private let scene: DemoWorld.Scene
        private let now = Date.now
        private var started = false
        private var followedProfile = false
        private var answers: [String: ApprovalChoice] = ["previous": .always]

        init(scene: DemoWorld.Scene) { self.scene = scene }

        func followProfile(_ action: ActionProps?, send: EventSink) {
            guard scene == .approvalProfile, !followedProfile, let action else { return }
            followedProfile = true
            Task {
                guard (try? await Task.sleep(for: .seconds(8))) != nil else { return }
                send(action.event)
            }
        }

        func events(after event: AppEvent) -> [AppEvent] {
            guard !started else { return [] }
            switch event {
            case .requestFinished(_, .approvals, .approvals):
                started = true
                switch scene {
                case .approvalBanner, .approvalChat: return [.streamMessage(1, .approvals)]
                case .approvalList, .approvalStale: return [.approval(.open)]
                case .approvalAccess: return [.approval(.open), .approval(.show("access.sora.greenhouse-1"))]
                case .approvalReceipt: return [.approval(.open), .approval(.tab(.history)), .approval(.show("previous"))]
                case .approvalAlways:
                    started = false
                    return [.approval(.open), .approval(.show("invitation"))]
                case .approvalDetail: return [.approval(.open), .approval(.show("invitation"))]
                default: return []
                }
            case .requestFinished(_, .approval("invitation", _), .approval) where scene == .approvalAlways:
                started = true
                return [.approval(.choose("invitation", .always)), .approval(.checkScope("invitation"))]
            default: return []
            }
        }

        func request(_ operation: HouseRequest) -> HouseRequestResult {
            let body: String
            switch operation {
            case .approvals:
                let enabled = scene.rawValue.hasPrefix("approval-")
                let showsArrival = scene == .approvalBanner || scene == .approvalChat
                let ids = enabled && (!showsArrival || started) ? ["invitation", "removal", "previous"] : []
                let pending = ids.filter { answers[$0] == nil }.map(row).joined(separator: ",")
                let history = ids.filter { answers[$0] != nil }.map(row).joined(separator: ",")
                let access = accessList(visible: !ids.isEmpty)
                body = #"{"enabled":\#(enabled),"pending":[\#(pending)],"history":[\#(history)],"access":\#(access)}"#
            case .approval(let id, _):
                body = id.hasPrefix("access.") ? accessRow(id, detail: true) : row(id)
            case .answerApproval(let id, let choice):
                answers[id] = choice
                body = #"{"choice":"\#(choice.rawValue)","answered_at":"\#(now.ISO8601Format())"}"#
                return operation.decode(status: 202, body: Data(body.utf8))
            default: return .failed(status: 404, reason: nil)
            }
            return operation.decode(status: 200, body: Data(body.utf8))
        }

        private func accessList(visible: Bool) -> String {
            guard visible else { return #"{"pending":[],"history":[],"unavailable":[]}"# }
            if scene == .approvalStale { return #"{"pending":[],"history":[],"unavailable":["sora"]}"# }
            let pending = accessRow("access.sora.greenhouse-1")
            let history = ["granted", "denied", "withdrawn", "expired"].map { accessRow("access.sora." + $0) }.joined(separator: ",")
            return #"{"pending":[\#(pending)],"history":[\#(history)],"unavailable":[]}"#
        }

        private func accessRow(_ id: String, detail: Bool = false) -> String {
            let request = String(id.dropFirst("access.sora.".count))
            let pending = request == "greenhouse-1"
            let status = pending ? "pending" : request
            let offset: TimeInterval = switch status {
            case "granted": -600
            case "denied": -3600
            case "withdrawn": -5400
            default: -7200
            }
            let end = now.addingTimeInterval(offset)
            let deadline = pending ? now.addingTimeInterval(1800) : end
            let until = status == "granted" ? #","until":"\#(end.addingTimeInterval(3600).ISO8601Format())""# : ""
            let outcome = pending ? "" : #","outcome":{"at":"\#(end.ISO8601Format())"\#(until)}"#
            let fields = pending ? """
            {"label":"対象","value":"node-a","claimed":false},
            {"label":"長さ","value":"60 分","claimed":false},
            {"label":"鍵の指紋","value":"SHA256:abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ","claimed":false},
            {"label":"理由","value":"昨夜から温室の気温が記録されていません。センサーから最後に届いた時刻と、記録を止めたころのログを調べます。\\n\\n記録係が止まっていたら、先に空き容量と保存先の状態を確かめます。今回は読むだけにし、再起動や設定の変更が必要なら、調べた結果と一緒に相談します。","claimed":true},
            {"label":"計画","value":"https://example.com/plans/greenhouse","claimed":true}
            """ : ""
            let extra = detail ? #","fields":[\#(fields)]"# : ""
            return """
            {"id":"\(id)","agent_id":"sora","request_id":"\(request)","agent":"sora-lab","origin":"access","answer":"elsewhere",
             "title":"ssh: node-a（60 分）","requested_at":"\(deadline.addingTimeInterval(-3600).ISO8601Format())",
             "expires_at":"\(deadline.ISO8601Format())","status":"\(status)"\(outcome)\(extra)}
            """
        }

        private func row(_ id: String) -> String {
            let removal = id == "removal"
            let agent = removal ? "nagi" : "sora"
            let when = now.addingTimeInterval(259_200).formatted(date: .numeric, time: .omitted) + " 19:00〜20:00"
            let time = now.ISO8601Format()
            let deadline = now.addingTimeInterval(removal ? 172_800 : 3_600).ISO8601Format()
            let status: String
            if let choice = answers[id] {
                let outcome = choice == .deny ? "denied" : "succeeded"
                status = #"{"status":"\#(outcome)","choice":"\#(choice.rawValue)","answered_at":"\#(time)","finished_at":"\#(time)","delivery":{"status":"delivered","at":"\#(time)"}}"#
            } else { status = #"{"status":"pending"}"# }
            let details = removal ? """
            "title":"資料の整理","summary":"読書会の下書き.pdf","tool":"drive__trash","question":"ファイルをゴミ箱に移動しますか？",
            "fields":[{"label":"対象","value":"読書会の下書き.pdf"}],"effect":"共有中のファイルがゴミ箱に移ります。",
            "choices":["once","deny"],"always":{"unavailable":"ゴミ箱への移動は毎回確認します。"}
            """ : """
            "title":"\(id == "previous" ? "夕方の打ち合わせ" : "読書会")","summary":"\(when)","tool":"calendar__create_event",
            "question":"予定を作成し、参加者を招待しますか？","fields":[{"label":"予定日時","value":"\(when)"},{"label":"参加者","value":"lee@example.com"}],
            "effect":"許すと、予定を作成して招待を送ります。","choices":["once","always","deny"],
            "always":{"scope":"同じ中継で予定を作れるほかの住人にも、別の参加者への招待にも効きます。"}
            """
            return """
            {"id":"\(id)","agent_id":"\(agent)","source":{"kind":"house-tool","name":"Google \(removal ? "Drive" : "Calendar")","asker":"Google"},
             "requested_at":"\(now.addingTimeInterval(-3600).ISO8601Format())","expires_at":"\(deadline)","state":\(status),\(details)}
            """
        }
    }
#endif
