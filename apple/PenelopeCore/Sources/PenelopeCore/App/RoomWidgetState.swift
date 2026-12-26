import Foundation

public enum RoomWidgetEvent: Equatable, Sendable {
    case open, close, retry
    case toggle(String), jump(String)
    case endVisible(WidgetVersion)
    case press(WidgetButtonProps, component: String, context: Data?)
    case move(String, to: Int)
    case askRemoval(String), cancelRemoval, confirmRemoval(String)
}

struct RoomWidgetSheet: Equatable, Sendable {
    var expanded: Set<String>
    var target: String
    var jump = 0
    var removing: String?
}

enum WidgetActionState: Equatable, Sendable {
    case sending(Int, WidgetActionKind)
    case accepted(WidgetActionKind)
    case changed, authorLeft, rejected, unknown

    var isSending: Bool {
        if case .sending = self { return true }
        return false
    }
}

struct RoomWidgetState: Equatable, Sendable {
    enum Save: Equatable, Sendable {
        case order(previous: [String])
        case removal(String)
    }

    var items: [HouseWidget] = []
    var loading: Int?
    var saving: Save?
    var unavailable = false
    var error: String?
    var replacementConflict = false
    var pending = Set<WidgetVersion>()
    var acknowledged = Set<WidgetVersion>()

    var changed: [HouseWidget] { items.filter { $0.header.changed } }
    var representative: HouseWidget? { changed.first ?? items.first }

    mutating func replace(with incoming: [HouseWidget]) {
        items = incoming.map { item in
            guard let same = items.first(where: { $0.version == item.version }) else { return item }
            return HouseWidget(header: item.header, body: same.body, actions: same.actions)
        }
        pending.formIntersection(items.map(\.version))
        unavailable = false
    }

    mutating func clearMarks(except expanded: Set<String>) {
        for index in items.indices where !expanded.contains(items[index].id) {
            if acknowledged.remove(items[index].version) != nil { items[index].header.changed = false }
        }
        acknowledged.formIntersection(items.map(\.version))
    }
}

extension AppReduction {
    private mutating func finishWidgetAction() -> String? {
        guard case .requestFinished(let generation, .widgetAction(let room, _, let press, _), let result) = event,
            case .sending(generation, let kind) = state.widgetActions[room]?[press.id] else { return nil }
        let outcome: WidgetActionState
        switch result {
        case .done: outcome = .accepted(kind)
        case .failed(409, "widget-changed"): outcome = .changed
        case .failed(409, "not-resident"): outcome = .authorLeft
        case .failed(let status?, _) where (400..<500).contains(status): outcome = .rejected
        default: outcome = .unknown
        }
        state.widgetActions[room]?[press.id] = outcome
        return outcome == .changed || outcome == .accepted(.patch) ? room : nil
    }

    mutating func reduceRoomWidgets() {
        let retained = state.navigation.retained[.home]
        if retained != previous.navigation.retained[.home] || state.snapshot == nil { state.widgets = RoomWidgetState() }
        if state.snapshot == nil { state.widgetActions.removeAll() }
        let reload = finishWidgetAction()
        guard case .room(let room) = retained, state.snapshot != nil else {
            state.navigation.widgetSheet = nil
            return
        }
        if state.navigation.showingSettings { state.navigation.widgetSheet = nil }
        let visible = state.navigation.selected == retained
        var refresh = reload == room || state.navigation.selected != previous.navigation.selected || state.connection != previous.connection
        if state.connection == nil {
            state.widgets.loading = nil
            state.widgets.saving = nil
            state.widgets.pending.removeAll()
        }
        var sheet = state.navigation.widgetSheet
        let member = snapshotAfterMovement?.mine?.id == room
        switch event {
        case .streamMessage(state.generation, .widgets(room)), .widgets(.retry):
            refresh = true
        case .widgets(.open):
            guard visible, sheet == nil, let first = state.widgets.representative else { break }
            state.widgets.error = nil
            let items = state.widgets.items
            let expanded = items.count <= 3 ? items : state.widgets.changed
            sheet = RoomWidgetSheet(expanded: Set(expanded.map(\.id)).union([first.id]), target: first.id)
            refresh = true
        case .widgets(.close):
            if sheet != nil { state.widgets.replacementConflict = false }
            sheet = nil
        case .widgets(.toggle(let id)):
            if sheet?.expanded.remove(id) == nil { sheet?.expanded.insert(id) }
        case .widgets(.jump(let id)):
            sheet?.expanded.insert(id)
            sheet?.target = id
            sheet?.jump += 1
        case .widgets(.endVisible(let version)):
            guard let key = state.connection, state.sceneActive, sheet?.expanded.contains(version.id) == true,
                sheet?.removing == nil, let item = state.widgets.changed.first(where: { $0.version == version }),
                !state.widgets.acknowledged.contains(version), state.widgets.pending.insert(version).inserted else { break }
            request(.widgetSeen(room, name: item.header.name, version: version, connection: key))
        case .widgets(.press(let button, let component, let context)):
            let id = button.version.id
            guard visible, member, sheet?.expanded.contains(id) == true, let key = state.connection,
                state.widgetActions[room]?[id]?.isSending != true,
                let item = state.widgets.items.first(where: { $0.id == id }) else { break }
            guard let press = WidgetPress(version: button.version, action: button.name, component: component, context: context) else {
                state.widgetActions[room, default: [:]][id] = .rejected
                break
            }
            state.widgetActions[room, default: [:]][id] = .sending(state.generation, button.kind)
            request(.widgetAction(room, name: item.header.name, press: press, connection: key))
        case .widgets(.move(let id, let to)):
            guard sheet != nil, let key = state.connection, state.widgets.saving == nil,
                let from = state.widgets.items.firstIndex(where: { $0.id == id }),
                state.widgets.items.indices.contains(to), from != to else { break }
            state.widgets.saving = .order(previous: state.widgets.items.map(\.id))
            let moved = state.widgets.items.remove(at: from)
            state.widgets.items.insert(moved, at: to)
            request(.widgetOrder(room, ids: state.widgets.items.map(\.id), connection: key))
        case .widgets(.askRemoval(let id)): sheet?.removing = id
        case .widgets(.cancelRemoval): sheet?.removing = nil
        case .widgets(.confirmRemoval(let id)):
            guard sheet?.removing == id, member, state.connection != nil, state.widgets.saving == nil,
                let item = state.widgets.items.first(where: { $0.id == id && $0.header.canRemove }) else { break }
            sheet?.removing = nil
            state.widgets.saving = .removal(id)
            request(.removeWidget(room, name: item.header.name, id: id))
        case .requestFinished(state.generation, .widgets(room, let ticket), let result) where ticket == state.widgets.loading:
            state.widgets.loading = nil
            if case .widgets(let items) = result {
                state.widgets.replace(with: items)
                for (id, action) in state.widgetActions[room] ?? [:] where !action.isSending && !items.contains(where: { $0.id == id }) {
                    if action == .changed { state.widgets.replacementConflict = true }
                    state.widgetActions[room]?[id] = nil
                }
                state.widgets.clearMarks(except: [])
            } else { state.widgets.unavailable = true }
        case .requestFinished(state.generation, .widgetSeen(room, _, let version, _), let result):
            if state.widgets.pending.remove(version) != nil, result == .done {
                state.widgets.acknowledged.insert(version)
            }
        case .requestFinished(state.generation, .widgetOrder(room, let ids, _), let result):
            guard case .order(let order) = state.widgets.saving, ids == state.widgets.items.map(\.id) else { break }
            if result != .done {
                let items = state.widgets.items
                state.widgets.items = order.compactMap { id in items.first { $0.id == id } }
                state.widgets.error = "並び順を保存できませんでした。"
            }
            state.widgets.saving = nil
            refresh = true
        case .requestFinished(state.generation, .removeWidget(room, _, let id), let result):
            guard state.widgets.saving == .removal(id) else { break }
            if result == .done { state.widgets.items.removeAll { $0.id == id } }
            else { state.widgets.error = "片付けられませんでした。" }
            state.widgets.saving = nil
            refresh = true
        default: break
        }
        if state.widgets.saving != nil {
            state.widgets.loading = nil
            state.widgets.error = nil
        } else if visible, refresh, state.connection != nil {
            state.widgetTicket += 1
            state.widgets.loading = state.widgetTicket
            request(.widgets(room, ticket: state.widgetTicket))
        }
        if let id = sheet?.removing, !member || !state.widgets.items.contains(where: { $0.id == id && $0.header.canRemove }) {
            sheet?.removing = nil
        }
        if state.widgets.items.isEmpty { sheet = nil }
        state.navigation.widgetSheet = sheet
        state.widgets.clearMarks(except: state.sceneActive ? sheet?.expanded ?? [] : [])
    }
}
