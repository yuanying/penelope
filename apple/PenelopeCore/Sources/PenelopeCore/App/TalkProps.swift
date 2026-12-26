import Foundation

public struct TalkProps: Equatable, Sendable, Identifiable {
    let ref: ConversationRef
    public var id: String {
        switch ref {
        case .room(let id): "room:\(id)"
        case .dm(let id): "dm:\(id)"
        case .outing: "outing"
        }
    }

    public var title: String
    public var subtitle: String
    public var status: String?
    public var notice: String?
    public var dismissNotice: ActionProps?
    public var timeline: TimelineProps
    public var movement: ActionProps?
    public var showResidents: ActionProps?
    public var roster: RoomRosterProps?
    public var directResident: ResidentProps?
    public var companion: CompanionProps?
    public var privacy: String?
    public var residence: ResidenceProps?
    public var back: AppEvent { .conversationClosed(ref) }
    public var outingFaces: [ResidentProps]
    public var composer: ComposerProps?
    public var failures: [SendFailureProps]
    public var image: TalkImageProps?
    public var reactionSheet: ReactionSheetProps?
    public var widgets: WidgetEntryProps?
    public var retryWidgets: ActionProps?
    public var widgetSheet: RoomWidgetSheetProps?
}

public struct TimelineProps: Equatable, Sendable {
    let ref: ConversationRef
    public var rows: [TalkRowProps]
    public var scrollToEndRevision: Int
    public var historyNote: String?
    public var older: ActionProps?
    public var retryHistory: ActionProps?

    public func visibilityChanged(_ ids: [String]) -> AppEvent { .rowsVisible(ref, Set(ids)) }
}

public struct RoomRosterProps: Equatable, Sendable {
    public var title: String
    public var description: String
    public var byline: String?
    public var reset: ActionProps?
    public var confirmation: AlertProps?
    public var failure: String?
    public var residents: [ResidentProps]
    public var leave: ActionProps?
    public var close: ActionProps
}

public struct TalkRowProps: Equatable, Sendable, Identifiable {
    public var id: String
    public var day: String?
    public var time: String
    public var speaker: String
    public var initial: String
    public var avatar: MediaProps?
    public var own: Bool
    public var openProfile: ActionProps?
    public var movement: String?
    public var text: String
    public var addresses: [String]
    public var delivery: String?
    public var images: [TalkImageProps]
    public var reactions: [TalkReactionProps]
    public var reactionNotice: ReactionNoticeProps?
    public var speechMenu: SpeechMenuProps?
}

public struct MediaProps: Equatable, Sendable {
    public var data: Data?
    public var load: AppEvent?
    public var failure: String?
}

public struct TalkImageProps: Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var media: MediaProps
    public var open: AppEvent
    public var close: AppEvent
}

public struct ComposerProps: Equatable, Sendable {
    let ref: ConversationRef
    public var text: String
    public var enabled: Bool
    public var addresses: [ActionProps]
    public var recipients: RecipientPickerProps?
    public var images: [DraftImageProps]
    public var imageSizes: ImageSizePickerProps?
    public var imageNotices: [String]
    public var imageSelectionLimit: Int
    public var canAttachImages: Bool
    public var camera: ActionProps
    public var sendProgress: String?
    public var showsSendWhenCollapsed: Bool
    public var send: ActionProps

    public func textChanged(_ text: String) -> AppEvent { .messageChanged(ref, text) }
    public func importImages(_ ticket: UUID, count: Int) -> AppEvent { .importImages(ref, ticket, count: count) }
}

public struct ImageSizePickerProps: Equatable, Sendable {
    public struct Choice: Equatable, Sendable, Identifiable {
        public var id: String { action.label }
        public let action: ActionProps
        public let selected: Bool
    }
    public let selection: String
    public let choices: [Choice]
    public let enabled: Bool
}

public struct DraftImageProps: Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let preview: Data
    public let remove: ActionProps
}

public struct RecipientPickerProps: Equatable, Sendable {
    public struct Recipient: Equatable, Sendable, Identifiable {
        public var id: String
        public var action: ActionProps
        public var selected: Bool
    }
    public var choices: [Recipient]
    public var empty: String?
    public var enabled: Bool
}

public struct SendFailureProps: Equatable, Sendable, Identifiable {
    public var id: Int
    public var notice: String
    public var text: String
    public var imageNames: [String]
    public var expanded: Bool
    public var expand: ActionProps
    public var retry: ActionProps
    public var restore: ActionProps
    public var dismiss: ActionProps
}

extension AppProps {
    static func talk(_ ref: ConversationRef, state: AppState, calendar: Calendar, now: Date?) -> TalkProps? {
        guard let home = state.snapshot, home.contains(ref) else { return nil }
        let log = state.talk.logs[ref] ?? ConversationLog()
        let online = state.connection != nil
        let member = home.permitsSpeech(in: ref)
        let enabled = online && member && state.talk.movement == nil
        let available = home.recipients(in: ref)
        let roomName: String
        let subtitle: String
        let status: String?
        let movement: ActionProps?
        let showResidents: ActionProps?
        let roster: RoomRosterProps?
        let directResident: ResidentProps?
        var companionBand: CompanionProps?
        var privacy: String?
        var residence: ResidenceProps?
        let allResidents = home.residents + home.direct.compactMap(\.agent)
        var outingFaces: [ResidentProps] = []
        switch ref {
        case .room(let id):
            guard let room = home.rooms.first(where: { $0.id == id }) else { return nil }
            roomName = room.name
            subtitle = member ? room.occupants.map(\.name).joined(separator: "・") : "覗いています"
            showResidents = ActionProps(label: "住人", event: .roomResidents(true))
            directResident = nil
            let residents = room.occupants.map { resident($0, in: home, state: state, calendar: calendar, now: now) }
            let reset = state.navigation.descriptionReset
            let resetAction = room.descriptionResetTarget.map { target in
                ActionProps(label: "設定の説明に戻す", event: .askDescriptionReset,
                    enabled: state.navigation.pendingDescriptionResets[target] == nil)
            }
            var confirmation: AlertProps?
            if reset == .confirming, let target = room.descriptionResetTarget {
                confirmation = AlertProps(title: "「\(room.name)」を設定の説明に戻しますか？",
                    message: "今の説明「\(room.description)」は消え、元に戻せません。",
                    confirm: ActionProps(label: "戻す", event: .confirmDescriptionReset(target)),
                    destructive: true, dismiss: ActionProps(label: "キャンセル", event: .cancelDescriptionReset))
            }
            roster = state.navigation.showingResidents ? RoomRosterProps(title: room.name, description: room.description,
                byline: room.descriptionEdit.map { "\($0.author.name)が記入" },
                reset: resetAction,
                confirmation: confirmation, failure: reset == .failed ? "設定の説明に戻せませんでした。" : nil,
                residents: residents, leave: member ? ActionProps(label: "部屋を出る", event: .leaveRoom(id), enabled: enabled) : nil,
                close: ActionProps(label: "閉じる", event: .roomResidents(false))) : nil
            if member {
                status = roomActivity(room.occupants)
                movement = nil
            } else if case .enter(id, _) = state.talk.movement?.request {
                status = "入室を確認しています…"
                movement = nil
            } else if room.capacity.map({ room.occupants.count >= $0 }) == true {
                status = "満員のため、入室できません。"
                movement = nil
            } else {
                status = "入らなくても会話を読めます。"
                movement = ActionProps(label: "この部屋に入る", event: .enterRoom(id), enabled: online)
            }
        case .dm(let id):
            guard let direct = home.direct.first(where: { $0.agentId == id }), let agent = home.dmAgent(direct) else { return nil }
            roomName = agent.name
            if !direct.resident {
                subtitle = direct.paused ? "DM・家を離れています・停止中" : "DM・家を離れています"
            } else {
                subtitle = "DM・\(dmDetail(direct, in: home))"
            }
            directResident = resident(agent, in: home, state: state, calendar: calendar, now: now, showingPresence: false)
            showResidents = nil
            roster = nil
            movement = nil
            residence = residenceControl(state, peer: direct, agent: agent)
            companionBand = companion(agent, in: home, state: state, calendar: calendar, now: now, inDirect: true)
            if direct.paused { status = "止まっています" }
            else if !member { status = "この相手にはまだ送信できません。" }
            else if direct.sleeping { status = "寝ています。起きたら届きます" }
            else if !direct.connected { status = "接続なし。つながったら届きます。" }
            else { status = activity(direct.activity) }
            if member {
                var label = "DM・\(agent.name)だけに送信"
                if direct.outing == true { label += "　外出先の会話には出ません" }
                else if let room = home.mine, room.occupants.contains(where: { $0.ref == agent.ref }) {
                    label += "　\(room.name)には出ません"
                }
                privacy = label
            }
        case .outing:
            let party = member ? [home.you] + available : []
            roomName = outingTitle(home, now: now)
            subtitle = party.map(\.name).joined(separator: "・")
            movement = nil
            directResident = nil
            showResidents = member ? ActionProps(label: "同行者", event: .roomResidents(true)) : nil
            let residents = party.map { resident($0, in: home, state: state, calendar: calendar, now: now) }
            outingFaces = Array(residents.prefix(4))
            roster = member && state.navigation.showingResidents ? RoomRosterProps(title: roomName, description: "",
                residents: residents, leave: nil, close: ActionProps(label: "閉じる", event: .roomResidents(false))) : nil
            status = member ? roomActivity(available) : "外出先の会話は終了しました。また一緒に出かけると、ここで話せます。"
        }
        let names = Dictionary(allResidents.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
        let speakers = Dictionary(allResidents.map { ($0.ref, $0) }, uniquingKeysWith: { first, _ in first })
        let frequent = EmojiNames.frequent(state.reactionUsage)
        var lastDay: String?
        let rows = log.rows.values.sorted { $0.seq < $1.seq }.map { row in
            let date = timestamp(row.occurredAt)
            let day = date.map {
                "\(calendar.component(.year, from: $0))年\(calendar.component(.month, from: $0))月\(calendar.component(.day, from: $0))日"
            }
            let dayHeading = day == lastDay ? nil : day
            lastDay = day
            let who = row.actor
            let speaker = speakers[who.ref]
            let avatarURL = face(speaker, expression: row.expression)
            let move: String?
            switch row.kind {
            case .enter: move = "\(who.name) が入りました"
            case .leave: move = ref == .outing ? "\(who.name) が同行を終えました" : "\(who.name) が出ました"
            case .outfit: move = row.outfit.map { "\(who.name)が『\($0.name)』に着替えました" }
            case .join: move = "\(who.name) が合流しました"
            case .returned: move = "\(who.name) が家に帰りました"
            case .speech: move = nil
            }
            let delivery: String?
            if row.deliveryStatus == .expired { delivery = "配信期限切れ" }
            else if let missed = log.undelivered[row.id] { delivery = "\(missed.joined(separator: "、")) に届きませんでした" }
            else { delivery = nil }
            let reaction = speechReactions(row, ref: ref, log: log, home: home, online: online, frequent: frequent)
            return TalkRowProps(id: row.id, day: dayHeading, time: wakeTime(row.occurredAt, calendar: calendar) ?? "",
                speaker: who.name, initial: String(who.name.prefix(1)), avatar: avatarURL.map { media(.avatar($0), state: state) },
                own: who.ref == home.you.ref,
                openProfile: row.kind == .speech || row.kind == .outfit ? speaker.flatMap { profileAction($0, in: home) } : nil,
                movement: move, text: row.text ?? "", addresses: (row.to ?? []).map { "@\(names[$0] ?? $0)" }, delivery: delivery,
                images: (row.images ?? []).map { image($0, state: state) },
                reactions: reaction.chips, reactionNotice: reaction.notice, speechMenu: reaction.menu)
        }
        let older = log.before.map { _ in
            ActionProps(label: log.older != nil ? "読み込み中…" : "前の会話を読む", event: .readOlder(ref),
                enabled: online && log.sync == .current(state.generation) && log.older == nil)
        }
        var historyNote: String?
        var retryHistory: ActionProps?
        if case .failed(state.generation, _, _) = log.sync {
            historyNote = "会話を読み込めませんでした。"
            retryHistory = ActionProps(label: "読み込み直す", event: .retryHistory(ref), enabled: online)
        } else if log.olderFailed {
            historyNote = "前の会話を読み込めませんでした。"
        } else if rows.isEmpty {
            historyNote = log.through == nil ? "会話を読み込み中…" : "まだ会話はありません。"
        }
        let imageSlots = ComposerImageImport.maximumCount - log.draft.images.count
        let sendProgress = log.sending.map { sending in
            let count = sending.draft.images.count
            if sending.preparingImages { return "画像を準備中…" }
            return count == 0 ? "送信中…" : "画像\(count)枚を送信中…"
        }
        let picker: RecipientPickerProps?
        if member, directResident == nil {
            picker = RecipientPickerProps(choices: available.map { person in
                .init(id: person.id, action: ActionProps(label: person.name, event: .toggleRecipient(ref, person.id), enabled: enabled),
                    selected: log.draft.to.contains(person.id))
            }, empty: available.isEmpty ? "この部屋にほかの住人はいません。" : nil, enabled: enabled)
        } else {
            picker = nil
        }
        let imageSizes: ImageSizePickerProps? = log.draft.images.isEmpty ? nil : .init(
            selection: state.composerImageSize.label, choices: ComposerImageSize.allCases.map { size in
                let label = size.longEdge.map { "\(size.label)（長辺 \($0) px）" } ?? size.label
                return .init(action: ActionProps(label: label, event: .composerImageSizeChanged(ref, size), enabled: enabled),
                    selected: size == state.composerImageSize)
            }, enabled: enabled)
        let composer = member ? ComposerProps(ref: ref, text: log.draft.text, enabled: enabled,
            addresses: log.draft.to.compactMap { id in
                guard let person = available.first(where: { $0.id == id }) else { return nil }
                return ActionProps(label: "@\(person.name)", event: .toggleRecipient(ref, id), enabled: enabled)
            }, recipients: picker,
            images: log.draft.images.map { image in
                DraftImageProps(id: image.id, name: image.original.name, preview: image.preview,
                    remove: ActionProps(label: "\(image.original.name) を外す", event: .removeDraftImage(ref, image.id)))
            }, imageSizes: imageSizes, imageNotices: imageNotices(log), imageSelectionLimit: max(1, imageSlots),
            canAttachImages: enabled && log.importingImages == nil && imageSlots > 0,
            camera: .init(label: "カメラ", event: .camera(.open(ref, resident: nil))),
            sendProgress: sendProgress, showsSendWhenCollapsed: !log.draft.text.isEmpty || !log.draft.images.isEmpty,
            send: ActionProps(label: "送る", event: .sendMessage(ref),
                enabled: enabled && log.sending == nil && log.importingImages == nil && !log.draft.textForSending.isEmpty)) : nil
        let failures = log.sendFailures.map { failed in
            let missing = failed.draft.to.filter { id in !available.contains { $0.id == id } }.map { names[$0] ?? $0 }
            let addressLine = failed.draft.to.map { "@\(names[$0] ?? $0)" }.joined(separator: " ")
            return SendFailureProps(id: failed.id, notice: sendProblem(failed), text: ([addressLine, failed.draft.text].filter { !$0.isEmpty }).joined(separator: "\n"),
                imageNames: failed.draft.images.map(\.original.name), expanded: failed.expanded,
                expand: ActionProps(label: failed.expanded ? "全文をたたむ" : "全文を開く", event: .expandMessageFailure(ref, failed.id, !failed.expanded)),
                retry: ActionProps(label: missing.isEmpty ? "送り直す" : "\(missing.joined(separator: "、")) を宛先から外して送る",
                    event: .retryMessage(ref, failed.id), enabled: enabled && log.sending == nil && failed.canRetry),
                restore: ActionProps(label: "入力欄に戻す", event: .restoreMessage(ref, failed.id), enabled: enabled && log.canRestoreFailedSend),
                dismiss: ActionProps(label: "破棄", event: .dismissMessageFailure(ref, failed.id)))
        }
        let widgets = roomWidgets(ref, state: state, calendar: calendar, now: now)
        return TalkProps(ref: ref, title: roomName, subtitle: subtitle, status: status,
            notice: talkNotice(state), dismissNotice: talkNoticeDismiss(state),
            timeline: TimelineProps(ref: ref, rows: rows, scrollToEndRevision: log.scrollToEndRevision,
                historyNote: historyNote, older: older, retryHistory: retryHistory), movement: movement,
            showResidents: showResidents, roster: roster, directResident: directResident,
            companion: companionBand, privacy: privacy, residence: residence,
            outingFaces: outingFaces,
            composer: composer, failures: failures,
            image: state.navigation.selected == ref ? rows.lazy.flatMap { $0.images }.first { $0.id == state.navigation.imageShown } : nil,
            reactionSheet: state.navigation.selected == ref ? reactionSheet(ref, log: log, home: home, state: state, frequent: frequent) : nil,
            widgets: widgets.entry, retryWidgets: widgets.retry, widgetSheet: widgets.sheet)
    }

    static func face(_ resident: HouseSnapshot.Resident?, expression: String? = nil) -> URL? {
        guard let resident else { return nil }
        return WebLink.url(resident.avatarUrls?[expression ?? "neutral"]) ?? WebLink.url(resident.avatarUrls?["neutral"])
            ?? WebLink.url(resident.avatarUrl)
    }

    static func media(_ key: HouseMedia, state: AppState) -> MediaProps {
        switch state.media.entries[key] {
        case .bytes(let data): MediaProps(data: data, load: nil, failure: nil)
        case .unavailable: MediaProps(data: nil, load: nil, failure: "画像を表示できません")
        case .loading: MediaProps(data: nil, load: nil, failure: nil)
        case nil: MediaProps(data: nil, load: state.connection == nil ? nil : .mediaNeeded(key), failure: nil)
        }
    }

    static func talkNotice(_ state: AppState) -> String? {
        if state.link == .reconnecting { return "接続が切れました。つなぎ直しています。" }
        switch state.talk.movementNotice {
        case .companionsLeftOut(let room, let names):
            return "\(room)は満員だったので、\(names.joined(separator: "、"))は一緒に入れず、出かけたままです。"
        case .failed(_, HouseErrors.roomFull): return "満員のため、入室できませんでした。"
        case .failed(let entering, _): return entering ? "入室を確認できませんでした。" : "退室を確認できませんでした。"
        case nil: return nil
        }
    }

    static func talkNoticeDismiss(_ state: AppState) -> ActionProps? {
        guard state.link != .reconnecting, case .companionsLeftOut = state.talk.movementNotice else { return nil }
        return ActionProps(label: "案内を閉じる", event: .movementNoticeDismissed)
    }

    private static func roomActivity(_ occupants: [HouseSnapshot.Resident]) -> String? {
        let active = occupants.compactMap { resident -> String? in
            guard resident.status?.sleep.state == .awake, let doing = activity(resident.status?.activity) else { return nil }
            return "\(resident.name): \(doing)"
        }
        return active.isEmpty ? nil : active.joined(separator: "　")
    }

    static func activity(_ value: String?) -> String? {
        switch value {
        case "thinking": "考えています…"
        case "tool": "調べています…"
        default: nil
        }
    }

    private static func imageNotices(_ log: ConversationLog) -> [String] {
        var notices = log.imageProblems.map { problem in
            switch problem {
            case .tooLarge: "画像は1枚10 MiBまでです。"
            case .unsupportedFormat: "PNG、JPEG、GIF、WebPの画像を選んでください。"
            case .invalidName: "このファイル名の画像は添付できません。"
            case .unreadable: "画像を読み込めませんでした。"
            }
        }
        if log.excessImages || log.draft.images.count == ComposerImageImport.maximumCount {
            notices.append("画像は\(ComposerImageImport.maximumCount)枚まで添付できます。")
        }
        if log.importingImages != nil { notices.append("画像を読み込み中…") }
        if !log.draft.images.isEmpty && log.draft.textForSending.isEmpty { notices.append("本文も書いてください。") }
        return notices
    }

    private static func sendProblem(_ failure: ConversationLog.FailedSend) -> String {
        if failure.imagesTooLarge || failure.imageProblem == .tooLarge {
            return "画像が大きすぎて送れませんでした。入力欄に戻してサイズを小さくするか、画像を外せます。"
        }
        if failure.imageProblem != nil { return "画像を準備できなかったため送れませんでした。" }
        if failure.uncertain { return "送信を確認できませんでした。発言が届いていることがあります。" }
        switch failure.reason {
        case "agent-paused": return "止まっています。発言は送られませんでした。"
        case HouseErrors.outingClosed: return "外出先の会話は終了しました。発言は送られませんでした。"
        case HouseErrors.deploymentUnsupported: return "この住人への送信はまだ使えません。"
        case HouseErrors.connectionRequired: return "接続が切れたため、発言は送られませんでした。"
        default: return "発言を送れませんでした。"
        }
    }

    private static func image(_ image: HouseConversationEvent.Attachment, state: AppState) -> TalkImageProps {
        .init(id: image.id, name: image.name, media: media(.attachment(image.id), state: state),
            open: .showImage(image.id), close: .showImage(nil))
    }
}
