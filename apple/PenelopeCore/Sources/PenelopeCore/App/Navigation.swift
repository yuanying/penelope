import Foundation

public enum AppTab: Hashable, Sendable {
    case home, approvals, dm, me
}

struct Navigation: Equatable, Sendable {
    private(set) var tab: AppTab = .home
    private(set) var retained: [AppTab: ConversationRef] = [:]
    var selected: ConversationRef? { retained[tab] }
    var profile: ResidentRef?
    var showingResidents = false
    enum DescriptionReset: Equatable, Sendable { case idle, confirming, failed }
    var descriptionReset = DescriptionReset.idle
    var pendingDescriptionResets: [DescriptionResetTarget: Int] = [:]
    var imageShown: String?
    var reactionSheet: ReactionSheet?
    var widgetSheet: RoomWidgetSheet?
    var pendingResidentWidget: String?
    var pendingPushTap: HousePushDestination?
    var showingApprovals: Bool { tab == .approvals }
    var showingSettings = false
    var confirmingRemoval = false
    var removalNotice: ForgetResult?

    mutating func show(_ ref: ConversationRef?) {
        if case .dm = ref { select(.dm) }
        else { select(.home) }
        retained[tab] = ref
    }

    mutating func reconcile(with home: HouseSnapshot?, returnedTo room: HouseSnapshot.Room?) {
        let oldConversation = selected
        if retained[.home] == .outing, let room { retained[.home] = .room(room.id) }
        for (tab, ref) in retained where home?.contains(ref) != true { retained[tab] = nil }
        if tab == .dm, home?.direct.isEmpty != false { select(.home) }
        else if oldConversation != selected { select(tab) }
    }

    mutating func select(_ destination: AppTab, reset: Bool = false) {
        if reset { retained[destination] = nil }
        tab = destination
        profile = nil
        showingResidents = false
        imageShown = nil
        reactionSheet = nil
        widgetSheet = nil
    }
}

struct NavigationDecision {
    enum Camera: Equatable { case keep, closeBeforeAction, closeAfterAction }

    var camera: Camera = .keep
    var allowsPushPermission = true
    var approvalTab: ApprovalEvent.Tab?
    var movement: HouseRequest?
    var reaction: ReactionIntent?
}

extension AppReduction {
    mutating func reduceNavigation() {
        // Reconcile the widget sheet after every navigation decision, including session loss.
        defer {
            reduceDescriptionReset()
            reduceRoomWidgets()
        }
        switch event {
        case .settingsOpened: state.navigation.showingSettings = true
        case .settingsClosed: state.navigation.showingSettings = false
        case .houseChecked(let origin, .available) where previous.session == .checking(origin):
            state.navigation.showingSettings = false
        case .removeRequested:
            switch state.session {
            case .connected, .needsLogin: state.navigation.confirmingRemoval = true
            default: break
            }
        case .removeCancelled: state.navigation.confirmingRemoval = false
        case .removeConfirmed where previous.session.origin != nil: state.navigation.confirmingRemoval = false
        case .houseForgotten(let result):
            if case .removing = previous.session {
                state.navigation.removalNotice = result == .revoked ? nil : result
                if result != .localDeletionFailed { state.navigation.showingSettings = false }
            }
        case .noticeDismissed: state.navigation.removalNotice = nil
        default: break
        }

        let tappedPush: Bool
        if case .pushInspected(let destination, .tap) = event {
            tappedPush = true
            state.navigation.showingSettings = false
            state.navigation.confirmingRemoval = false
            state.navigation.pendingPushTap = destination?.scope.origin == state.session.origin ? destination : nil
        } else {
            tappedPush = false
            if case .connectionEnded(previous.generation, _) = event, !previous.inBackground {
                state.navigation.pendingPushTap = nil
            }
        }
        navigationDecision.allowsPushPermission = !state.navigation.showingSettings && !state.navigation.confirmingRemoval
        if tappedPush || state.navigation.showingSettings {
            navigationDecision.camera = .closeBeforeAction
        } else if let camera = state.camera.session {
            // Preserve the next-event reconciliation for non-push routes, including the SSE return from an outing.
            let presented = camera.profileResident.map { state.navigation.profile?.id == $0 }
                ?? (state.navigation.selected == camera.conversation)
            if !presented || state.snapshot?.contains(camera.conversation) != true {
                navigationDecision.camera = .closeAfterAction
            }
        }

        guard case .connected = state.session else {
            let old = state.navigation
            state.navigation = Navigation(showingSettings: old.showingSettings,
                confirmingRemoval: old.confirmingRemoval, removalNotice: old.removalNotice)
            return
        }
        let home = snapshotAfterMovement
        state.navigation.reconcile(with: home, returnedTo: previous.snapshot?.mine == nil ? home?.mine : nil)
        let movement = talkIsRestarting || finishedMovement != nil ? nil : state.talk.movement
        switch event {
        case .tabSelected(let tab) where tab == .home || tab == .dm:
            if tab == .dm && home?.direct.isEmpty != false { break }
            state.navigation.pendingResidentWidget = nil
            state.navigation.select(tab, reset: state.navigation.tab == tab)
        case .conversationOpened(let ref):
            state.navigation.pendingResidentWidget = nil
            if home?.contains(ref) == true { state.navigation.show(ref) }
        case .conversationClosed(let ref) where state.navigation.selected == ref:
            state.navigation.pendingResidentWidget = nil
            state.navigation.select(state.navigation.tab, reset: true)
        case .settingsOpened:
            state.navigation.pendingResidentWidget = nil
            state.navigation.profile = nil
            state.navigation.reactionSheet = nil
        case .movedToBackground:
            state.navigation.pendingResidentWidget = nil
            state.navigation.reactionSheet = nil
        case .roomResidents(let shown):
            state.navigation.showingResidents = shown
            if !shown { state.navigation.profile = nil }
        case .tabSelected(.me):
            state.navigation.pendingResidentWidget = nil
            if home != nil { state.navigation.select(.me) }
        case .profileOpened(let resident):
            if home?.profileResident(resident) != nil { state.navigation.profile = resident }
        case .profileClosed(let resident) where state.navigation.profile == resident:
            state.navigation.profile = nil
        case .enterRoom(let id):
            state.navigation.pendingResidentWidget = nil
            if let key = state.connection, movement == nil,
                let room = home?.rooms.first(where: { $0.id == id }), home?.mine?.id != id, room.hasSpace {
                state.navigation.show(.room(id))
                navigationDecision.movement = .enter(id, connection: key)
            }
        case .leaveRoom(let id):
            state.navigation.pendingResidentWidget = nil
            if let key = state.connection, movement == nil, home?.mine?.id == id {
                state.navigation.show(nil)
                navigationDecision.movement = .leave(connection: key)
            }
        case .residentWidgetOpened(let id):
            state.navigation.pendingResidentWidget = id
        case .showImage(let id):
            state.navigation.imageShown = id
        case .openWebLink(let url):
            if WebLink.url(url.absoluteString) != nil { effects.append(.openWebLink(url)) }
        case .toggleReaction(let ref, let id, let emoji):
            toggleReaction(ref, id: id, emoji: emoji)
        case .retryReaction(let ref, let id):
            if let retry = state.talk.logs[ref]?.reactionEdits[id]?.failure?.retry {
                toggleReaction(ref, id: id, emoji: retry.emoji, wanted: retry.adding)
            }
        case .reactionPickerOpened(let ref, let id):
            if state.navigation.selected == ref, state.canChangeReaction(ref, id: id) {
                state.navigation.reactionSheet = .picker(id: id, query: "")
            }
        case .reactionPeopleOpened(let ref, let id, let emoji):
            if state.navigation.selected == ref, state.talk.logs[ref]?.rows[id]?.kind == .speech {
                state.navigation.reactionSheet = .people(id: id, emoji: emoji)
            }
        case .reactionQueryChanged(let query):
            if case .picker(let id, _) = state.navigation.reactionSheet {
                state.navigation.reactionSheet = .picker(id: id, query: query)
            }
        case .reactionSheetClosed:
            state.navigation.reactionSheet = nil
        default: break
        }

        var approvalTab: ApprovalEvent.Tab?
        switch event {
        case .approval(.open), .tabSelected(.approvals):
            guard !state.navigation.showingApprovals else { break }
            approvalTab = state.approvals.list?.pending.isEmpty == true ? .history : .pending
        default: break
        }
        var pushTarget: ConversationRef?
        if !state.inBackground, state.snapshotGeneration == state.generation,
            let scope = state.pushScope, let destination = state.navigation.pendingPushTap {
            state.navigation.pendingPushTap = nil
            if destination.scope == scope {
                switch destination.target {
                case .conversation(let ref):
                    if home?.contains(ref) == true { pushTarget = ref }
                case .approvals:
                    if state.approvals.loadedGeneration == state.generation { approvalTab = .pending }
                    else if !state.approvals.failed { state.navigation.pendingPushTap = destination }
                }
            }
        }
        if state.navigation.showingApprovals, state.approvals.list?.enabled != true {
            state.navigation.select(.home)
        }
        if let approvalTab, state.approvals.list?.enabled == true {
            state.navigation.pendingResidentWidget = nil
            state.navigation.showingSettings = false
            state.navigation.confirmingRemoval = false
            state.navigation.select(.approvals)
            navigationDecision.approvalTab = approvalTab
        } else if (tappedPush && state.navigation.pendingPushTap?.target != .approvals) || pushTarget != nil {
            state.navigation.pendingResidentWidget = nil
            state.navigation.show(pushTarget)
        } else if !state.inBackground, state.snapshotGeneration == state.generation, let home {
            openResidentWidget(in: home, canMove: movement == nil && navigationDecision.movement == nil)
        }
        if let ref = state.navigation.selected, case .picker = state.navigation.reactionSheet,
            home?.permitsReactionChanges(in: ref) != true {
            state.navigation.reactionSheet = nil
        }
        if state.navigation.selected == .outing, home?.outingOpen != true, state.navigation.showingResidents {
            state.navigation.showingResidents = false
            state.navigation.profile = nil
        }
        if let resident = state.navigation.profile, home?.profileResident(resident) == nil {
            state.navigation.profile = nil
        }
    }

    private mutating func toggleReaction(_ ref: ConversationRef, id: String, emoji: String, wanted: Bool? = nil) {
        guard let intent = state.reactionIntent(ref, id: id, emoji: emoji, wanted: wanted) else { return }
        navigationDecision.reaction = intent
        if case .picker(id, _) = state.navigation.reactionSheet { state.navigation.reactionSheet = nil }
    }

    private mutating func reduceDescriptionReset() {
        if case .requestFinished(let generation, .resetDescription(let target), _) = event {
            guard state.navigation.pendingDescriptionResets[target] == generation else { return }
            state.navigation.pendingDescriptionResets[target] = nil
        }
        guard state.navigation.showingResidents, case .room(let id) = state.navigation.selected,
            let room = snapshotAfterMovement?.rooms.first(where: { $0.id == id }),
            let target = room.descriptionResetTarget, previous.navigation.selected == .room(id),
            previous.snapshot?.rooms.first(where: { $0.id == id })?.descriptionEdit == room.descriptionEdit
        else {
            state.navigation.descriptionReset = .idle
            return
        }
        guard state.navigation.pendingDescriptionResets[target] == nil else { return }
        switch event {
        case .askDescriptionReset:
            state.navigation.descriptionReset = .confirming
        case .cancelDescriptionReset where state.navigation.descriptionReset == .confirming:
            state.navigation.descriptionReset = .idle
        case .confirmDescriptionReset(target) where state.navigation.descriptionReset == .confirming:
            state.navigation.descriptionReset = .idle
            state.navigation.pendingDescriptionResets[target] = state.generation
            request(.resetDescription(target))
        case .requestFinished(_, .resetDescription(target), let result):
            state.navigation.descriptionReset = result == .done ? .idle : .failed
        default: break
        }
    }

    private mutating func openResidentWidget(in home: HouseSnapshot, canMove: Bool) {
        guard let id = state.navigation.pendingResidentWidget else { return }
        func matches(_ resident: HouseSnapshot.Resident) -> Bool { resident.kind == .agent && resident.id == id }
        let room = home.rooms.first { $0.occupants.contains(where: matches) }
        if let room, room.id != home.mine?.id, room.hasSpace {
            guard let key = state.connection, canMove else { return }
            navigationDecision.movement = .enter(room.id, connection: key)
        }
        state.navigation.pendingResidentWidget = nil
        state.navigation.showingSettings = false
        state.navigation.confirmingRemoval = false
        if let room {
            state.navigation.show(.room(room.id))
        } else if home.away.contains(where: matches), home.contains(.dm(id)) {
            state.navigation.show(.dm(id))
        } else {
            state.navigation.show(nil)
        }
    }
}

extension HouseSnapshot.Room {
    var hasSpace: Bool { capacity.map { occupants.count < $0 } ?? true }
}

extension AppState {
    var foregroundConversation: ConversationRef? {
        guard sceneActive, !inBackground, !navigation.showingSettings, !navigation.confirmingRemoval,
            navigation.widgetSheet == nil, navigation.imageShown == nil, navigation.profile == nil,
            !navigation.showingResidents, camera.session == nil else { return nil }
        return navigation.selected
    }
}
