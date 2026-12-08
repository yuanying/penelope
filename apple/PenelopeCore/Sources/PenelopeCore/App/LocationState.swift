import Foundation

public enum LocationAuthorization: Equatable, Sendable {
    case notDetermined, whenInUse, always, denied
}

public enum LocationCheckpoint: Codable, Equatable, Sendable {
    case sender(HouseLocationSender, inRoom: Bool?)
    case stopUnconfirmed
}

struct LocationState: Equatable, Sendable {
    enum Role: Equatable {
        case off(HouseLocationSender?), sender(HouseLocationSender)

        var sender: HouseLocationSender? {
            switch self {
            case .off(let sender): sender
            case .sender(let sender): sender
            }
        }

        var selected: Bool {
            if case .sender = self { return true }
            return false
        }
    }

    struct Change: Equatable {
        let ticket: Int
        let enabled: Bool
        var observed = false
    }

    enum Sample: Equatable {
        case checkingPresence(Int, LocationFix)
        case resolving(Int, LocationFix)
        case uploading(Int)

        var ticket: Int {
            switch self {
            case .checkingPresence(let ticket, _), .resolving(let ticket, _), .uploading(let ticket): ticket
            }
        }
    }

    enum Notice: Equatable { case permission, selectFailed, stopFailed }
    enum Reads: Equatable {
        case loading(generation: Int), failed, ready([HouseLocationReads.Read])
    }

    var role: Role = .off(nil)
    var inRoom: Bool?
    var authorization: LocationAuthorization?
    var asking = false
    var change: Change?
    var notice: Notice?
    var sample: Sample?
    var nextFix: LocationFix?
    var lastMeasuredAt: Date?
    var lastUpload: HouseLocationUploadResult?
    var wantsForegroundFix = true
    var reads: Reads?
    var readsExpanded = false
    var ticket = 0

    var monitoring: Bool {
        role.selected && authorization == .always && change?.enabled != false && notice != .stopFailed
    }

    var canSend: Bool { monitoring && inRoom == false }

    var checkpoint: LocationCheckpoint? {
        if change?.enabled == false || notice == .stopFailed { return .stopUnconfirmed }
        guard case .sender(let sender) = role else { return nil }
        return .sender(sender, inRoom: inRoom)
    }
}

struct LocationMediator {
    var state: AppState
    var effects: [AppEffect] = []

    private var located: LocationState {
        get { state.location }
        set { state.location = newValue }
    }

    mutating func reduce(from previous: AppState, event: AppEvent, snapshotReceived: Bool) {
        guard case .connected(let origin) = state.session else {
            if case .connected(let oldOrigin) = previous.session {
                if previous.location.monitoring { effects.append(.monitorLocation(false)) }
                if previous.location.sample != nil { effects.append(.cancelLocationWork) }
                if previous.location.checkpoint != nil { effects.append(.saveLocation(oldOrigin, nil)) }
                state.location = LocationState(ticket: previous.location.ticket + 1)
            }
            return
        }
        if previous.session != state.session { effects.append(.restoreLocation(origin)) }

        let home = state.snapshot
        var left = false
        if let home, snapshotReceived || home != previous.snapshot { applyPresence(home) }

        switch event {
        case .locationRestored(let savedOrigin, let checkpoint) where savedOrigin == origin:
            guard home == nil else { break }
            switch checkpoint {
            case .sender(let sender, let inRoom):
                located.role = .sender(sender)
                located.inRoom = inRoom
            case .stopUnconfirmed:
                located.notice = .stopFailed
            case nil: break
            }
        case .locationSharingChanged(true):
            guard home?.locationSharing != nil, !located.role.selected, located.change == nil else { break }
            if located.asking {
                located.asking = false
                located.notice = .permission
                break
            }
            located.notice = nil
            if located.authorization == .always { changeSender(at: origin, enabled: true) }
            else if located.authorization == .notDetermined || located.authorization == nil {
                located.asking = true
                effects.append(.authorizeLocation)
            } else { located.notice = .permission }
        case .locationSharingChanged(false):
            if located.role.selected, located.change == nil { changeSender(at: origin, enabled: false) }
        case .locationAuthorization(let authorization):
            located.authorization = authorization
            if located.asking, authorization != .notDetermined {
                located.asking = false
                if authorization == .always { changeSender(at: origin, enabled: true) }
                else { located.notice = .permission }
            } else if authorization == .always, located.notice == .permission {
                located.notice = nil
            }
        case .locationSettingsOpened:
            if located.notice == .permission { effects.append(.openLocationSettings) }
        case .locationSenderChanged(let ticket, let result) where located.change?.ticket == ticket:
            let change = located.change
            located.change = nil
            switch result {
            case .locationSender(let sender):
                if change?.observed != true { located.role = .sender(sender) }
            case .done:
                if change?.observed != true, located.role.selected { located.role = .off(nil) }
            default:
                if change?.observed != true { located.notice = change?.enabled == true ? .selectFailed : .stopFailed }
            }
        case .movedToBackground:
            located.wantsForegroundFix = true
        case .requestFinished(let generation, .leave(let key), .done)
            where generation == state.generation && previous.talk.movement?.request == .leave(connection: key):
            if located.inRoom == false || previous.talk.movement?.revision == previous.talk.snapshotRevision {
                located.inRoom = false
                left = true
            }
        case .locationMeasured(let fix) where located.monitoring:
            guard located.canSend || state.inBackground,
                located.lastMeasuredAt.map({ $0 < fix.measuredAt }) ?? true else { break }
            if located.sample == nil {
                startSample(fix, at: origin)
            } else if located.nextFix.map({ $0.measuredAt < fix.measuredAt }) ?? true {
                located.nextFix = fix
            }
        case .locationPresenceChecked(let ticket, let result):
            guard case .checkingPresence(ticket, let fix) = located.sample else { break }
            located.sample = nil
            if state.inBackground, case .locationPresence(let recent) = result {
                applyPresence(recent)
                if located.canSend { resolve(fix, ticket: ticket) }
            }
        case .locationResolved(let ticket, let place):
            guard case .resolving(ticket, let fix) = located.sample else { break }
            located.sample = nil
            if located.canSend, let place {
                located.sample = .uploading(ticket)
                effects.append(.locationUpload(origin, ticket, HouseLocationUpload(place: place, fix: fix)))
            }
        case .locationUploaded(let ticket, let reply) where located.sample?.ticket == ticket:
            located.sample = nil
            let outcome = if case .locationUpload(let upload) = reply { upload } else { HouseLocationUploadResult.failed }
            located.lastUpload = outcome
            switch outcome {
            case .accepted(let result):
                if result == .inRoom { located.inRoom = true }
            case .notSender(let sender):
                if sender == nil || sender?.id != located.role.sender?.id { located.role = .off(sender) }
            case .failed: break
            }
        case .locationWorkExpired(let ticket) where located.sample?.ticket == ticket:
            if case .uploading = located.sample { located.lastUpload = .failed }
            located.sample = nil
            located.nextFix = nil
        default: break
        }

        if located.role.selected, located.change == nil, located.notice != .stopFailed,
            let authorization = located.authorization, authorization != .always {
            located.notice = .permission
            changeSender(at: origin, enabled: false)
        }
        if located.monitoring != previous.location.monitoring { effects.append(.monitorLocation(located.monitoring)) }
        let mayContinue: Bool
        if case .checkingPresence = located.sample { mayContinue = located.monitoring && state.inBackground }
        else { mayContinue = located.canSend }
        if !mayContinue, located.sample != nil {
            located.sample = nil
            located.nextFix = nil
            effects.append(.cancelLocationWork)
        }
        if located.sample == nil, let fix = located.nextFix {
            located.nextFix = nil
            if located.canSend { startSample(fix, at: origin) }
        }
        let foregroundFix = located.wantsForegroundFix && state.sceneActive && state.snapshotGeneration == state.generation
        if foregroundFix { located.wantsForegroundFix = false }
        if located.canSend, left || foregroundFix || (state.sceneActive && !previous.location.monitoring) {
            effects.append(.measureLocation)
        }
        if located.checkpoint != previous.location.checkpoint {
            effects.append(.saveLocation(origin, located.checkpoint))
        }
        reduceReads(previous, event: event, origin: origin)
    }

    private mutating func applyPresence(_ home: HouseSnapshot) {
        let sharing = home.locationSharing
        located.inRoom = home.mine != nil || (sharing != nil && sharing?.outing == nil)
        let role: LocationState.Role
        if let sender = sharing?.sender, sharing?.isSender == true { role = .sender(sender) }
        else { role = .off(sharing?.sender) }
        located.role = role
        if let pending = located.change, pending.enabled == role.selected { located.change?.observed = true }
        if located.notice == .stopFailed, !role.selected { located.notice = nil }
    }

    private mutating func startSample(_ fix: LocationFix, at origin: URL) {
        located.lastMeasuredAt = fix.measuredAt
        let ticket = nextTicket()
        if located.canSend { resolve(fix, ticket: ticket) }
        else {
            located.sample = .checkingPresence(ticket, fix)
            effects.append(.checkLocationPresence(origin, ticket))
        }
    }

    private mutating func resolve(_ fix: LocationFix, ticket: Int) {
        located.sample = .resolving(ticket, fix)
        effects.append(.resolveLocation(ticket, fix))
    }

    private mutating func changeSender(at origin: URL, enabled: Bool) {
        let ticket = nextTicket()
        located.change = .init(ticket: ticket, enabled: enabled)
        effects.append(.changeLocationSender(origin, ticket, enabled: enabled))
    }

    private mutating func nextTicket() -> Int {
        located.ticket += 1
        return located.ticket
    }

    private mutating func reduceReads(_ previous: AppState, event: AppEvent, origin: URL) {
        guard let home = state.snapshot, home.locationSharing != nil, state.talk.profile == home.you.ref else {
            located.reads = nil
            located.readsExpanded = false
            return
        }
        if case .locationReadsExpanded(let expanded) = event { located.readsExpanded = expanded }
        if case .requestFinished(let generation, .locationReads, let result) = event,
            generation == state.generation, located.reads == .loading(generation: generation) {
            if case .locationReads(let response) = result { located.reads = .ready(response.reads) }
            else { located.reads = .failed }
            return
        }
        guard !state.inBackground else { return }
        let newConnection = state.snapshotGeneration == state.generation && previous.snapshotGeneration != state.snapshotGeneration
        if located.reads == nil || event == .locationReadsRequested || newConnection {
            located.reads = .loading(generation: state.generation)
            effects.append(.houseRequest(origin, generation: state.generation, .locationReads))
        }
    }
}
