import Foundation

public enum PushAction: Equatable, Sendable {
    case foreground, tap
}

struct PushState: Equatable, Sendable {
    var authorization: Authorization?
    var attemptedToken: Data?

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

extension AppReduction {
    mutating func reducePush() {
        let current = state.generation
        switch event {
        case .pushReceived(let payload, let action): effects.append(.inspectPush(payload, action))
        case .pushInspected(let destination, .foreground):
            let visible = previous.foregroundConversation
            effects.append(.presentPush(
                visible == nil || destination?.scope != state.pushScope || destination?.conversation != visible))
        default: break
        }

        guard case .connected = state.session else {
            state.push = PushState()
            return
        }
        guard let scope = state.pushScope, let snapshot = state.snapshot else { return }
        if snapshotReceived {
            let newScopeOrConnection = previous.snapshotGeneration != current || previous.pushScope != scope
            if newScopeOrConnection {
                effects.append(.checkPushScope(scope))
            }
            let sources = snapshot.pushAvatarSources
            let names = snapshot.widgetResidentNames
            if newScopeOrConnection || previous.snapshot?.pushAvatarSources != sources || previous.snapshot?.widgetResidentNames != names {
                effects.append(.refreshPushAvatars(scope, sources, residentNames: names))
            }
            if previous.snapshotGeneration != current || previous.snapshot?.unread.badge != snapshot.unread.badge {
                effects.append(.setPushBadge(snapshot.unread.badge))
            }
        }
        guard !state.inBackground, state.snapshotGeneration == current else { return }

        if state.sceneActive, navigationDecision.allowsPushPermission,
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
    }
}
