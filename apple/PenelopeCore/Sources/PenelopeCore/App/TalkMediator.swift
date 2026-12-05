import Foundation

struct TalkMediator {
    var state: AppState
    var effects: [AppEffect] = []

    mutating func reduce(from previous: AppState, event: AppEvent, notification: PushMediator.Navigation?) {
        guard case .connected = state.session else {
            state.talk = TalkState()
            return
        }
        if state.generation != previous.generation || state.inBackground && !previous.inBackground {
            state.talk.movement = nil
            state.talk.companionChanges = [:]
            for ref in state.talk.logs.keys {
                state.talk.logs[ref]?.older = nil
                state.talk.logs[ref]?.submittedRead = nil
                state.talk.logs[ref]?.failedRead = nil
                state.talk.logs[ref]?.cancelReactionEdits()
            }
            state.talk.media = state.talk.media.filter { key, value in
                if case .sample = key { return false }
                if case .bytes = value { return true }
                return false
            }
        }
        switch event {
        case .conversationOpened(let ref):
            state.talk.pendingResidentWidget = nil
            show(ref)
        case .conversationClosed:
            state.talk.pendingResidentWidget = nil
            show(nil)
        case .settingsOpened:
            state.talk.pendingResidentWidget = nil
            state.talk.profile = nil
            state.talk.reactionSheet = nil
        case .movedToBackground:
            state.talk.pendingResidentWidget = nil
            state.talk.reactionSheet = nil
        case .movementNoticeDismissed:
            state.talk.movementNotice = nil
        case .rowsVisible(let ref, let ids) where state.talk.selected == ref:
            state.talk.visibleRows = ids
        case .roomResidents(let shown):
            state.talk.showingResidents = shown
            if !shown { state.talk.profile = nil }
        case .ownProfileOpened:
            if let home = state.snapshot, home.profileResident(home.you.ref) != nil { state.talk.profile = home.you.ref }
        case .profileOpened(let resident):
            guard state.snapshot?.profileResident(resident) != nil else { break }
            state.talk.profile = resident
        case .profileClosed(let resident) where state.talk.profile == resident:
            state.talk.profile = nil
        case .messageChanged(let ref, let text) where canCompose(ref):
            state.talk.logs[ref, default: ConversationLog()].draft.text = text
        case .toggleRecipient(let ref, let id) where canCompose(ref):
            guard state.snapshot?.recipients(in: ref).contains(where: { $0.id == id }) == true else { break }
            var draft = state.talk.logs[ref, default: ConversationLog()].draft
            if let index = draft.to.firstIndex(of: id) { draft.to.remove(at: index) } else { draft.to.append(id) }
            state.talk.logs[ref, default: ConversationLog()].draft = draft
        case .importImages(let ref, let ticket, let count) where canCompose(ref):
            importImages(ref, ticket: ticket, count: count)
        case .imagesImported(let ref, let ticket, let images):
            appendImages(images, to: ref, ticket: ticket)
        case .removeDraftImage(let ref, let id) where state.talk.selected == ref:
            state.talk.logs[ref]?.draft.images.removeAll { $0.id == id }
            state.talk.logs[ref]?.excessImages = false
        case .composerImageSizeChanged(let ref, let size) where canCompose(ref):
            guard state.composerImageSize != size, state.talk.logs[ref]?.draft.images.isEmpty == false else { break }
            state.composerImageSize = size
            effects.append(.saveComposerImageSize(size))
        case .composerImagesPrepared(let ref, let generation, let id, let result):
            sendPreparedImages(ref, generation: generation, id: id, result: result)
        case .restoreMessage(let ref, let id) where canCompose(ref):
            guard var log = state.talk.logs[ref], log.canRestoreFailedSend,
                let index = log.sendFailures.firstIndex(where: { $0.id == id }) else { break }
            log.draft = log.sendFailures.remove(at: index).draft
            state.talk.logs[ref] = log
        case .sendMessage(let ref):
            say(ref)
        case .retryMessage(let ref, let id):
            say(ref, retry: id)
        case .dismissMessageFailure(let ref, let id):
            state.talk.logs[ref]?.sendFailures.removeAll { $0.id == id }
        case .expandMessageFailure(let ref, let id, let expanded):
            if let index = state.talk.logs[ref]?.sendFailures.firstIndex(where: { $0.id == id }) {
                state.talk.logs[ref]?.sendFailures[index].expanded = expanded
            }
        case .enterRoom(let id):
            state.talk.pendingResidentWidget = nil
            enterRoom(id)
        case .companionChanged(let id, let together):
            guard state.connection != nil, state.snapshot?.permitsCompanionChange(id, together: together) == true else { break }
            if case .pending = state.talk.companionChanges[id] { break }
            state.talk.companionChanges[id] = .pending(together: together)
            request(.companion(id, together: together))
        case .residentWidgetOpened(let id):
            state.talk.pendingResidentWidget = id
        case .leaveRoom(let id):
            state.talk.pendingResidentWidget = nil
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
        case .toggleReaction(let ref, let id, let emoji):
            changeReaction(ref, id: id, emoji: emoji)
        case .retryReaction(let ref, let id):
            if let retry = state.talk.logs[ref]?.reactionEdits[id]?.failure?.retry {
                changeReaction(ref, id: id, emoji: retry.emoji, wanted: retry.adding)
            }
        case .dismissReactionFailure(let ref, let id):
            if state.talk.selected == ref, var edits = state.talk.logs[ref]?.reactionEdits[id] {
                edits.failure = nil
                state.talk.logs[ref]?.saveReactions(edits, for: id)
            }
        case .reactionEchoExpired(let ref, let id, let emoji, let ticket):
            if var edits = state.talk.logs[ref]?.reactionEdits[id], let change = edits.changes[emoji],
                change.ticket == ticket, change.phase == .awaitingEcho {
                edits.changes[emoji] = nil
                state.talk.logs[ref]?.saveReactions(edits, for: id)
            }
        case .reactionPickerOpened(let ref, let id):
            if canReact(ref, id: id) { state.talk.reactionSheet = .picker(id: id, query: "") }
        case .reactionPeopleOpened(let ref, let id, let emoji):
            if state.talk.selected == ref, state.talk.logs[ref]?.rows[id]?.kind == .speech {
                state.talk.reactionSheet = .people(id: id, emoji: emoji)
            }
        case .reactionQueryChanged(let query):
            if case .picker(let id, _) = state.talk.reactionSheet {
                state.talk.reactionSheet = .picker(id: id, query: query)
            }
        case .reactionSheetClosed:
            state.talk.reactionSheet = nil
        case .copySpeech(let ref, let id):
            if state.talk.selected == ref, let row = state.talk.logs[ref]?.rows[id], row.kind == .speech,
                let text = row.text, !text.isEmpty {
                effects.append(.copyText(text))
            }
        case .streamMessage(state.generation, .ready) where state.connection != nil && state.connection != previous.connection:
            for ref in state.talk.logs.keys { state.talk.logs[ref]?.resetReactions() }
        case .streamMessage(state.generation, .reaction(let update)) where state.connection != nil:
            guard state.snapshot?.contains(update.conversation) == true else { break }
            state.talk.logs[update.conversation, default: ConversationLog()].merge(update)
        case .streamMessage(let generation, .conversation(let event)) where generation == state.generation && state.connection != nil:
            guard let ref = event.conversation, state.snapshot?.contains(event) == true else { break }
            var log = state.talk.logs[ref, default: ConversationLog()]
            log.merge(event, scrollForSpeechBy: state.snapshot?.you.id)
            if log.sync == .current(generation) { log.through = max(log.through ?? 0, event.seq) }
            state.talk.logs[ref] = log
        case .requestFinished(let generation, let request, let result):
            finish(generation, request, result, on: previous.connection)
        default:
            break
        }

        if !state.talk.companionChanges.isEmpty, state.snapshot != previous.snapshot {
            state.talk.companionChanges = state.talk.companionChanges.filter { if case .pending = $0.value { return true }; return false }
        }
        switch notification {
        case .floor:
            state.talk.pendingResidentWidget = nil
            show(nil)
        case .conversation(let ref):
            state.talk.pendingResidentWidget = nil
            show(ref)
        case nil:
            if state.talk.selected == .outing, previous.snapshot?.mine == nil, let room = state.snapshot?.mine {
                show(.room(room.id))
            }
            openResidentWidget()
        }
        if let ref = state.talk.selected {
            if state.snapshot?.contains(ref) != true { show(nil) }
            if case .picker = state.talk.reactionSheet, state.snapshot?.permitsReactionChanges(in: ref) != true {
                state.talk.reactionSheet = nil
            }
        }
        if state.talk.selected == .outing, state.snapshot?.outingOpen != true, state.talk.showingResidents {
            state.talk.showingResidents = false
            state.talk.profile = nil
        }
        if let resident = state.talk.profile, state.snapshot?.profileResident(resident) == nil { state.talk.profile = nil }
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

    private mutating func enterRoom(_ id: String) {
        guard let key = state.connection, state.talk.movement == nil,
            let room = state.snapshot?.rooms.first(where: { $0.id == id }),
            state.snapshot?.mine?.id != id, room.capacity.map({ room.occupants.count < $0 }) ?? true
        else { return }
        show(.room(id))
        move(.enter(id, connection: key))
    }

    private mutating func openResidentWidget() {
        guard let id = state.talk.pendingResidentWidget, !state.inBackground,
            state.snapshotGeneration == state.generation, let house = state.snapshot
        else { return }
        func matches(_ resident: HouseSnapshot.Resident) -> Bool { resident.kind == .agent && resident.id == id }
        let room = house.rooms.first { $0.occupants.contains(where: matches) }
        let shouldEnter = room.map { room in
            room.id != house.mine?.id && (room.capacity.map { room.occupants.count < $0 } ?? true)
        } ?? false
        if shouldEnter, state.connection == nil || state.talk.movement != nil { return }

        state.talk.pendingResidentWidget = nil
        state.showingSettings = false
        state.confirmingRemoval = false
        if let room {
            if shouldEnter { enterRoom(room.id) } else { show(.room(room.id)) }
        } else if house.away.contains(where: matches), house.contains(.dm(id)) {
            show(.dm(id))
        } else {
            show(nil)
        }
    }

    private mutating func show(_ ref: ConversationRef?) {
        if let ref, state.snapshot?.contains(ref) != true { return }
        state.talk.profile = nil
        guard ref != state.talk.selected else { return }
        state.talk.selected = ref
        state.talk.visibleRows = []
        state.talk.showingResidents = false
        state.talk.imageShown = nil
        state.talk.reactionSheet = nil
        state.talk.media = state.talk.media.filter { if case .avatar = $0.key { return true }; return false }
        state.talk.movementNotice = nil
    }

    private func canCompose(_ ref: ConversationRef) -> Bool {
        state.talk.selected == ref && state.connection != nil && state.talk.movement == nil && state.snapshot?.permitsSpeech(in: ref) == true
    }

    private mutating func importImages(_ ref: ConversationRef, ticket: UUID, count: Int) {
        var log = state.talk.logs[ref, default: ConversationLog()]
        guard count > 0, log.importingImages == nil else { return }
        let remaining = ComposerImageImport.maximumCount - log.draft.images.count
        log.excessImages = count > remaining
        log.imageProblems = []
        if remaining > 0 {
            log.importingImages = ticket
            effects.append(.readComposerImages(ref, ticket, limit: remaining))
        }
        state.talk.logs[ref] = log
    }

    private mutating func appendImages(_ images: [ComposerImageImport], to ref: ConversationRef, ticket: UUID) {
        guard var log = state.talk.logs[ref], log.importingImages == ticket else { return }
        log.importingImages = nil
        for (index, image) in images.enumerated() {
            guard log.draft.images.count < ComposerImageImport.maximumCount else {
                log.excessImages = true
                break
            }
            switch image.attachment(id: "\(ticket)-\(index)") {
            case .success(let valid): log.draft.images.append(valid)
            case .failure(let problem):
                if !log.imageProblems.contains(problem) { log.imageProblems.append(problem) }
            }
        }
        state.talk.logs[ref] = log
    }

    private mutating func say(_ ref: ConversationRef, retry: Int? = nil) {
        guard canCompose(ref), let key = state.connection, var log = state.talk.logs[ref], log.sending == nil else { return }
        var sending: ConversationLog.Draft
        let imageSize: ComposerImageSize
        if let retry {
            guard let index = log.sendFailures.firstIndex(where: { $0.id == retry }),
                log.sendFailures[index].canRetry else { return }
            let failed = log.sendFailures.remove(at: index)
            sending = failed.draft
            imageSize = failed.imageSize
        } else {
            imageSize = state.composerImageSize
            guard log.importingImages == nil, !log.draft.textForSending.isEmpty else { return }
            sending = log.draft
            sending.text = sending.textForSending
            log.draft = .init()
            log.excessImages = false
            log.imageProblems = []
        }
        let present = Set(state.snapshot?.recipients(in: ref).map(\.id) ?? [])
        sending.to = sending.to.filter(present.contains)
        log.nextSendID += 1
        log.scrollToEndRevision += 1
        let encodings = sending.images.map { imageSize.encoding($0.original, format: $0.format, longEdge: $0.longEdge) }
        let originals = encodings.compactMap { encoding -> HouseImageUpload? in
            if case .original(let image) = encoding { return image }
            return nil
        }
        let prepare = originals.count != encodings.count
        log.sending = .init(id: log.nextSendID, draft: sending, generation: state.generation, imageSize: imageSize, preparingImages: prepare)
        state.talk.logs[ref] = log
        if prepare {
            effects.append(.prepareComposerImages(ref, generation: state.generation, sendID: log.nextSendID, encodings))
        } else {
            request(.say(ref, connection: key, text: sending.text, to: sending.to, images: originals))
        }
    }

    private mutating func sendPreparedImages(_ ref: ConversationRef, generation: Int, id: Int,
        result: Result<[HouseImageUpload], ComposerImageImport.Problem>) {
        guard var log = state.talk.logs[ref], let send = log.sending, send.generation == generation,
            send.id == id, send.preparingImages else { return }
        switch result {
        case .success(let images):
            if generation == state.generation, let key = state.connection {
                log.sending?.preparingImages = false
                request(.say(ref, connection: key, text: send.draft.text, to: send.draft.to, images: images))
            } else {
                log.sending = nil
                log.sendFailures.append(.init(id: id, draft: send.draft, imageSize: send.imageSize,
                    reason: "connection-required", uncertain: false, imagesTooLarge: false))
            }
        case .failure(let problem):
            log.sending = nil
            log.sendFailures.append(.init(id: id, draft: send.draft, imageSize: send.imageSize,
                reason: nil, uncertain: false, imagesTooLarge: false, imageProblem: problem))
        }
        state.talk.logs[ref] = log
    }

    private mutating func move(_ operation: HouseRequest) {
        let companions = Set(state.snapshot?.companions.map(\.id) ?? [])
        state.talk.movement = .init(request: operation, revision: state.talk.snapshotRevision, companions: companions)
        state.talk.movementNotice = nil
        request(operation)
    }

    private mutating func ensureHistory(_ ref: ConversationRef) {
        let log = state.talk.logs[ref, default: ConversationLog()]
        let generation = state.generation
        switch log.sync {
        case .current(generation), .fetching(generation, _, _), .failed(generation, _, _): return
        default:
            let reach = log.through ?? log.rows.values.map(\.seq).min()
            let stale = log.rows.values.lazy.filter { $0.reactions != nil && $0.reactionVersion == nil }.map(\.seq).min()
            fetch(ref, before: nil, target: [reach, stale].compactMap { $0 }.min())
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
            let through = log.through
            let owner = state.snapshot?.you.id
            for event in page.events {
                log.merge(event, scrollForSpeechBy: through.map { event.seq > $0 } == true ? owner : nil, fromHistory: true)
            }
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
                page.events.forEach { log.merge($0, fromHistory: true) }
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
        if case .say(let ref, _, _, _, _) = operation {
            guard var log = state.talk.logs[ref], let send = log.sending, send.generation == generation else { return }
            log.sending = nil
            switch result {
            case .sent(let sent):
                if !sent.notDelivered.isEmpty { log.undelivered[sent.id] = sent.notDelivered.map(\.name) }
            case .failed(let status, let reason):
                log.sendFailures.append(.init(id: send.id, draft: send.draft, imageSize: send.imageSize, reason: reason,
                    uncertain: status.map { $0 >= 500 } ?? true, imagesTooLarge: status == 413 && !send.draft.images.isEmpty))
            default: break
            }
            state.talk.logs[ref] = log
            return
        }
        guard !state.inBackground, generation == state.generation else {
            if case .failed(_, let reason) = result, operation.connection == key,
                generation + 1 == state.generation {
                switch operation {
                case .enter: state.talk.movementNotice = .failed(entering: true, reason: reason)
                case .leave: state.talk.movementNotice = .failed(entering: false, reason: reason)
                default: break
                }
            }
            return
        }
        switch operation {
        case .history(let ref, let before):
            if case .history(let page) = result, !page.events.allSatisfy({
                $0.conversation == ref && (ref != .outing || state.snapshot?.contains($0) == true)
            }) {
                history(ref, before: before, result: .failed(status: nil, reason: nil))
            } else {
                history(ref, before: before, result: result)
            }
        case .enter, .leave:
            guard let move = state.talk.movement, move.request == operation else { return }
            state.talk.movement = nil
            if case .entered(let snapshot) = result {
                if move.revision == state.talk.snapshotRevision { state.snapshot = snapshot }
                if case .enter(let id, _) = operation, let room = snapshot.mine, room.id == id,
                    let capacity = room.capacity, room.occupants.count >= capacity {
                    let names = snapshot.away.filter { $0.kind == .agent && move.companions.contains($0.id) }.map(\.name)
                    if !names.isEmpty { state.talk.movementNotice = .companionsLeftOut(room: room.name, names: names) }
                }
            }
            if case .failed(_, let reason) = result {
                let entering: Bool
                if case .enter = operation { entering = true } else { entering = false }
                state.talk.movementNotice = .failed(entering: entering, reason: reason)
            }
        case .reaction(let ref, let id, let emoji, let adding):
            finishReaction(ref, id: id, emoji: emoji, adding: adding, result: result)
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
        case .companion(let id, let together):
            guard state.talk.companionChanges[id] == .pending(together: together) else { return }
            if result == .done || state.snapshot?.direct.contains(where: { $0.agentId == id && ($0.outing == true) == together }) == true {
                state.talk.companionChanges[id] = nil
                return
            }
            switch result {
            case .failed(409, "deployment-unsupported"): state.talk.companionChanges[id] = .failed(.unsupported)
            case .failed(409, "not-away"): state.talk.companionChanges[id] = .failed(.notAway)
            default: state.talk.companionChanges[id] = .failed(.other)
            }
        case .view, .say, .locationReads, .locationPresence, .personStatus, .wake, .cameraView, .cameraImage,
            .cameraShot, .cameraDiscard, .cameraRetry: break
        }
    }

    private func canReact(_ ref: ConversationRef, id: String) -> Bool {
        state.talk.selected == ref && canChangeReaction(ref, id: id)
    }

    private func canChangeReaction(_ ref: ConversationRef, id: String) -> Bool {
        guard state.connection != nil, !state.inBackground, state.snapshot?.permitsReactionChanges(in: ref) == true,
            let row = state.talk.logs[ref]?.rows[id] else { return false }
        return row.kind == .speech && row.reactionVersion != nil
    }

    private mutating func changeReaction(_ ref: ConversationRef, id: String, emoji: String, wanted: Bool? = nil) {
        guard canReact(ref, id: id), EmojiNames.characters[emoji] != nil, let you = state.snapshot?.you,
            let log = state.talk.logs[ref], let row = log.rows[id] else { return }
        var edits = log.reactionEdits[id] ?? ReactionEdits()
        let mine = Set(edits.shown(row.reactions ?? [], you: you).lazy.filter(\.mine).map(\.emoji))
        let adding = wanted ?? !mine.contains(emoji)
        guard !adding || mine.contains(emoji) || mine.count < ReactionEdits.maximumPerSpeech else { return }
        edits.failure = nil
        if let pending = edits.changes[emoji], pending.phase != .awaitingEcho {
            edits.changes[emoji]?.wanted = adding
        } else {
            edits.changes[emoji] = sendReaction(ref, id: id, emoji: emoji, adding: adding,
                unseenOpposite: edits.changes[emoji]?.sent == !adding)
        }
        if case .picker(id, _) = state.talk.reactionSheet { state.talk.reactionSheet = nil }
        state.talk.logs[ref]?.saveReactions(edits, for: id)
    }

    private mutating func sendReaction(_ ref: ConversationRef, id: String, emoji: String, adding: Bool,
        unseenOpposite: Bool) -> ReactionEdits.Change {
        state.nextReactionTicket += 1
        request(.reaction(ref, id, emoji, adding: adding))
        return .init(ticket: state.nextReactionTicket, sent: adding, wanted: adding, unseenOpposite: unseenOpposite)
    }

    private mutating func finishReaction(_ ref: ConversationRef, id: String, emoji: String, adding: Bool, result: HouseRequestResult) {
        guard let log = state.talk.logs[ref], let row = log.rows[id], var edits = log.reactionEdits[id],
            var change = edits.changes[emoji], change.sent == adding, change.phase != .awaitingEcho else { return }
        if result == .done, adding {
            state.reactionUsage = Array((state.reactionUsage + [EmojiNames.representative(emoji)]).suffix(100))
            effects.append(.saveReactionUsage(state.reactionUsage))
        }
        edits.changes[emoji] = nil
        if change.wanted != adding {
            if canChangeReaction(ref, id: id) {
                edits.changes[emoji] = sendReaction(ref, id: id, emoji: emoji, adding: change.wanted,
                    unseenOpposite: result == .done && change.phase != .echoed)
            }
        } else {
            switch result {
            case .done where change.phase != .echoed && (change.unseenOpposite || row.hasOwnReaction(emoji) != adding):
                change.phase = .awaitingEcho
                edits.changes[emoji] = change
                effects.append(.waitForReactionEcho(ref, id, emoji, ticket: change.ticket))
            case .done: break
            case .failed(409, "reaction-limit"): edits.failure = .limit
            case .failed(404, _): edits.failure = .gone
            default: edits.failure = .refused(emoji: emoji, adding: adding)
            }
        }
        state.talk.logs[ref]?.saveReactions(edits, for: id)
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
