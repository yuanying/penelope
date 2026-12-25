import Foundation

public enum AppMediator {
    // Talk queues its view clear before Session closes the connection.
    // Camera queues new work after Session cancels updates on the old connection.
    private enum DispatchOrder: CaseIterable {
        case talk, session, personStatus, push, location, profile, camera
    }

    private static let stages: [(dispatch: DispatchOrder, reduce: @Sendable (inout AppReduction) -> Void)] = [
        (.session, { $0.reduceSession() }),
        (.talk, { $0.reduceApprovalInbox() }),
        (.talk, { $0.reduceNavigation() }),
        (.talk, { $0.reduceApprovals() }),
        (.push, { $0.reducePush() }),
        (.camera, { $0.reduceCamera() }),
        (.talk, { $0.reduceMedia() }),
        (.talk, { $0.reduceTalk() }),
        (.talk, { $0.reduceResidence() }),
        (.location, { $0.reduceLocation() }),
        (.profile, { $0.reduceMove() }),
        (.profile, { $0.reduceSleep() }),
        (.profile, { $0.reduceWake() }),
        (.personStatus, { $0.reducePersonStatus() }),
    ]

    public static func reduce(_ previous: AppState, _ event: AppEvent, monotonicNow: TimeInterval = 0,
        cameraViewID: UUID? = nil, wallNow: Date? = nil) -> (AppState, [AppEffect]) {
        var reduction = AppReduction(state: previous, previous: previous, event: event,
            monotonicNow: monotonicNow, cameraViewID: cameraViewID, wallNow: wallNow)
        var effects: [DispatchOrder: [AppEffect]] = [:]
        for stage in stages {
            stage.reduce(&reduction)
            effects[stage.dispatch, default: []] += reduction.effects
            reduction.effects = []
        }
        return (reduction.state, DispatchOrder.allCases.flatMap { effects[$0, default: []] })
    }
}

struct AppReduction {
    var state: AppState
    let previous: AppState
    let event: AppEvent
    let monotonicNow: TimeInterval
    let cameraViewID: UUID?
    let wallNow: Date?
    var effects: [AppEffect] = []
    var snapshotReceived = false
    var navigationDecision = NavigationDecision()

    private static let retryDelays = [2, 5, 10, 30]

    mutating func reduceSession() {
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
                connect(origin, after: Self.retryDelays[state.retryStep])
                state.retryStep = min(state.retryStep + 1, Self.retryDelays.count - 1)
            }
        }

        if case .connected(let origin) = state.session, let end = event.connectionEnd(in: state) {
            endConnection(end, origin: origin)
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
            case .conversation, .reaction, .camera, .approvals, .widgets: break
            }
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

        case .removeConfirmed:
            guard previous.navigation.confirmingRemoval, let origin = state.session.origin else { break }
            state.session = .removing(origin)
            state.snapshot = nil
            effects = [.closeConnection, .invalidatePush, .forgetHouse(origin)]
        case .houseForgotten(let result):
            guard case .removing(let origin) = state.session else { break }
            if result == .localDeletionFailed {
                state.session = .needsLogin(origin)
            } else {
                state.session = .noHouse
                state.loginProblem = nil
                effects.append(.saveHouse(nil))
            }
        default:
            break
        }

        if snapshotReceived { state.snapshotGeneration = state.generation }
    }

    mutating func request(_ operation: HouseRequest) {
        guard case .connected(let origin) = state.session else { return }
        effects.append(.houseRequest(origin, generation: state.generation, operation))
    }
}
