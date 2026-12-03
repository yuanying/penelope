import Foundation

public enum CameraFraming: String, CaseIterable, Decodable, Sendable { case full, knee, bust }

public struct CameraPictureRef: Codable, Hashable, Sendable {
    public let agentId: String
    public let pictureId: String

    enum CodingKeys: String, CodingKey { case agentId = "agent_id", pictureId = "picture_id" }
}

struct CameraPoseRef: Equatable, Encodable, Sendable {
    let agentId: String
    let poseId: String

    enum CodingKeys: String, CodingKey { case agentId = "agent_id", poseId = "pose_id" }
}

public struct CameraViewRequest: Equatable, Sendable, Encodable {
    public let conversation: ConversationRef?
    public let viewID: UUID
    let waiting: [CameraPoseRef]

    private enum CodingKeys: String, CodingKey { case conversation, viewID = "view_id", waiting }

    public func encode(to encoder: Encoder) throws {
        var body = encoder.container(keyedBy: CodingKeys.self)
        try body.encode(conversation, forKey: .conversation)
        if conversation != nil {
            try body.encode(viewID.uuidString.lowercased(), forKey: .viewID)
            try body.encode(waiting, forKey: .waiting)
        }
    }
}

public struct CameraShotNotice: Equatable, Codable, Sendable {
    public let id: String
    public let origin: URL
    public let owner: String
    public let pictures: [CameraPictureRef]

    public func encodeRequest() throws -> Data {
        struct Body: Encodable { let pictures: [CameraPictureRef] }
        return try JSONEncoder().encode(Body(pictures: pictures))
    }
}

public struct HouseCamera: Decodable, Equatable, Sendable {
    public let conversation: ConversationRef
    public let viewId: UUID
    public let generation: Int
    public let checkedAt: Date
    public let validUntil: Date
    public let residents: [Resident]

    public struct Resident: Decodable, Equatable, Sendable {
        public let id: String
        public let name: String
        public let statusValidUntil: Date
        public let stand: Stand?
    }

    public struct Stand: Decodable, Equatable, Sendable {
        let outfit: HouseSnapshot.Outfit
        let face: String
        let pictures: [Picture]
        let namedPoses: [NamedPose]
        let drawing: Drawing
    }

    public struct Picture: Decodable, Equatable, Sendable {
        let id: String
        let pose: HouseSnapshot.OutfitRef
        let used: Bool
        let fullOnly: Bool
        let images: [String: Image]

        func image(_ framing: CameraFraming) -> Image? { images[framing.rawValue] }
    }

    struct Image: Decodable, Equatable, Sendable {
        let id: String
        let width: Int
        let height: Int

        var aspect: Double { Double(max(1, width)) / Double(max(1, height)) }
    }

    struct NamedPose: Decodable, Equatable, Sendable {
        let pose: HouseSnapshot.OutfitRef
        let fullOnly: Bool
        let sample: String?
        let picture: Picture?
        let drawing: Drawing
    }

    struct Drawing: Decodable, Equatable, Sendable {
        enum State: String, Decodable, Sendable {
            case idle, queued, drawing, failed, unavailable
            case stockFull = "stock-full"
        }
        let state: State
        let etaSeconds: Int?
    }

    public static func decode(_ data: Data) throws -> Self {
        try decoder().decode(Self.self, from: data)
    }

    static func decoder() -> JSONDecoder {
        let decoder = HouseSnapshot.decoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let value = try decoder.singleValueContainer()
            let string = try value.decode(String.self)
            let format = ISO8601DateFormatter()
            format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let date = format.date(from: string) { return date }
            format.formatOptions = [.withInternetDateTime]
            if let date = format.date(from: string) { return date }
            throw DecodingError.dataCorruptedError(in: value, debugDescription: "Invalid house timestamp")
        }
        return decoder
    }
}
