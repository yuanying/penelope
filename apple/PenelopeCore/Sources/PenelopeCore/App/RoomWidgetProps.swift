import Foundation

public struct WidgetEntryProps: Equatable, Sendable {
    public let label: String
    public let title: String
    public let author: String
    public let avatar: MediaProps?
    public let change: String?
    public var open: AppEvent { .widgets(.open) }
    public var accessibilityLabel: String { [label, author, title, change].compactMap { $0 }.joined(separator: "、") }
}

public struct RoomWidgetSheetProps: Equatable, Sendable {
    public let title: String
    public let note: String
    public let target: String
    public let jump: Int
    public let showsIndex: Bool
    public let frames: [WidgetFrameProps]
    public let movable: Bool
    public let confirmation: AlertProps?
    public let error: String?
    public let retry: ActionProps?
    public var close: AppEvent { .widgets(.close) }
}

public struct WidgetButtonProps: Equatable, Sendable {
    let version: WidgetVersion
    let name: String
    let kind: WidgetActionKind
    let appearance: Int?
    let inputs: [String]?
    public let sends: String?
    public var contact: Bool { kind == .notify }
    public let label: String

    public func press(component: String, context: Data?) -> AppEvent {
        .widgets(.press(self, component: component, context: context))
    }
}

public struct WidgetImageProps: Equatable, Sendable {
    public let media: MediaProps
    public let width: Int
    public let aspectRatio: Double
}

public struct WidgetFrameProps: Identifiable, Equatable, Sendable {
    public struct Content: Equatable, Sendable {
        public let version: WidgetVersion
        public let json: Data
        public let buttons: [String: WidgetButtonProps]
        public let fields: [String: WidgetFieldProps]
        public let errorFocusRequest: Int?
        public let images: [String: WidgetImageProps]
    }

    public let id: String
    public let title: String
    public let avatar: MediaProps?
    public let author: String
    public let updated: String
    public let change: String?
    public let content: Content?
    public let oldDrafts: OldDraftProps?
    public let buttonsEnabled: Bool
    public let feedback: String?
    public let endVisible: AppEvent?
    public let up: ActionProps
    public let down: ActionProps
    public let remove: ActionProps?
    public var expansion: String { content == nil ? "閉じています" : "開いています" }
    public var toggle: AppEvent { .widgets(.toggle(id)) }
    public var jump: AppEvent { .widgets(.jump(id)) }
    public func move(to index: Int) -> AppEvent { .widgets(.move(id, to: index)) }
}

private extension WidgetActionState {
    var message: String {
        switch self {
        case .sending: "送信中…"
        case .invalid(let text): text
        case .accepted(.patch): "操作を受け付けました。"
        case .accepted(.notify): "連絡を受け付けました。"
        case .changed: "先に変更があったため、操作は反映されませんでした。"
        case .authorLeft: "作者が家を離れているため、連絡できません。"
        case .inboxFull: "未受領の連絡がいっぱいです。時間をおいてからお試しください。"
        case .rejected: "操作を受け付けられませんでした。"
        case .unknown: "結果を確認できませんでした。自動では再送しません。"
        }
    }
}

extension AppProps {
    static func roomWidgets(_ ref: ConversationRef, state: AppState, calendar: Calendar, now: Date?)
        -> (entry: WidgetEntryProps?, retry: ActionProps?, sheet: RoomWidgetSheetProps?) {
        guard ref == state.navigation.retained[.home], case .room(let room) = ref,
            let name = state.snapshot?.rooms.first(where: { $0.id == room })?.name else { return (nil, nil, nil) }
        let list = state.widgets
        let online = state.connection != nil
        let retry = list.unavailable ? ActionProps(label: "置きものを読み込めませんでした。再試行", event: .widgets(.retry), enabled: online) : nil
        guard let first = list.representative else { return (nil, retry, nil) }
        func avatar(_ item: HouseWidget) -> MediaProps? {
            face(item.header.author).map { media(.avatar($0), state: state) }
        }
        let count = list.changed.count
        let change = "前回から変更"
        let entry = WidgetEntryProps(label: "置きもの \(list.items.count)", title: first.header.title,
            author: first.header.author.name, avatar: avatar(first),
            change: count == 0 ? nil : count == 1 ? change : "ほか \(count - 1) 件変更")
        guard let sheet = state.navigation.widgetSheet else { return (entry, nil, nil) }
        let peek = state.snapshot?.mine?.id != room
        let enabled = online && list.saving == nil
        var confirmation: AlertProps?
        let frames = list.items.enumerated().map { index, item in
            let header = item.header
            let open = sheet.expanded.contains(item.id)
            let action = state.widgetActions[room]?[item.id]
            let form = state.widgetForms[room]?[item.id]
            let old = form?.old.map { OldDraftProps.Entry(id: $0.number, label: $0.label, text: $0.text) } ?? []
            let drafts = old.isEmpty ? nil : OldDraftProps(entries: old,
                copy: ActionProps(label: "書きかけをコピー", event: .widgets(.copyOld(item.id))),
                discard: ActionProps(label: "破棄", event: .widgets(.discardOld(item.id))))
            let removable = !peek && header.canRemove
            if removable && sheet.removing == item.id {
                confirmation = AlertProps(title: "「\(header.title)」を片付けますか？",
                    message: "\(header.author.name)が作った置きものを\(name)から取り除きます。全員の画面から消え、元に戻せません。",
                    confirm: ActionProps(label: "片付ける", event: .widgets(.confirmRemoval(item.id)), enabled: enabled),
                    destructive: true, dismiss: ActionProps(label: "キャンセル", event: .widgets(.cancelRemoval)))
            }
            let images = item.images.mapValues { image in
                WidgetImageProps(media: media(.widgetImage(image.id), state: state),
                    width: image.width, aspectRatio: Double(image.width) / Double(image.height))
            }
            let loaded = images.values.allSatisfy { $0.media.data != nil }
            let report = loaded && open && header.changed && online && state.sceneActive && sheet.removing == nil
            let time = widgetTime(header.updatedAt, calendar: calendar, now: now)
            return WidgetFrameProps(id: item.id, title: header.title, avatar: avatar(item), author: header.author.name,
                updated: time + (header.updatedBy.map { "  \($0.name)が更新" } ?? ""), change: header.changed ? change : nil,
                content: open ? widgetContent(item, form: form, images: images, peek: peek) : nil, oldDrafts: drafts,
                buttonsEnabled: online && !peek && action?.isSending != true && (item.fields.isEmpty || form?.appearance == header.appearanceRev),
                feedback: action?.message,
                endVisible: report ? .widgets(.endVisible(item.version)) : nil,
                up: ActionProps(label: "上へ", event: .widgets(.move(item.id, to: index - 1)), enabled: enabled && index > 0),
                down: ActionProps(label: "下へ", event: .widgets(.move(item.id, to: index + 1)), enabled: enabled && index + 1 < list.items.count),
                remove: removable ? ActionProps(label: "片付ける…", event: .widgets(.askRemoval(item.id)), enabled: enabled) : nil)
        }
        return (entry, nil, RoomWidgetSheetProps(title: "\(name)の置きもの　\(frames.count) 件",
            note: peek ? "覗いている間は自分の並び順だけ変えられます。" : "住人が作ったものです。家の承認はできません。",
            target: sheet.target, jump: sheet.jump, showsIndex: frames.count >= 4, frames: frames,
            movable: enabled && frames.count > 1, confirmation: confirmation,
            error: list.error ?? (list.replacementConflict ? WidgetActionState.changed.message : nil), retry: retry))
    }

    private static func widgetContent(_ item: HouseWidget, form: WidgetForm?, images: [String: WidgetImageProps], peek: Bool) -> WidgetFrameProps.Content {
        let appearance = item.header.appearanceRev
        var fields: [String: WidgetFieldProps] = [:]
        if let appearance {
            for (id, field) in item.fields {
                fields[id] = WidgetFieldProps(widget: item.id, appearance: appearance, id: id, label: field.label,
                    required: field.required, control: field.control, value: form?.active[id]?.value ?? field.empty,
                    enabled: !peek && form?.appearance == appearance, error: form?.errors[id])
            }
        }
        var buttons: [String: WidgetButtonProps] = [:]
        for (name, action) in item.actions {
            let sends = action.inputs.map { "送る欄：" + $0.compactMap { fields[$0]?.label }.joined(separator: "、") }
            let label = action.kind == .notify ? "\(item.header.author.name)に連絡"
                : sends == nil ? "置きものを変更" : "置きものを見られる全員に公開"
            buttons[name] = WidgetButtonProps(version: item.version, name: name, kind: action.kind,
                appearance: appearance, inputs: action.inputs, sends: sends, label: label)
        }
        return .init(version: item.version, json: item.body, buttons: buttons, fields: fields,
            errorFocusRequest: form?.errorFocusRequest, images: images)
    }

    private static func widgetTime(_ date: Date, calendar: Calendar, now: Date?) -> String {
        if let now, now.timeIntervalSince(date) >= 604800 { return "\(Int(now.timeIntervalSince(date) / 604800)) 週間前" }
        let parts = calendar.dateComponents([.month, .day, .hour, .minute], from: date)
        let time = String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
        if let now, calendar.isDate(date, inSameDayAs: now) { return time }
        return "\(parts.month ?? 0)/\(parts.day ?? 0) \(time)"
    }
}
