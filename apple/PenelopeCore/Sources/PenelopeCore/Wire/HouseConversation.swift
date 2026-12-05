import Foundation

public enum ConversationRef: Hashable, Sendable, Codable {
    case room(String)
    case dm(String)
    case outing

    public var path: [String] {
        switch self {
        case .room(let id): ["api", "rooms", id]
        case .dm(let id): ["api", "dms", id]
        case .outing: ["api", "outing"]
        }
    }

    private enum CodingKeys: String, CodingKey { case kind, roomId = "room_id", agentId = "agent_id" }

    public init(from decoder: Decoder) throws {
        enum Key: String, CodingKey { case kind, roomId, agentId }
        let values = try decoder.container(keyedBy: Key.self)
        switch try values.decode(String.self, forKey: .kind) {
        case "room": self = .room(try values.decode(String.self, forKey: .roomId))
        case "dm": self = .dm(try values.decode(String.self, forKey: .agentId))
        case "outing": self = .outing
        default: throw DecodingError.dataCorruptedError(forKey: .kind, in: values, debugDescription: "Unknown conversation")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .room(let id):
            try values.encode("room", forKey: .kind)
            try values.encode(id, forKey: .roomId)
        case .dm(let id):
            try values.encode("dm", forKey: .kind)
            try values.encode(id, forKey: .agentId)
        case .outing:
            try values.encode("outing", forKey: .kind)
        }
    }
}

public struct HouseConversationEvent: Decodable, Equatable, Sendable {
    public struct Room: Decodable, Equatable, Sendable { let id: String }
    public struct Direct: Decodable, Equatable, Sendable { let agentId: String }
    public struct Attachment: Decodable, Equatable, Sendable { let id: String; let name: String }
    public struct Outing: Decodable, Equatable, Sendable { public let ownerId: String }
    public enum Kind: String, Decodable, Sendable {
        case speech, enter, leave, join, outfit
        case returned = "return"
    }
    public enum Delivery: String, Decodable, Sendable { case pending, delivered, expired }

    public let id: String
    let seq: Int
    let kind: Kind
    let actor: HouseSnapshot.Resident
    let occurredAt: String
    let room: Room?
    let dm: Direct?
    public let outing: Outing?
    let text: String?
    let expression: String?
    let to: [String]?
    let images: [Attachment]?
    let deliveryStatus: Delivery?
    let outfit: HouseSnapshot.OutfitRef?
    var reactions: [HouseReactionGroup]?
    var reactionVersion: Int?

    var conversation: ConversationRef? {
        switch (room, dm, outing, kind) {
        case (.some(let room), nil, nil, .speech), (.some(let room), nil, nil, .enter), (.some(let room), nil, nil, .leave):
            .room(room.id)
        case (.some(let room), nil, nil, .outfit): .room(room.id)
        case (nil, .some(let dm), nil, .speech), (nil, .some(let dm), nil, .outfit): .dm(dm.agentId)
        case (nil, nil, .some, .speech), (nil, nil, .some, .join), (nil, nil, .some, .leave), (nil, nil, .some, .returned):
            .outing
        case (nil, nil, .some, .outfit): .outing
        default: nil
        }
    }
}

public struct HouseHistory: Decodable, Equatable, Sendable {
    let events: [HouseConversationEvent]
    let before: String?

    public static func decode(_ data: Data) throws -> Self {
        try HouseSnapshot.decoder().decode(Self.self, from: data)
    }
}

public struct HouseSpeechResult: Decodable, Equatable, Sendable {
    let id: String
    let notDelivered: [HouseSnapshot.Resident]

    public static func decode(_ data: Data) throws -> Self {
        try HouseSnapshot.decoder().decode(Self.self, from: data)
    }
}

public enum HouseMedia: Hashable, Sendable {
    case attachment(String)
    case avatar(URL)
    case sample(agent: String, digest: String)
}

public struct HouseImageUpload: Encodable, Equatable, Sendable {
    public let name: String
    public let data: Data

    public init(name: String, data: Data) {
        self.name = name
        self.data = data
    }
}

public enum HouseRequest: Equatable, Sendable {
    case history(ConversationRef, before: String?)
    case enter(String, connection: String)
    case leave(connection: String)
    case say(ConversationRef, connection: String, text: String, to: [String], images: [HouseImageUpload] = [])
    case read(ConversationRef, through: String)
    case reaction(ConversationRef, String, String, adding: Bool)
    case view(ConversationRef?, connection: String)
    case media(HouseMedia)
    case locationReads, locationPresence
    case companion(String, together: Bool)
    case personStatus(HousePersonStatusChange, attempt: Int)
    case wake(String, wakeAt: String, attempt: Int)
    case cameraView(CameraViewRequest, connection: String)
    case cameraShot(CameraShotNotice)
    case cameraDiscard(String, CameraFraming)
    case cameraRetry(String)
    case cameraImage(String)

    var connection: String? {
        switch self {
        case .enter(_, let key), .leave(let key), .say(_, let key, _, _, _), .view(_, let key), .cameraView(_, let key): key
        default: nil
        }
    }

    public var json: Data? {
        let encoder = JSONEncoder()
        switch self {
        case .say(_, _, let text, let to, let images):
            struct Speech: Encodable { let text: String; let to: [String]?; let images: [HouseImageUpload]? }
            // Escaping Base64 slashes can grow four 10 MiB images past the 54 MiB body limit.
            encoder.outputFormatting = .withoutEscapingSlashes
            return try? encoder.encode(Speech(text: text, to: to.isEmpty ? nil : to, images: images.isEmpty ? nil : images))
        case .read(_, let through):
            return try? encoder.encode(["through": through])
        case .cameraView(let request, _): return try? encoder.encode(request)
        case .cameraShot(let shot): return try? shot.encodeRequest()
        case .personStatus(let change, _): return try? encoder.encode(change)
        case .wake(_, let wakeAt, _):
            return try? encoder.encode(["wake_at": wakeAt])
        case .view(let ref, _):
            struct View: Encodable {
                let conversation: ConversationRef?
                enum CodingKeys: String, CodingKey { case conversation }
                func encode(to encoder: Encoder) throws {
                    var values = encoder.container(keyedBy: CodingKeys.self)
                    try values.encode(conversation, forKey: .conversation)
                }
            }
            return try? encoder.encode(View(conversation: ref))
        default: return nil
        }
    }
}

public enum HouseRequestResult: Equatable, Sendable {
    case history(HouseHistory)
    case entered(HouseSnapshot)
    case sent(HouseSpeechResult)
    case media(Data)
    case locationReads(HouseLocationReads)
    case locationPresence(HouseSnapshot)
    case personStatus(HousePersonStatus)
    case wakeAccepted(expiresAt: Date)
    case materials(HouseCamera)
    case done
    case failed(status: Int?, reason: String?)
}

public enum WebLink {
    public static func url(_ text: String?) -> URL? {
        guard let text, let url = URL(string: text), let scheme = url.scheme?.lowercased(),
            scheme == "https" || scheme == "http", url.host?.isEmpty == false,
            url.user == nil, url.password == nil
        else { return nil }
        return url
    }
}
