import Foundation

public enum PushAction: Equatable, Sendable {
    case foreground, tap
}

public enum PushUploadResult: Equatable, Sendable {
    case completed, unauthorized
}

struct PushState: Equatable, Sendable {
    var snapshotGeneration: Int?
    var authorization: Authorization?
    var attemptedToken: Data?
    var pendingTap: HousePushDestination?

    enum Authorization: Equatable, Sendable {
        case requesting(Int)
        case resolved(Int, allowed: Bool)

        var generation: Int {
            switch self {
            case .requesting(let generation), .resolved(let generation, _): generation
            }
        }
    }
}

extension AppState {
    public func permitsPushUpload(_ scope: HousePushScope, generation: Int, token: Data) -> Bool {
        self.generation == generation && pushScope == scope && push.attemptedToken == token
    }

    var pushScope: HousePushScope? {
        guard case .connected(let origin) = session, let snapshot else { return nil }
        return .init(origin: origin, recipientID: snapshot.you.id)
    }
}

struct PushMediator {
    var state: AppState
    var effects: [AppEffect] = []

    enum Navigation {
        case floor, conversation(ConversationRef)
    }

    mutating func reduce(from previous: AppState, event: AppEvent, snapshotReceived: Bool) -> Navigation? {
        let current = state.generation
        var navigation: Navigation?

        switch event {
        case .pushReceived(let payload, let action): effects.append(.inspectPush(payload, action))
        case .pushInspected(let destination, .foreground):
            let visible = state.foregroundConversation
            effects.append(.presentPush(
                visible == nil || destination?.scope != state.pushScope || destination?.conversation != visible))
        case .pushInspected(let destination, .tap):
            navigation = .floor
            state.showingSettings = false
            state.confirmingRemoval = false
            state.push.pendingTap = destination?.scope.origin == state.session.origin ? destination : nil
        case .connectionEnded(let generation, _) where generation == previous.generation && !previous.inBackground:
            state.push.pendingTap = nil
        case .movedToBackground:
            state.push.snapshotGeneration = nil
        default: break
        }

        guard case .connected = state.session else {
            state.push = PushState()
            return navigation
        }
        guard let scope = state.pushScope, let snapshot = state.snapshot else { return navigation }
        if snapshotReceived {
            let newScopeOrConnection = previous.push.snapshotGeneration != current || previous.pushScope != scope
            if newScopeOrConnection {
                effects.append(.checkPushScope(scope))
            }
            let sources = snapshot.pushAvatarSources
            if newScopeOrConnection || previous.snapshot?.pushAvatarSources != sources {
                effects.append(.refreshPushAvatars(scope, sources))
            }
            if previous.push.snapshotGeneration != current || previous.snapshot?.unread.badge != snapshot.unread.badge {
                effects.append(.setPushBadge(snapshot.unread.badge))
            }
            state.push.snapshotGeneration = current
        }
        guard !state.inBackground, state.push.snapshotGeneration == current else { return navigation }

        if let destination = state.push.pendingTap {
            state.push.pendingTap = nil
            if destination.scope == scope, snapshot.contains(destination.conversation) {
                navigation = .conversation(destination.conversation)
            }
        }
        if state.sceneActive, !state.showingSettings, !state.confirmingRemoval,
            state.push.authorization?.generation != current || previous.pushScope != scope {
            state.push.authorization = .requesting(current)
            state.push.attemptedToken = nil
            effects.append(.authorizePush(generation: current))
        }
        switch event {
        case .pushAuthorization(let generation, let allowed)
            where state.push.authorization == .requesting(generation) && generation == current:
            state.push.authorization = .resolved(generation, allowed: allowed)
            if allowed {
                effects += [.setPushBadge(snapshot.unread.badge), .requestPushDeviceToken]
            }
        case .pushDeviceToken(let token) where state.push.authorization == .resolved(current, allowed: true):
            guard let token, (1...256).contains(token.count), state.push.attemptedToken != token else { break }
            state.push.attemptedToken = token
            effects.append(.uploadPush(scope, generation: current, token: token))
        default: break
        }
        return navigation
    }
}
