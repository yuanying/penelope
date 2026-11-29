import Foundation

public struct ActionProps: Equatable, Sendable {
    public let label: String
    public let event: AppEvent
    public let enabled: Bool

    init(label: String, event: AppEvent, enabled: Bool = true) {
        self.label = label
        self.event = event
        self.enabled = enabled
    }
}

public struct RootProps: Equatable, Sendable {
    public enum Screen: Equatable, Sendable {
        case loading
        case setup
        case login(LoginProps)
        case floor(FloorProps)
    }

    public var screen: Screen
    public var showingSettings: Bool
    public var settings: SettingsProps
    public var alert: AlertProps?
}

public struct SettingsProps: Equatable, Sendable {
    public var address: String
    public var problem: String?
    public var busy: Bool
    public var submit: ActionProps?
    public var remove: ActionProps?
}

public struct LoginProps: Equatable, Sendable {
    public var address: String
    public var problem: String?
    public var busy: Bool
    public var signIn: ActionProps
    public var settings: ActionProps
}

public struct FloorProps: Equatable, Sendable {
    public var name: String
    public var loading: Bool
    public var notice: String?
    public var rooms: [RoomProps]
    public var away: [ResidentProps]
    public var awayEmpty: String?
    public var dock: DockProps?
    public var dockEmpty: String?
    public var settings: ActionProps
}

public struct RoomProps: Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var description: String
    public var capacity: String
    public var here: String?
    public var residents: [ResidentProps]
    public var lastSpeech: String?
}

public struct ResidentProps: Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var initial: String
    public var sleep: String?
    public var presence: String?
    public var direct: ConversationLabelProps?
}

public struct DockProps: Equatable, Sendable {
    public var room: String
    public var preview: String
    public var unread: BadgeProps?
}

public struct ConversationLabelProps: Equatable, Sendable {
    public var title: String
    public var unread: BadgeProps?
}

public struct BadgeProps: Equatable, Sendable {
    public var text: String
    public var accessibilityLabel: String
}

public struct AlertProps: Equatable, Sendable {
    public var title: String
    public var message: String
    public var confirm: ActionProps?
    public var dismiss: ActionProps
}

public enum AppProps {
    public static func root(_ state: AppState, calendar: Calendar = Calendar(identifier: .gregorian)) -> RootProps {
        let screen: RootProps.Screen
        switch state.session {
        case .loading:
            screen = .loading
        case .noHouse, .checking:
            screen = .setup
        case .needsLogin(let origin), .signingIn(let origin):
            let busy = state.session == .signingIn(origin)
            screen = .login(
                LoginProps(
                    address: origin.absoluteString,
                    problem: state.loginProblem.map(loginProblem),
                    busy: busy,
                    signIn: ActionProps(label: busy ? "ログイン中…" : "GitHub でログイン", event: .signInRequested, enabled: !busy),
                    settings: ActionProps(label: "設定", event: .settingsOpened, enabled: !busy)))
        case .connected, .removing:
            screen = .floor(floor(state, calendar: calendar))
        }
        return RootProps(
            screen: screen, showingSettings: state.showingSettings,
            settings: settings(state), alert: alert(state))
    }

    private static func settings(_ state: AppState) -> SettingsProps {
        if let origin = state.session.origin {
            let busy = state.session == .removing(origin)
            return SettingsProps(
                address: origin.absoluteString, problem: nil, busy: busy, submit: nil,
                remove: ActionProps(label: busy ? "家を外しています…" : "家を外す", event: .removeRequested, enabled: !busy))
        }
        let busy: Bool
        if case .checking = state.session { busy = true } else { busy = false }
        return SettingsProps(
            address: state.draft, problem: state.addressProblem.flatMap(addressProblem), busy: busy,
            submit: ActionProps(
                label: busy ? "家を確認中…" : "家を確認する", event: .addressSubmitted,
                enabled: !busy && !state.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty),
            remove: nil)
    }

    private static func addressProblem(_ problem: AppState.AddressProblem) -> String? {
        switch problem {
        case .address(.invalid): "家の URL を入力してください。"
        case .address(.requiresHTTPS), .probe(.requiresHTTPS): "アプリのログインには HTTPS の家が必要です。"
        case .probe(.notHouse): "この URL に家が見つかりません。家の Web を開くときの URL を入力してください。"
        case .probe(.unreachable): "家に接続できませんでした。URL と通信環境を確認してください。"
        case .probe(.loginNotConfigured): "この家ではログインが設定されていません。"
        case .probe(.available): nil
        }
    }

    private static func loginProblem(_ problem: SignInProblem) -> String {
        switch problem {
        case .credentialInvalid: "端末の資格が無効です。ログインし直してください。"
        case .credentialStorage: "端末の資格を保存できませんでした。もう一度試してください。"
        case .refused("account-not-allowed"): "この GitHub アカウントは家のオーナーとして登録されていません。"
        case .refused("github-denied"): "GitHub がログインを拒否しました。"
        case .refused("github-exchange-failed"), .refused("github-unavailable"):
            "家が GitHub にログインを確認できませんでした。時間をおいて試してください。"
        case .refused("invalid-request"), .refused("invalid-grant"), .refused("login-expired"):
            "家がログインを確認できませんでした。はじめからやり直してください。"
        case .refused("app-login-requires-https"): "アプリのログインには HTTPS の家が必要です。"
        case .refused("login-not-configured"): "この家ではログインが設定されていません。"
        case .refused, .failed: "ログインできませんでした。もう一度試してください。"
        }
    }

    private static func floor(_ state: AppState, calendar: Calendar) -> FloorProps {
        let home = state.snapshot
        let mine = home?.rooms.first { room in
            room.occupants.contains { $0.kind == .person && $0.id == home?.you.id }
        }
        let notice = state.link == .reconnecting ? "接続が切れました。つなぎ直しています。" : nil
        let dock = mine.map {
            DockProps(room: $0.name, preview: preview($0.lastSpeech) ?? "まだ発言はありません。",
                unread: badge(home?.unread.rooms[$0.id]))
        }
        return FloorProps(
            name: home?.name ?? "家", loading: home == nil, notice: notice,
            rooms: home?.rooms.map { room in
                RoomProps(
                    id: room.id, name: room.name, description: room.description,
                    capacity: room.capacity.map { "\(room.occupants.count) / \($0) 人" }
                        ?? (room.occupants.isEmpty ? "空室" : "\(room.occupants.count) 人"),
                    here: room.id == mine?.id ? "ここにいます" : nil,
                    residents: room.occupants.map { resident($0, in: home, calendar: calendar) },
                    lastSpeech: preview(room.lastSpeech))
            } ?? [],
            away: home?.away.map { resident($0, in: home, calendar: calendar) } ?? [],
            awayEmpty: home?.away.isEmpty == true ? "全員、家にいます。" : nil,
            dock: dock, dockEmpty: home != nil && mine == nil ? "いまはどの部屋にもいません。" : nil,
            settings: ActionProps(label: "設定", event: .settingsOpened))
    }

    private static func preview(_ speech: HouseSnapshot.SpeechPreview?) -> String? {
        speech.map { "\($0.actor.name)  \($0.text)" }
    }

    private static func resident(_ resident: HouseSnapshot.Resident, in home: HouseSnapshot?, calendar: Calendar) -> ResidentProps {
        let selfLabel = resident.kind == .person && resident.id == home?.you.id ? "（あなた）" : ""
        let direct = resident.kind == .agent ? home?.direct.first { $0.agentId == resident.id } : nil
        let sleep = resident.status?.sleep
        let sleepText: String?
        if let sleep, sleep.state != .awake {
            sleepText = sleep.wakeAt.flatMap { wakeTime($0, calendar: calendar) }.map { "\($0) までおやすみ中" } ?? "おやすみ中"
        } else {
            sleepText = nil
        }
        let presence: String?
        if resident.connected == false { presence = "接続なし" }
        else if direct?.sleeping == true && sleepText == nil { presence = "寝ています" }
        else if sleepText == nil && resident.status?.activity == "thinking" { presence = "考えています…" }
        else if sleepText == nil && resident.status?.activity == "tool" { presence = "調べています…" }
        else { presence = nil }
        return ResidentProps(
            id: "\(resident.kind.rawValue):\(resident.id)", name: resident.name + selfLabel,
            initial: String(resident.name.prefix(1)), sleep: sleepText, presence: presence,
            direct: direct.map { _ in
                ConversationLabelProps(title: "1対1", unread: badge(home?.unread.dms[resident.id]))
            })
    }

    private static func badge(_ count: Int?) -> BadgeProps? {
        guard let count, count > 0 else { return nil }
        return BadgeProps(text: count > 99 ? "99+" : String(count), accessibilityLabel: "未読 \(count) 件")
    }

    private static func wakeTime(_ value: String, calendar: Calendar) -> String? {
        let format = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        guard let date = (try? format.parse(value)) ?? (try? Date.ISO8601FormatStyle().parse(value)) else { return nil }
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        guard let hour = parts.hour, let minute = parts.minute else { return nil }
        return String(format: "%d:%02d", hour, minute)
    }

    private static func alert(_ state: AppState) -> AlertProps? {
        if state.confirmingRemoval {
            return AlertProps(
                title: "この家を外しますか？",
                message: "この iPhone の端末資格を家で失効させ、iPhone から削除します。",
                confirm: ActionProps(label: "家を外す", event: .removeConfirmed),
                dismiss: ActionProps(label: "キャンセル", event: .removeCancelled))
        }
        switch state.removalNotice {
        case .revocationUnconfirmed:
            return AlertProps(
                title: "この iPhone から家を外しました",
                message: "家での失効を確認できませんでした。家の Web の「端末」から、この iPhone を失効させてください。",
                confirm: nil, dismiss: ActionProps(label: "閉じる", event: .noticeDismissed))
        case .localDeletionFailed:
            return AlertProps(
                title: "家を外せませんでした",
                message: "この iPhone の端末資格を削除できませんでした。もう一度試してください。"
                    + "家での失効も確認できない場合は、家の Web の「端末」から失効させてください。",
                confirm: nil, dismiss: ActionProps(label: "閉じる", event: .noticeDismissed))
        default: return nil
        }
    }
}
