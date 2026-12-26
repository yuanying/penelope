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
    public var tabs: TabBarProps?
    public var dmList: DMListProps?
    public var talks: [AppTab: TalkProps]
    public var talk: TalkProps? { tabs.flatMap { talks[$0.selected] } }
    public var profileSheet: ResidentProfileProps?
    indirect enum ApprovalOverlay: Equatable, Sendable {
        case closed(ApprovalBannerProps?, ActionProps?)
        case open(ApprovalProps)
    }

    var approvalOverlay: ApprovalOverlay
    public var approvalBanner: ApprovalBannerProps? {
        if case .closed(let banner, _) = approvalOverlay { return banner }
        return nil
    }
    public var approvalRetry: ActionProps? {
        if case .closed(_, let retry) = approvalOverlay { return retry }
        return nil
    }
    public var approvals: ApprovalProps? {
        if case .open(let props) = approvalOverlay { return props }
        return nil
    }
    enum CameraOverlay: Equatable, Sendable {
        case closed
        indirect case open(CameraProps)
    }

    var cameraOverlay: CameraOverlay
    public var camera: CameraProps? {
        if case .open(let props) = cameraOverlay { return props }
        return nil
    }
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
    public var location: LocationSettingsProps? = nil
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
    public var dismissNotice: ActionProps?
    public var rooms: [RoomProps]
    public var away: [ResidentProps]
    public var awayEmpty: String?
    public var awayParty: AwayPartyProps?
    public var outingHistory: ConversationLabelProps?
    public var dock: DockProps?
    public var dockEmpty: String?
    public var settings: ActionProps
}

public struct RoomProps: Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var description: String
    public var byline: String?
    public var capacity: String
    public var here: String?
    public var residents: [ResidentProps]
    public var lastSpeech: String?
    public var open: ConversationLabelProps
    public var enter: ActionProps?
}

public struct ResidentProps: Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var initial: String
    public var avatar: MediaProps?
    public var personalPages: [ActionProps]
    public var openProfile: ActionProps?
    public var approvalMark: String?
    public var sleep: String?
    public var note: String?
    public var presence: String?
    public var place: OutingPlaceProps? = nil
    public var direct: ConversationLabelProps?
}

public struct DockProps: Equatable, Sendable {
    public var room: String
    public var preview: String
    public var action: ActionProps
    public var unread: BadgeProps?
}

public struct ConversationLabelProps: Equatable, Sendable {
    public var action: ActionProps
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
    public var destructive = false
    public var dismiss: ActionProps
}

public enum AppProps {
    public static func root(_ state: AppState, calendar: Calendar, now: Date? = nil,
        monotonicNow: TimeInterval = 0) -> RootProps {
        let screen: RootProps.Screen
        var talks: [AppTab: TalkProps] = [:]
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
            screen = .floor(floor(state, calendar: calendar, now: now))
            talks = state.navigation.retained.compactMapValues { talk($0, state: state, calendar: calendar, now: now) }
        }
        return RootProps(
            screen: screen, tabs: tabBar(state, calendar: calendar, now: now), dmList: dmList(state),
            talks: talks, profileSheet: profile(state, calendar: calendar, now: now),
            approvalOverlay: approvalOverlay(state, calendar: calendar, now: now, monotonicNow: monotonicNow),
            cameraOverlay: camera(state, at: monotonicNow).map(RootProps.CameraOverlay.open) ?? .closed,
            showingSettings: state.navigation.showingSettings, settings: settings(state), alert: alert(state))
    }

    private static func settings(_ state: AppState) -> SettingsProps {
        if let origin = state.session.origin {
            let busy = state.session == .removing(origin)
            return SettingsProps(
                address: origin.absoluteString, problem: nil, busy: busy, submit: nil,
                remove: ActionProps(label: busy ? "家を外しています…" : "家を外す", event: .removeRequested, enabled: !busy),
                location: locationSettings(state))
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

    private static func floor(_ state: AppState, calendar: Calendar, now: Date?) -> FloorProps {
        let home = state.snapshot
        let mine = home?.mine
        let openOuting = ActionProps(label: "外出先の会話", event: .conversationOpened(.outing))
        var dock = mine.map {
            DockProps(room: $0.name, preview: preview($0.lastSpeech) ?? "まだ発言はありません。",
                action: ActionProps(label: "会話を開く", event: .conversationOpened(.room($0.id))),
                unread: badge(home?.unread.rooms[$0.id]))
        }
        var outingHistory: ConversationLabelProps?
        var party: AwayPartyProps?
        var away: [ResidentProps] = []
        if let home {
            let unread = badge(home.unread.outing)
            if home.outingOpen {
                let lastSpeech = state.talk.logs[.outing]?.rows.values.filter { $0.kind == .speech }.max { $0.seq < $1.seq }
                dock = DockProps(room: outingTitle(home, now: now),
                    preview: lastSpeech.map { "\($0.actor.name)  \($0.text ?? "")" } ?? home.companions.map(\.name).joined(separator: "・"),
                    action: openOuting, unread: unread)
            } else if home.contains(.outing) {
                outingHistory = ConversationLabelProps(action: ActionProps(label: "外出先の会話を開く", event: openOuting.event), unread: unread)
            }
            func awayRow(_ one: HouseSnapshot.Resident) -> ResidentProps {
                var row = resident(one, in: home, state: state, calendar: calendar, now: now, showingPresence: false)
                if one.ref == home.you.ref { row.place = outingPlace(home, calendar: calendar, now: now) }
                return row
            }
            var other = home.away
            if home.locationSharing?.outing != nil, let owner = other.first(where: { $0.ref == home.you.ref }) {
                let companions = home.companions
                if !companions.isEmpty {
                    party = AwayPartyProps(owner: awayRow(owner), title: togetherWith(home), companions: companions.map(awayRow))
                    let grouped = Set(companions.map(\.ref) + [owner.ref])
                    other.removeAll { grouped.contains($0.ref) }
                } else {
                    other.removeAll { $0.ref == owner.ref }
                    other.insert(owner, at: 0)
                }
            }
            away = other.map(awayRow)
        }
        return FloorProps(
            name: home?.name ?? "家", loading: home == nil, notice: talkNotice(state), dismissNotice: talkNoticeDismiss(state),
            rooms: home?.rooms.map { room in
                let here = room.id == mine?.id
                let full = room.capacity.map { room.occupants.count >= $0 } ?? false
                return RoomProps(
                    id: room.id, name: room.name, description: room.description,
                    byline: room.descriptionEdit.map { "\($0.author.name)が記入" },
                    capacity: room.capacity.map { "\(room.occupants.count) / \($0) 人" }
                        ?? (room.occupants.isEmpty ? "空室" : "\(room.occupants.count) 人"),
                    here: here ? "ここにいます" : nil,
                    residents: room.occupants.map { resident($0, in: home, state: state, calendar: calendar, now: now) },
                    lastSpeech: preview(room.lastSpeech),
                    open: ConversationLabelProps(action: ActionProps(label: here ? "会話を開く" : "覗く", event: .conversationOpened(.room(room.id))),
                        unread: badge(home?.unread.rooms[room.id])),
                    enter: here || full ? nil : ActionProps(label: "入る", event: .enterRoom(room.id),
                        enabled: state.connection != nil && state.talk.movement == nil))
            } ?? [],
            away: away, awayEmpty: home?.away.isEmpty == true ? "全員、家にいます。" : nil,
            awayParty: party, outingHistory: outingHistory,
            dock: dock, dockEmpty: home != nil && dock == nil ? "いまはどの部屋にもいません。" : nil,
            settings: ActionProps(label: "設定", event: .settingsOpened))
    }

    private static func preview(_ speech: HouseSnapshot.SpeechPreview?) -> String? {
        speech.map { "\($0.actor.name)  \($0.text)" }
    }

    static func resident(_ resident: HouseSnapshot.Resident, in home: HouseSnapshot?, state: AppState, calendar: Calendar,
        now: Date?, showingPresence: Bool = true) -> ResidentProps {
        let selfLabel = resident.kind == .person && resident.id == home?.you.id ? "（あなた）" : ""
        let sleep = showingPresence ? resident.status?.sleep : nil
        let sleepText: String?
        if resident.kind == .person {
            sleepText = personSleep(resident.personStatus?.sleep, calendar: calendar, now: now)
        } else if let sleep, sleep.state != .awake {
            sleepText = sleep.wakeAt.flatMap { wakeTime($0, calendar: calendar) }.map { "\($0) までおやすみ中" } ?? "おやすみ中"
        } else {
            sleepText = nil
        }
        let presence: String?
        if !showingPresence || sleepText != nil { presence = nil }
        else if resident.connected == false { presence = "接続なし" }
        else { presence = activity(resident.status?.activity) }
        return ResidentProps(
            id: resident.ref.key, name: resident.name + selfLabel,
            initial: String(resident.name.prefix(1)), avatar: face(resident).map { media(.avatar($0), state: state) },
            personalPages: personalPages(resident.personalUrl),
            openProfile: home.flatMap { profileAction(resident, in: $0) },
            approvalMark: approvalLink(state, resident: resident) == nil ? nil : "承",
            sleep: sleepText, note: resident.personStatus?.note?.text, presence: presence,
            direct: home.flatMap { directLink(resident, in: $0) })
    }

    static func personalPage(_ page: URL) -> ActionProps {
        ActionProps(label: "個人のページ", event: .openWebLink(page))
    }

    private static func personalPages(_ value: String?) -> [ActionProps] {
        guard let page = WebLink.url(value) else { return [] }
        var pages = [personalPage(page)]
        if var record = URLComponents(url: page, resolvingAgainstBaseURL: false) {
            record.fragment = "/record"
            if let url = record.url { pages.append(ActionProps(label: "活動の記録", event: .openWebLink(url))) }
        }
        return pages
    }

    static func badgeText(_ count: Int) -> String? {
        guard count > 0 else { return nil }
        return count > 99 ? "99+" : String(count)
    }

    static func badge(_ count: Int?) -> BadgeProps? {
        guard let count, let text = badgeText(count) else { return nil }
        return BadgeProps(text: text, accessibilityLabel: "未読 \(count) 件")
    }

    static func timestamp(_ value: String) -> Date? {
        let format = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        return (try? format.parse(value)) ?? (try? Date.ISO8601FormatStyle().parse(value))
    }

    static func wakeTime(_ value: String, calendar: Calendar) -> String? {
        guard let date = timestamp(value) else { return nil }
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        guard let hour = parts.hour, let minute = parts.minute else { return nil }
        return String(format: "%d:%02d", hour, minute)
    }

    private static func alert(_ state: AppState) -> AlertProps? {
        if state.navigation.confirmingRemoval {
            return AlertProps(
                title: "この家を外しますか？",
                message: "この iPhone の端末資格を家で失効させ、iPhone から削除します。",
                confirm: ActionProps(label: "家を外す", event: .removeConfirmed), destructive: true,
                dismiss: ActionProps(label: "キャンセル", event: .removeCancelled))
        }
        switch state.navigation.removalNotice {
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
