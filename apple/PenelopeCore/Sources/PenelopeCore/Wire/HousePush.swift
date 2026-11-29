import Foundation

public struct HousePushPayload: Decodable, Equatable, Sendable {
    public let messageId: String
    public let kind: String
    public let e: Envelope

    public struct Envelope: Decodable, Equatable, Sendable {
        public let v: Int
        public let epk: Data
        public let nonce: Data
        public let ct: Data
    }

    public static func decode(_ data: Data) -> Self? {
        guard let payload = try? JSONDecoder().decode(Self.self, from: data),
            payload.kind == "speech", !payload.messageId.isEmpty, payload.e.v == 1,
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
    public let conversation: ConversationRef

    public init(scope: HousePushScope, conversation: ConversationRef) {
        self.scope = scope
        self.conversation = conversation
    }
}

public struct HousePushPreview: Equatable, Sendable {
    public let destination: HousePushDestination
    public let title: String
    public let body: String?

    public static func decode(_ data: Data, for scope: HousePushScope) -> Self? {
        guard let wire = try? JSONDecoder().decode(Wire.self, from: data),
            wire.origin == scope.origin.absoluteString, wire.recipient_id == scope.recipientID,
            !wire.speaker.isEmpty
        else { return nil }
        let title: String
        let conversation: ConversationRef
        switch wire.conversation.kind {
        case "room":
            guard let id = wire.conversation.room_id, !id.isEmpty,
                let name = wire.conversation.room_name, !name.isEmpty else { return nil }
            title = "\(wire.speaker)・\(name)"
            conversation = .room(id)
        case "dm":
            guard let id = wire.conversation.agent_id, !id.isEmpty else { return nil }
            title = wire.speaker
            conversation = .dm(id)
        default:
            return nil
        }
        let body: String?
        if !wire.text.isEmpty { body = wire.text }
        else if let images = wire.images, images > 0 { body = "画像 \(images) 枚" }
        else { body = nil }
        return Self(destination: .init(scope: scope, conversation: conversation), title: title, body: body)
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
        let speaker: String
        let text: String
        let images: Int?
        let conversation: Conversation
    }
}

public enum HousePushEnvironment: String, Encodable, Sendable {
    case sandbox, production
}

public struct HousePushRegistration: Encodable, Sendable {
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
