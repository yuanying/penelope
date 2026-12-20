import Foundation

struct TalkState: Equatable, Sendable {
    var logs: [ConversationRef: ConversationLog] = [:]
    var visibleRows: Set<String> = []
    var movement: Movement?
    var movementNotice: MovementNotice?
    var companionChanges: [String: CompanionChange] = [:]

    enum CompanionChange: Equatable, Sendable {
        case pending(together: Bool)
        case failed(CompanionFailure)
    }

    enum CompanionFailure: Equatable, Sendable { case unsupported, notAway, other }

    var snapshotRevision = 0

    mutating func appendImage(_ image: ComposerImageImport?, to ref: ConversationRef, id: String) -> ConversationLog.ImageAppend? {
        var log = logs[ref, default: ConversationLog()]
        let result = log.appendImage(image, id: id)
        if case .added = result { logs[ref] = log }
        return result
    }

    enum MovementNotice: Equatable, Sendable {
        case failed(entering: Bool, reason: String?)
        case companionsLeftOut(room: String, names: [String])
    }

    struct Movement: Equatable, Sendable {
        let request: HouseRequest
        let revision: Int
        let companions: Set<String>
    }
}

struct ConversationLog: Equatable, Sendable {
    enum Sync: Equatable, Sendable {
        case fetching(Int, before: String?, target: Int?)
        case failed(Int, before: String?, target: Int?)
        case current(Int)
    }

    struct Draft: Equatable, Sendable {
        var text = ""
        var to: [String] = []
        var images: [DraftImage] = []

        var textForSending: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    }

    struct Send: Equatable, Sendable {
        let id: Int
        let draft: Draft
        let generation: Int
        let imageSize: ComposerImageSize
        var preparingImages: Bool
    }

    struct FailedSend: Equatable, Sendable, Identifiable {
        let id: Int
        let draft: Draft
        let imageSize: ComposerImageSize
        let reason: String?
        let uncertain: Bool
        let imagesTooLarge: Bool
        var imageProblem: ComposerImageImport.Problem?
        var expanded = false

        var canRetry: Bool { !imagesTooLarge && imageProblem == nil }
    }

    var rows: [String: HouseConversationEvent] = [:]
    var earlyReactions: [String: HouseReactionUpdate] = [:]
    var reactionEdits: [String: ReactionEdits] = [:]
    var through: Int?
    var sync: Sync?
    var before: String?
    var older: String?
    var olderFailed = false
    var submittedRead: String?
    var failedRead: String?
    var acknowledgedRead: Int?
    var draft = Draft()
    var importingImages: UUID?
    var excessImages = false
    var imageProblems: [ComposerImageImport.Problem] = []
    var nextSendID = 0
    var scrollToEndRevision = 0
    var sending: Send?
    var sendFailures: [FailedSend] = []
    var undelivered: [String: [String]] = [:]

    var canRestoreFailedSend: Bool { draft == Draft() && importingImages == nil && sending == nil }

    enum ImageAppend {
        case added, full, rejected(ComposerImageImport.Problem)
    }

    mutating func appendImage(_ image: ComposerImageImport?, id: String) -> ImageAppend? {
        guard draft.images.count < ComposerImageImport.maximumCount else { return .full }
        guard let image else { return nil }
        switch image.attachment(id: id) {
        case .success(let attachment):
            draft.images.append(attachment)
            return .added
        case .failure(let problem):
            return .rejected(problem)
        }
    }

    mutating func merge(_ event: HouseConversationEvent, scrollForSpeechBy owner: String? = nil, fromHistory: Bool = false) {
        let previous = rows[event.id]
        if previous == nil, event.kind == .speech, event.actor.kind == .person, event.actor.id == owner {
            scrollToEndRevision += 1
        }
        var row = event
        if event.deliveryStatus == .pending, let previous, let delivery = previous.deliveryStatus, delivery != .pending {
            row = previous
        }
        if row.kind == .speech {
            row.reactions = previous?.reactions
            row.reactionVersion = previous?.reactionVersion
            if let groups = event.reactions, let version = event.reactionVersion {
                row.mergeReactions(groups, version: version)
            } else if fromHistory, row.reactionVersion == nil {
                row.reactions = nil
            }
            if let early = earlyReactions.removeValue(forKey: row.id), early.seq == row.seq {
                row.mergeReactions(early.reactions, version: early.reactionVersion)
            }
        }
        rows[event.id] = row
        if let version = row.reactionVersion, version != previous?.reactionVersion { settleEchoes(for: row) }
    }
}

extension HouseSnapshot {
    var mine: Room? {
        rooms.first { $0.occupants.contains { $0.kind == .person && $0.id == you.id } }
    }

    var residents: [Resident] { rooms.flatMap(\.occupants) + away + [you] }

    func dmAgent(_ peer: Direct) -> Resident? {
        if let agent = peer.agent, agent.id == peer.agentId, agent.kind == .agent { return agent }
        return residents.first { $0.kind == .agent && $0.id == peer.agentId }
    }

    var companions: [Resident] {
        let ids = Set(locationSharing?.outing?.companions ?? [])
        return away.filter { $0.kind == .agent && ids.contains($0.id) }
    }

    var outingOpen: Bool {
        contains(.outing) && outingChat?.open == true && mine == nil && !companions.isEmpty
    }

    func contains(_ ref: ConversationRef) -> Bool {
        switch ref {
        case .room(let id): rooms.contains { $0.id == id }
        case .dm(let id): direct.contains { $0.agentId == id }
        case .outing: outingChat?.ownerId == you.id
        }
    }

    func permitsSpeech(in ref: ConversationRef) -> Bool {
        switch ref {
        case .room(let id): mine?.id == id
        case .dm(let id):
            direct.contains {
                // compat(until: v0.50.0): Houses without direct.resident refuse DMs during outings.
                $0.agentId == id && $0.send == .ready && $0.paused != true && ($0.resident != nil || $0.outing != true)
            }
        case .outing: outingOpen
        }
    }

    func permitsReactionChanges(in ref: ConversationRef) -> Bool {
        if case .room = ref { return permitsSpeech(in: ref) }
        return true
    }

    func recipients(in ref: ConversationRef) -> [Resident] {
        switch ref {
        case .room(let id): rooms.first { $0.id == id }?.occupants.filter { $0.ref != you.ref } ?? []
        case .dm: []
        case .outing: outingOpen ? companions : []
        }
    }

    func contains(_ event: HouseConversationEvent) -> Bool {
        guard let ref = event.conversation, contains(ref) else { return false }
        return ref != .outing || event.outing?.ownerId == you.id
    }

    func bothAway(with id: String) -> Bool {
        away.contains { $0.ref == you.ref } && away.contains { $0.kind == .agent && $0.id == id }
    }

    func permitsCompanionChange(_ id: String, together: Bool) -> Bool {
        guard locationSharing != nil, let peer = direct.first(where: { $0.agentId == id }),
            together != (peer.outing == true) else { return false }
        return !together || (peer.send == .ready && bothAway(with: id))
    }
}

extension AppState {
    var connection: String? {
        guard case .online(let key) = link, case .connected = session else { return nil }
        return key
    }
}
