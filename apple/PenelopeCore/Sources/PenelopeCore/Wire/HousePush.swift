import Foundation

public struct HousePushPayload: Decodable, Equatable, Sendable {
    public let messageId: String
    public enum Kind: String, Decodable, Sendable { case speech, approval }
    public let kind: Kind
    public let e: Envelope

    public struct Envelope: Decodable, Equatable, Sendable {
        public let v: Int
        public let epk: Data
        public let nonce: Data
        public let ct: Data
    }

    public static func decode(_ data: Data) -> Self? {
        guard let payload = try? JSONDecoder().decode(Self.self, from: data),
            !payload.messageId.isEmpty, payload.e.v == 1,
            payload.e.epk.count == 65, payload.e.epk.first == 4,
            payload.e.nonce.count == 12, payload.e.ct.count > 16
        else { return nil }
        return payload
    }
}

public struct HousePushScope: Codable, Equatable, Sendable {
    public let origin: URL
    public let recipientID: String

    public init(origin: URL, recipientID: String) {
        self.origin = origin
        self.recipientID = recipientID
    }
}

public struct HousePushDestination: Equatable, Sendable {
    public let scope: HousePushScope
    public enum Target: Equatable, Sendable {
        case conversation(ConversationRef)
        case approvals
    }
    public let target: Target

    public var conversation: ConversationRef? {
        if case .conversation(let ref) = target { return ref }
        return nil
    }

    public init(scope: HousePushScope, target: Target) {
        self.scope = scope
        self.target = target
    }

    public init(scope: HousePushScope, conversation: ConversationRef) {
        self.init(scope: scope, target: .conversation(conversation))
    }
}

public struct HousePushCommunication: Equatable, Sendable {
    public enum Conversation: Equatable, Sendable {
        case room(id: String, name: String)
        case direct(peerID: String)
        case outing

        var ref: ConversationRef {
            switch self {
            case .room(let id, _): .room(id)
            case .direct(let id): .dm(id)
            case .outing: .outing
            }
        }

        public var groupName: String? {
            switch self {
            case .room(_, let name): name
            case .outing: "外出先"
            case .direct: nil
            }
        }
    }

    public let speakerID: String
    public let speakerName: String
    public let expression: String?
    public let conversation: Conversation

    public var avatarCandidates: [HousePushAvatar] {
        let expressions: [String?] = if let expression, expression != "neutral" {
            [expression, "neutral", nil]
        } else {
            ["neutral", nil]
        }
        return expressions.map { .init(speakerID: speakerID, expression: $0) }
    }
}

public struct HousePushPreview: Equatable, Sendable {
    public let destination: HousePushDestination
    public let title: String
    public let body: String?
    public let communication: HousePushCommunication?

    public static func decode(_ data: Data, for scope: HousePushScope, kind: HousePushPayload.Kind = .speech) -> Self? {
        if kind == .approval {
            struct Approval: Decodable {
                let origin: String
                let recipientId: String
                let count: Int
                let agent: String
                let source: String
                let expiresAt: Date
            }
            guard let notice = try? HouseSnapshot.decoder().decode(Approval.self, from: data),
                notice.origin == scope.origin.absoluteString, notice.recipientId == scope.recipientID,
                notice.count > 0, !notice.agent.isEmpty, !notice.source.isEmpty else { return nil }
            let deadline = notice.expiresAt.formatted(date: .numeric, time: .shortened)
            return Self(destination: .init(scope: scope, target: .approvals), title: "承認待ち \(notice.count) 件",
                body: "\(notice.agent)・\(notice.source)　回答期限 \(deadline)", communication: nil)
        }
        guard let wire = try? JSONDecoder().decode(Wire.self, from: data),
            wire.origin == scope.origin.absoluteString, wire.recipient_id == scope.recipientID,
            !wire.speaker.isEmpty
        else { return nil }
        let conversation: HousePushCommunication.Conversation
        switch wire.conversation.kind {
        case "room":
            guard let id = wire.conversation.room_id, !id.isEmpty,
                let name = wire.conversation.room_name, !name.isEmpty else { return nil }
            conversation = .room(id: id, name: name)
        case "dm":
            guard let id = wire.conversation.agent_id, !id.isEmpty else { return nil }
            conversation = .direct(peerID: id)
        case "outing":
            conversation = .outing
        default:
            return nil
        }
        let body: String?
        if !wire.text.isEmpty { body = wire.text }
        else if let images = wire.images, images > 0 { body = "画像 \(images) 枚" }
        else { body = nil }
        let title = conversation.groupName.map { "\(wire.speaker)・\($0)" } ?? wire.speaker
        let communication = wire.speaker_id.flatMap { id in
            id.isEmpty ? nil : HousePushCommunication(
                speakerID: id, speakerName: wire.speaker, expression: wire.expression, conversation: conversation)
        }
        return Self(
            destination: .init(scope: scope, conversation: conversation.ref),
            title: title, body: body, communication: communication)
    }

    private struct Wire: Decodable {
        struct Conversation: Decodable {
            let kind: String
            let room_id: String?
            let room_name: String?
            let agent_id: String?
        }
        let origin: String
        let recipient_id: String
        let speaker_id: String?
        let speaker: String
        let expression: String?
        let text: String
        let images: Int?
        let conversation: Conversation
    }
}

public enum HousePushEnvironment: String, Encodable, Sendable {
    case sandbox, production
}

public struct HousePushRegistration: Encodable, Equatable, Sendable {
    public let deviceToken: String
    public let environment: HousePushEnvironment
    public let publicKey: Data

    public init(deviceToken: Data, environment: HousePushEnvironment, publicKey: Data) {
        self.deviceToken = deviceToken.map { String(format: "%02x", $0) }.joined()
        self.environment = environment
        self.publicKey = publicKey
    }

    public func encode() throws -> Data {
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        return try encoder.encode(self)
    }
}
