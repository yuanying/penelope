import Foundation

public struct HouseSnapshot: Decodable, Equatable, Sendable {
    public var name: String
    public var you: Resident
    public var rooms: [Room]
    public var away: [Resident]
    public var direct: [Direct]
    public var unread: Unread
    public var locationSharing: HouseLocationSharing?
    public var outingChat: OutingChat?

    public struct OutingChat: Decodable, Equatable, Sendable {
        public let ownerId: String
        public var open: Bool

        public init(ownerId: String, open: Bool) {
            self.ownerId = ownerId
            self.open = open
        }
    }

    public struct Room: Decodable, Equatable, Sendable {
        public var id: String
        public var name: String
        public struct Edit: Decodable, Equatable, Sendable {
            public let author: Resident
            public let writtenAt: String

            public init(author: Resident, writtenAt: String) {
                self.author = author
                self.writtenAt = writtenAt
            }
        }

        public var description: String
        public var descriptionEdit: Edit?
        public var canResetDescription: Bool?
        public var capacity: Int?
        public var occupants: [Resident]
        public var lastSpeech: SpeechPreview?
    }

    public struct OutfitRef: Decodable, Equatable, Sendable {
        public let id: String
        public let name: String
    }

    public struct Outfit: Decodable, Equatable, Sendable {
        public let id: String
        public let name: String
        public let changedAt: String
        public let sample: String?
    }

    public struct Resident: Decodable, Equatable, Sendable {
        public enum Kind: String, Decodable, Sendable { case person, agent }

        public var id: String
        public var name: String
        public var kind: Kind
        public var connected: Bool?
        public var status: Status?
        public var personStatus: HousePersonStatus?
        public var avatarUrl: String?
        public var avatarUrls: [String: String]?
        public var personalUrl: String?
        public var expression: String?
        public var outfit: Outfit?
    }

    public struct Status: Decodable, Equatable, Sendable {
        public var sleep: Sleep
        public var activity: String?
        public var mood: String?
        public var moodFace: String?
        public var sleepiness: Double?
    }

    public struct Sleep: Decodable, Equatable, Sendable {
        public enum State: String, Decodable, Sendable {
            case awake, asleep
            case fallingAsleep = "falling_asleep"
        }

        public var state: State
        public var wakeAt: String?

        public init(state: State, wakeAt: String? = nil) {
            self.state = state
            self.wakeAt = wakeAt
        }
    }

    public struct SpeechPreview: Decodable, Equatable, Sendable {
        public var actor: Resident
        public var text: String
    }

    public struct Direct: Decodable, Equatable, Sendable {
        public enum Availability: String, Decodable, Sendable {
            case ready
            case unsupported = "deployment-unsupported"

            public init(from decoder: Decoder) throws {
                let raw = try decoder.singleValueContainer().decode(String.self)
                self = Self(rawValue: raw) ?? .unsupported
            }
        }

        public var agentId: String
        public var sleeping: Bool
        public var sleep: Sleep?
        public var send: Availability
        public var connected: Bool
        public var activity: String?
        public var outing: Bool?
        public var resident: Bool
        public var paused: Bool
        public var agent: Resident?
    }

    public struct Unread: Decodable, Equatable, Sendable {
        public var rooms: [String: Int]
        public var dms: [String: Int]
        public var badge: Int
        public var outing: Int?
    }

    public static func decode(_ data: Data) throws -> Self {
        try decoder().decode(Self.self, from: data)
    }

    static func decoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        decoder.dateDecodingStrategy = .custom { decoder in
            let value = try decoder.singleValueContainer().decode(String.self)
            let fractional = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
            if let date = try? fractional.parse(value) { return date }
            return try Date.ISO8601FormatStyle().parse(value)
        }
        return decoder
    }
}

public enum HouseStreamMessage: Equatable, Sendable {
    case ready(connection: String, house: HouseSnapshot)
    case house(HouseSnapshot)
    case approvals
    case widgets(String)
    case conversation(HouseConversationEvent)
    case reaction(HouseReactionUpdate)
    case camera(HouseCamera)

    public enum Reception: Sendable {
        case ignored
        case malformed
        case message(HouseStreamMessage)
    }

    public static func receive(_ event: ServerSentEvent) -> Reception {
        let data = Data(event.data.utf8)
        let message: Self?
        switch event.event {
        case "ready":
            struct Ready: Decodable { var connection: String; var house: HouseSnapshot }
            guard let ready = try? HouseSnapshot.decoder().decode(Ready.self, from: data) else { return .malformed }
            message = .ready(connection: ready.connection, house: ready.house)
        case "house":
            message = (try? HouseSnapshot.decode(data)).map(Self.house)
        case "widgets":
            struct Change: Decodable { let roomId: String }
            message = (try? HouseSnapshot.decoder().decode(Change.self, from: data)).map { .widgets($0.roomId) }
        case "approvals":
            message = .approvals
        case "camera":
            message = (try? HouseCamera.decode(data)).map(Self.camera)
        case "reaction":
            message = (try? HouseSnapshot.decoder().decode(HouseReactionUpdate.self, from: data)).map(Self.reaction)
        case "room", "dm", "outing":
            guard let row = try? HouseSnapshot.decoder().decode(HouseConversationEvent.self, from: data) else { return .malformed }
            switch (event.event, row.conversation) {
            case ("room", .room), ("dm", .dm), ("outing", .outing): message = .conversation(row)
            default: return .malformed
            }
        default:
            return .ignored
        }
        return message.map(Reception.message) ?? .malformed
    }

    public static func decode(_ event: ServerSentEvent) -> Self? {
        if case .message(let message) = receive(event) { return message }
        return nil
    }
}
