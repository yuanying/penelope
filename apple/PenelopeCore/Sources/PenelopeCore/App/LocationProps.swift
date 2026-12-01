import Foundation

public struct LocationSettingsProps: Equatable, Sendable {
    public let enabled: Bool
    public let toggle: ActionProps
    public let notice: String?
    public let openSystemSettings: ActionProps?
    public let retryStop: ActionProps?
    public let senderName: String?
    public let devicesOnWeb: ActionProps
}

public struct WhereaboutsProps: Equatable, Sendable {
    public struct Recipient: Equatable, Sendable, Identifiable {
        public let id: String
        public let initial: String
        public let avatar: MediaProps?
    }

    public struct Read: Equatable, Sendable, Identifiable {
        public let id: Int
        public let name: String
        public let time: String
        public let avatar: MediaProps?
    }

    public let name: String
    public let known: Bool
    public let detail: String
    public let recipients: [Recipient]
    public let recipientNames: String
    public let sender: String
    public let reads: [Read]
    public let readsMessage: String?
    public let readsAction: ActionProps?
}

extension AppProps {
    static func locationSettings(_ state: AppState) -> LocationSettingsProps? {
        guard case .connected(let origin) = state.session, state.snapshot?.locationSharing != nil else { return nil }
        let location = state.location
        let notice: String?
        switch location.notice {
        case .permission: notice = "「設定」の「位置情報」で「常に」を選んでから、ここでオンにしてください。"
        case .selectFailed: notice = "送り手にできませんでした。時間をおいてもう一度お試しください。"
        case .stopFailed: notice = "この iPhone からの送信は止めましたが、家で送り手を外せませんでした。"
        case nil:
            if let sender = location.role.sender, !location.role.selected { notice = "別の iPhone（\(sender.name)）が送っています。" }
            else { notice = nil }
        }
        return LocationSettingsProps(enabled: location.monitoring,
            toggle: ActionProps(label: "この iPhone から居場所を送る", event: .locationSharingChanged(!location.monitoring),
                enabled: location.change == nil && location.notice != .stopFailed),
            notice: notice,
            openSystemSettings: location.notice == .permission ? ActionProps(label: "設定アプリを開く", event: .locationSettingsOpened) : nil,
            retryStop: location.notice == .stopFailed ? ActionProps(label: "送り手を外し直す", event: .locationSharingChanged(false),
                enabled: location.change == nil) : nil,
            senderName: location.role.sender?.name,
            devicesOnWeb: ActionProps(label: "家の Web で端末を確認する", event: .openWebLink(origin)))
    }

    static func whereabouts(_ home: HouseSnapshot, state: AppState, calendar: Calendar, now: Date?) -> WhereaboutsProps? {
        guard let sharing = home.locationSharing else { return nil }
        let sender = state.location.role.sender
        let place = currentPlace(sharing.outing?.location, now: now)
        let name: String
        let detail: String
        if let place {
            name = place.place
            let measured = "\(locationTime(place.measuredAt, calendar: calendar, now: now)) に測った"
            if let now, let at = timestamp(place.measuredAt) {
                let minutes = Int(max(0, now.timeIntervalSince(at)) / 60)
                let ago = minutes >= 60 ? "\(minutes / 60) 時間前" : minutes > 0 ? "\(minutes) 分前" : "いま"
                detail = "\(measured)・\(ago)"
            } else { detail = measured }
        } else if sharing.outing == nil {
            name = "部屋にいる間は共有していません"
            detail = sender == nil ? "送り手の iPhone を選ぶと、出かけている間の地名を送れます。" : "出かけると、送り手の iPhone が測って地名を送ります。"
        } else {
            name = "居場所は分かりません"
            detail = sender == nil ? "居場所を送る iPhone がありません。家のアプリの設定で送り手を選べます。"
                : "送り手の iPhone からまだ届いていないか、24 時間以上測っていません。"
        }

        let residents = home.residents.filter { $0.kind == .agent }
        let told = home.direct.compactMap { direct in residents.first { $0.id == direct.agentId } }
        let faces = told.map { resident in
            WhereaboutsProps.Recipient(id: resident.id, initial: String(resident.name.prefix(1)),
                avatar: face(resident).map { media(.avatar($0), state: state) })
        }
        var reads: [WhereaboutsProps.Read] = []
        var message: String?
        var action: ActionProps?
        switch state.location.reads {
        case .ready(let all):
            if all.isEmpty { message = "この 30 日、座標を頼んだエージェントはいません。" }
            let expanded = state.location.readsExpanded
            reads = (expanded ? all[...] : all.prefix(3)).enumerated().map { offset, read in
                let avatar = residents.first { $0.id == read.agent.id }.flatMap { face($0) }
                return .init(id: offset, name: read.agent.name, time: locationTime(read.requestedAt, calendar: calendar, now: now),
                    avatar: avatar.map { media(.avatar($0), state: state) })
            }
            if all.count > 3 {
                action = ActionProps(label: expanded ? "閉じる" : "ほか \(all.count - 3) 件", event: .locationReadsExpanded(!expanded))
            }
        case .failed:
            message = "記録を読み込めませんでした。"
            action = ActionProps(label: "再読み込み", event: .locationReadsRequested)
        case .loading, nil:
            message = "記録を読み込んでいます…"
        }
        return WhereaboutsProps(name: name, known: place != nil, detail: detail,
            recipients: faces, recipientNames: told.map(\.name).joined(separator: "・"), sender: sender?.name ?? "なし",
            reads: reads, readsMessage: message, readsAction: action)
    }

    static func currentPlace(_ place: HouseLocationSharing.Place?, now: Date?) -> HouseLocationSharing.Place? {
        guard let place, let now, let measuredAt = timestamp(place.measuredAt) else { return place }
        return now.timeIntervalSince(measuredAt) < 24 * 60 * 60 ? place : nil
    }

    private static func locationTime(_ value: String, calendar: Calendar, now: Date?) -> String {
        guard let date = timestamp(value), let time = wakeTime(value, calendar: calendar) else { return "時刻不明" }
        if let now {
            if calendar.isDate(date, inSameDayAs: now) { return time }
            if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) {
                return "昨日 \(time)"
            }
        }
        let day = calendar.dateComponents([.month, .day, .weekday], from: date)
        guard let month = day.month, let number = day.day, let weekday = day.weekday else { return time }
        let weekdays = ["日", "月", "火", "水", "木", "金", "土"]
        return "\(month)月\(number)日(\(weekdays[weekday - 1])) \(time)"
    }
}
