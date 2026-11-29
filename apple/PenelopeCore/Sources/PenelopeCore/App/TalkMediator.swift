import Foundation

struct TalkMediator {
    var state: AppState
    var effects: [AppEffect] = []

    mutating func reduce(from previous: AppState, event: AppEvent) {
        guard case .connected = state.session else {
            state.talk = TalkState(sceneActive: previous.talk.sceneActive)
            if case .sceneActive(let active) = event { state.talk.sceneActive = active }
            if case .movedToBackground = event { state.talk.sceneActive = false }
            return
        }
        if state.generation != previous.generation || state.inBackground && !previous.inBackground {
            state.talk.movement = nil
            for ref in state.talk.logs.keys {
                state.talk.logs[ref]?.older = nil
                state.talk.logs[ref]?.submittedRead = nil
                state.talk.logs[ref]?.failedRead = nil
            }
            state.talk.media = state.talk.media.filter { if case .bytes = $0.value { return true }; return false }
        }
        switch event {
        case .sceneActive(let active):
            state.talk.sceneActive = active
        case .movedToBackground:
            state.talk.sceneActive = false
        case .conversationOpened(let ref):
            show(ref)
        case .conversationClosed:
            show(nil)
        case .rowsVisible(let ref, let ids) where state.talk.selected == ref:
            state.talk.visibleRows = ids
        case .addressPicker(let shown):
            state.talk.choosingRecipients = shown
        case .roomResidents(let shown):
            state.talk.showingResidents = shown
        case .messageChanged(let ref, let text) where canCompose(ref):
            state.talk.logs[ref, default: ConversationLog()].draft.text = text
        case .toggleRecipient(let ref, let id) where canCompose(ref):
            guard state.snapshot?.recipients(in: ref).contains(where: { $0.id == id }) == true else { break }
            var draft = state.talk.logs[ref, default: ConversationLog()].draft
            if let index = draft.to.firstIndex(of: id) { draft.to.remove(at: index) } else { draft.to.append(id) }
            state.talk.logs[ref, default: ConversationLog()].draft = draft
        case .sendMessage(let ref):
            say(ref, retry: false)
        case .retryMessage(let ref):
            say(ref, retry: true)
        case .dismissMessageFailure(let ref):
            state.talk.logs[ref]?.sendFailure = nil
        case .expandMessageFailure(let ref, let expanded):
            state.talk.logs[ref]?.sendFailure?.expanded = expanded
        case .enterRoom(let id):
            guard let key = state.connection, state.talk.movement == nil,
                let room = state.snapshot?.rooms.first(where: { $0.id == id }),
                state.snapshot?.mine?.id != id, room.capacity.map({ room.occupants.count < $0 }) ?? true
            else { break }
            show(.room(id))
            move(.enter(id, connection: key))
        case .leaveRoom(let id):
            guard let key = state.connection, state.talk.movement == nil, state.snapshot?.mine?.id == id else { break }
            show(nil)
            move(.leave(connection: key))
        case .readOlder(let ref) where state.talk.selected == ref:
            guard state.connection != nil, var log = state.talk.logs[ref], log.sync == .current(state.generation),
                let before = log.before, log.older == nil
            else { break }
            log.older = before
            log.olderFailed = false
            state.talk.logs[ref] = log
            request(.history(ref, before: before))
        case .retryHistory(let ref) where state.talk.selected == ref:
            if case .failed(let generation, let before, let target) = state.talk.logs[ref]?.sync,
                generation == state.generation, state.connection != nil {
                fetch(ref, before: before, target: target)
            }
        case .mediaNeeded(let media):
            guard state.connection != nil, !state.inBackground, state.talk.media[media] == nil else { break }
            state.talk.media[media] = .loading(state.generation)
            request(.media(media))
        case .showImage(let id):
            if let id, state.talk.media[.attachment(id)] == .unavailable { state.talk.media[.attachment(id)] = nil }
            state.talk.imageShown = id
        case .openWebLink(let url):
            if WebLink.url(url.absoluteString) != nil { effects.append(.openWebLink(url)) }
        case .streamMessage(let generation, .conversation(let event)) where generation == state.generation && state.connection != nil:
            guard let ref = event.conversation, state.snapshot?.contains(ref) == true else { break }
            var log = state.talk.logs[ref, default: ConversationLog()]
            log.merge(event)
            if log.sync == .current(generation) { log.through = max(log.through ?? 0, event.seq) }
            state.talk.logs[ref] = log
        case .requestFinished(let generation, let request, let result):
            finish(generation, request, result, on: previous.connection)
        default:
            break
        }

        if let ref = state.talk.selected, state.snapshot?.contains(ref) != true { show(nil) }
        if let current = state.connection {
            if current != previous.connection || state.generation != previous.generation || state.snapshot?.mine?.id != previous.snapshot?.mine?.id {
                if let id = state.snapshot?.mine?.id { ensureHistory(.room(id)) }
            }
            if let selected = state.talk.selected { ensureHistory(selected) }
        }
        let oldView = previous.connection == nil ? nil : previous.foregroundConversation
        let newView = state.connection == nil ? nil : state.foregroundConversation
        if (oldView != newView || state.generation != previous.generation || state.connection != previous.connection),
            let key = state.connection, newView != nil || (oldView != nil && previous.connection == key) {
            advertise(newView, connection: key)
        } else if oldView != nil, state.inBackground, !previous.inBackground, let key = previous.connection {
            advertise(nil, connection: key)
        } else if case .viewTick(let generation) = event, generation == state.generation, let key = state.connection, let newView {
            advertise(newView, connection: key)
        }
        let retry: Bool
        if case .viewTick(state.generation) = event { retry = true } else { retry = false }
        markVisibleRead(retry: retry)
    }

    private mutating func show(_ ref: ConversationRef?) {
        if let ref, state.snapshot?.contains(ref) != true { return }
        guard ref != state.talk.selected else { return }
        state.talk.selected = ref
        state.talk.visibleRows = []
        state.talk.choosingRecipients = false
        state.talk.showingResidents = false
        state.talk.imageShown = nil
        state.talk.media = state.talk.media.filter { if case .avatar = $0.key { return true }; return false }
        state.talk.movementProblem = nil
    }

    private func canCompose(_ ref: ConversationRef) -> Bool {
        state.talk.selected == ref && state.connection != nil && state.talk.movement == nil && state.snapshot?.permitsSpeech(in: ref) == true
    }

    private mutating func say(_ ref: ConversationRef, retry: Bool) {
        guard canCompose(ref), let key = state.connection, var log = state.talk.logs[ref], log.sending == nil,
            let draft = retry ? log.sendFailure?.draft : log.draft
        else { return }
        let text = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        let present = Set(state.snapshot?.recipients(in: ref).map(\.id) ?? [])
        let sending = ConversationLog.Draft(text: text, to: draft.to.filter(present.contains))
        log.sending = .init(draft: sending, generation: state.generation)
        if retry { log.sendFailure = nil } else { log.draft = .init() }
        state.talk.logs[ref] = log
        request(.say(ref, connection: key, text: text, to: sending.to))
    }

    private mutating func move(_ operation: HouseRequest) {
        state.talk.movement = .init(request: operation, revision: state.talk.snapshotRevision)
        state.talk.movementProblem = nil
        request(operation)
    }

    private mutating func ensureHistory(_ ref: ConversationRef) {
        let log = state.talk.logs[ref, default: ConversationLog()]
        let generation = state.generation
        switch log.sync {
        case .current(generation), .fetching(generation, _, _), .failed(generation, _, _): return
        default: fetch(ref, before: nil, target: log.through ?? log.rows.values.map(\.seq).min())
        }
    }

    private mutating func fetch(_ ref: ConversationRef, before: String?, target: Int?) {
        state.talk.logs[ref, default: ConversationLog()].sync = .fetching(state.generation, before: before, target: target)
        request(.history(ref, before: before))
    }

    private mutating func history(_ ref: ConversationRef, before: String?, result: HouseRequestResult) {
        guard var log = state.talk.logs[ref] else { return }
        switch log.sync {
        case .fetching(let generation, let expected, let target) where generation == state.generation && expected == before:
            guard case .history(let page) = result else {
                log.sync = .failed(generation, before: before, target: target)
                state.talk.logs[ref] = log
                return
            }
            let existingOldest = log.rows.values.map(\.seq).min()
            page.events.forEach { log.merge($0) }
            let oldest = page.events.map(\.seq).min()
            if existingOldest == nil || (oldest ?? Int.max) <= (existingOldest ?? Int.max) { log.before = page.before }
            if let target, let next = page.before, next != before, (oldest ?? Int.max) > target {
                state.talk.logs[ref] = log
                fetch(ref, before: next, target: target)
                return
            }
            log.sync = .current(generation)
            log.through = log.rows.values.map(\.seq).max() ?? 0
        case .current(state.generation) where log.older != nil && log.older == before:
            log.older = nil
            if case .history(let page) = result {
                page.events.forEach { log.merge($0) }
                log.before = page.before
            } else {
                log.olderFailed = true
            }
        default:
            return
        }
        state.talk.logs[ref] = log
    }

    private mutating func finish(_ generation: Int, _ operation: HouseRequest, _ result: HouseRequestResult, on key: String?) {
        if case .say(let ref, _, _, _) = operation {
            guard var log = state.talk.logs[ref], let send = log.sending, send.generation == generation else { return }
            log.sending = nil
            switch result {
            case .sent(let sent):
                if !sent.notDelivered.isEmpty { log.undelivered[sent.id] = sent.notDelivered.map(\.name) }
            case .failed(let status, let reason):
                log.sendFailure = .init(draft: send.draft, reason: reason, uncertain: status.map { $0 >= 500 } ?? true)
            default: break
            }
            state.talk.logs[ref] = log
            return
        }
        guard !state.inBackground, generation == state.generation else {
            if case .failed(_, let reason) = result, operation.connection == key,
                generation + 1 == state.generation {
                switch operation {
                case .enter: state.talk.movementProblem = .init(entering: true, reason: reason)
                case .leave: state.talk.movementProblem = .init(entering: false, reason: reason)
                default: break
                }
            }
            return
        }
        switch operation {
        case .history(let ref, let before):
            if case .history(let page) = result, !page.events.allSatisfy({ $0.conversation == ref }) {
                history(ref, before: before, result: .failed(status: nil, reason: nil))
            } else {
                history(ref, before: before, result: result)
            }
        case .enter, .leave:
            guard let move = state.talk.movement, move.request == operation else { return }
            state.talk.movement = nil
            if case .entered(let snapshot) = result, move.revision == state.talk.snapshotRevision { state.snapshot = snapshot }
            if case .failed(_, let reason) = result {
                let entering: Bool
                if case .enter = operation { entering = true } else { entering = false }
                state.talk.movementProblem = .init(entering: entering, reason: reason)
            }
        case .read(let ref, let id):
            guard var log = state.talk.logs[ref], log.submittedRead == id else { return }
            log.submittedRead = nil
            if result == .done {
                log.acknowledgedRead = log.rows[id]?.seq
                log.failedRead = nil
            } else {
                log.failedRead = id
            }
            state.talk.logs[ref] = log
        case .media(let media):
            guard state.talk.media[media] == .loading(generation) else { return }
            if case .media(let bytes) = result { state.talk.media[media] = .bytes(bytes) }
            else { state.talk.media[media] = .unavailable }
        case .view, .say: break
        }
    }

    private mutating func markVisibleRead(retry: Bool) {
        guard let ref = state.foregroundConversation, state.connection != nil, var log = state.talk.logs[ref],
            log.sync == .current(state.generation), log.submittedRead == nil,
            let row = state.talk.visibleRows.compactMap({ log.rows[$0] }).max(by: { $0.seq < $1.seq }),
            row.seq > (log.acknowledgedRead ?? 0), retry || row.id != log.failedRead
        else { return }
        log.submittedRead = row.id
        state.talk.logs[ref] = log
        request(.read(ref, through: row.id))
    }

    private mutating func advertise(_ ref: ConversationRef?, connection: String) {
        request(.view(ref, connection: connection))
        if ref != nil { effects.append(.refreshView(generation: state.generation)) }
    }

    private mutating func request(_ operation: HouseRequest) {
        guard case .connected(let origin) = state.session else { return }
        effects.append(.houseRequest(origin, generation: state.generation, operation))
    }
}
