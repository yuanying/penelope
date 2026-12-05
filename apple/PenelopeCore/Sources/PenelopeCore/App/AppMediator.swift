import Foundation

public enum AppMediator {
    private static let retryDelays = [2, 5, 10, 30]

    public static func reduce(_ previous: AppState, _ event: AppEvent, monotonicNow: TimeInterval = 0,
        cameraViewID: UUID? = nil, wallNow: Date? = nil) -> (AppState, [AppEffect]) {
        var state = previous
        var effects: [AppEffect] = []
        var snapshotReceived = false

        func connect(_ origin: URL, after seconds: Int = 0) {
            guard !state.inBackground else { return }
            state.generation += 1
            effects.append(.connect(origin, generation: state.generation, after: seconds))
        }

        func endConnection(_ end: ConnectionEnd, origin: URL) {
            switch end {
            case .unauthorized:
                state.snapshot = nil
                state.link = .opening
                state.session = .needsLogin(origin)
                state.loginProblem = .credentialInvalid
                effects += [.closeConnection, .invalidatePush]
            case .failed:
                state.link = .reconnecting
                connect(origin, after: retryDelays[state.retryStep])
                state.retryStep = min(state.retryStep + 1, retryDelays.count - 1)
            }
        }

        switch event {
        case .launched:
            if state.session == .loading { effects.append(.loadHouse) }
        case .houseLoaded(let origin, let hasCredential, let imageSize, let reactionUsage):
            guard state.session == .loading else { break }
            state.reactionUsage = reactionUsage.suffix(100).filter { EmojiNames.characters[$0] != nil }.map(EmojiNames.representative)
            state.composerImageSize = imageSize
            guard let origin else {
                state.session = .noHouse
                effects.append(.invalidatePush)
                break
            }
            state.session = hasCredential ? .connected(origin) : .needsLogin(origin)
            if hasCredential { connect(origin) }
            else { effects.append(.invalidatePush) }

        case .settingsOpened:
            state.showingSettings = true
        case .settingsClosed:
            state.showingSettings = false
        case .addressChanged(let draft):
            guard state.session == .noHouse else { break }
            state.draft = draft
            state.addressProblem = nil
        case .addressSubmitted:
            guard state.session == .noHouse else { break }
            switch HouseAddress.parse(state.draft) {
            case .success(let origin):
                state.session = .checking(origin)
                state.addressProblem = nil
                effects.append(.checkHouse(origin))
            case .failure(let problem):
                state.addressProblem = .address(problem)
            }
        case .houseChecked(let origin, let result):
            guard state.session == .checking(origin) else { break }
            if result == .available {
                state.session = .needsLogin(origin)
                state.showingSettings = false
                state.draft = ""
                effects.append(.saveHouse(origin))
            } else {
                state.session = .noHouse
                state.addressProblem = .probe(result)
            }

        case .signInRequested:
            guard case .needsLogin(let origin) = state.session else { break }
            state.session = .signingIn(origin)
            state.loginProblem = nil
            effects += [.invalidatePush, .signIn(origin)]
        case .signInFinished(let origin, let result):
            guard state.session == .signingIn(origin) else { break }
            switch result {
            case .success:
                state.session = .connected(origin)
                state.link = .opening
                state.retryStep = 0
                connect(origin)
            case .cancelled:
                state.session = .needsLogin(origin)
            case .failed(let problem):
                state.session = .needsLogin(origin)
                state.loginProblem = problem
            }

        case .houseFetched(let generation, let snapshot):
            guard case .connected = state.session, !state.inBackground, generation == state.generation else { break }
            state.snapshot = snapshot
            snapshotReceived = true
        case .streamMessage(let generation, let message):
            guard case .connected = state.session, !state.inBackground, generation == state.generation else { break }
            switch message {
            case .ready(let connection, let snapshot):
                state.snapshot = snapshot
                snapshotReceived = true
                state.talk.snapshotRevision += 1
                state.link = .online(connection: connection)
                state.retryStep = 0
            case .house(let snapshot):
                state.snapshot = snapshot
                snapshotReceived = true
                state.talk.snapshotRevision += 1
            case .conversation, .reaction, .camera: break
            }
        case .connectionEnded(let generation, let end):
            guard case .connected(let origin) = state.session, !state.inBackground,
                generation == state.generation
            else { break }
            endConnection(end, origin: origin)
        case .camera(.viewReply(let generation, let key, _, _, .failed(let status, let reason)))
            where generation == state.generation && key == state.connection && !state.inBackground:
            if case .connected(let origin) = state.session {
                if status == 401 { endConnection(.unauthorized, origin: origin) }
                if status == 409, reason == "connection-required" { endConnection(.failed, origin: origin) }
            }
        case .camera(.shotReply(let generation, _, .failed(401, _))) where generation == state.generation && !state.inBackground:
            if case .connected(let origin) = state.session { endConnection(.unauthorized, origin: origin) }
        case .requestFinished(_, .personStatus(_, let attempt), .failed(401, _)):
            guard case .connected(let origin) = state.session, !state.inBackground,
                state.personStatusEditor.saving == attempt else { break }
            endConnection(.unauthorized, origin: origin)
        case .requestFinished(let generation, let request, .failed(let status, let reason)):
            guard case .connected(let origin) = state.session, !state.inBackground, generation == state.generation else { break }
            if case .media(.avatar) = request { break }
            if status == 401 {
                endConnection(.unauthorized, origin: origin)
            } else if status == 409, reason == "connection-required", let key = request.connection, key == state.connection {
                endConnection(.failed, origin: origin)
            }

        case .locationSenderChanged(let ticket, .unauthorized) where state.location.change?.ticket == ticket,
            .locationUploaded(let ticket, .unauthorized) where state.location.sample?.ticket == ticket,
            .locationPresenceChecked(let ticket, .failed(401, _)) where state.location.sample?.ticket == ticket:
            if case .connected(let origin) = state.session { endConnection(.unauthorized, origin: origin) }

        case .pushUploaded(let generation, let token, .unauthorized):
            guard case .connected(let origin) = state.session, generation == state.generation,
                state.push.attemptedToken == token else { break }
            endConnection(.unauthorized, origin: origin)

        case .sceneActive(let active):
            state.sceneActive = active
        case .movedToBackground:
            guard !state.inBackground else { break }
            state.inBackground = true
            state.sceneActive = false
            state.snapshotGeneration = nil
            if case .connected = state.session {
                state.link = .opening
                state.retryStep = 0
                effects.append(.closeConnection)
            }
        case .becameActive:
            guard state.inBackground else { break }
            state.inBackground = false
            if case .connected(let origin) = state.session { connect(origin) }

        case .removeRequested:
            switch state.session {
            case .connected, .needsLogin: state.confirmingRemoval = true
            default: break
            }
        case .removeCancelled:
            state.confirmingRemoval = false
        case .removeConfirmed:
            guard state.confirmingRemoval, let origin = state.session.origin else { break }
            state.confirmingRemoval = false
            state.session = .removing(origin)
            state.snapshot = nil
            effects = [.closeConnection, .invalidatePush, .forgetHouse(origin)]
        case .houseForgotten(let result):
            guard case .removing(let origin) = state.session else { break }
            state.removalNotice = result == .revoked ? nil : result
            if result == .localDeletionFailed {
                state.session = .needsLogin(origin)
            } else {
                state.session = .noHouse
                state.showingSettings = false
                state.loginProblem = nil
                effects.append(.saveHouse(nil))
            }
        case .noticeDismissed:
            state.removalNotice = nil
        default:
            break
        }

        if snapshotReceived { state.snapshotGeneration = state.generation }
        var push = PushMediator(state: state)
        let navigation = push.reduce(from: previous, event: event, snapshotReceived: snapshotReceived)
        var camera = CameraMediator(state: push.state, now: monotonicNow)
        camera.reduce(event, from: previous, viewID: cameraViewID)
        var talk = TalkMediator(state: camera.state)
        talk.reduce(from: previous, event: event, notification: navigation)
        var location = LocationMediator(state: talk.state)
        location.reduce(from: previous, event: event, snapshotReceived: snapshotReceived)
        state = location.state
        let wakeEffects = state.reduceWake(event)
        if let status = state.reducePersonStatus(event, now: wallNow) { effects.append(status) }
        return (state, talk.effects + effects + push.effects + location.effects + wakeEffects + camera.effects)
    }
}
