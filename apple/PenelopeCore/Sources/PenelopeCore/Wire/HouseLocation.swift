import Foundation

public struct HouseLocationSender: Codable, Equatable, Sendable {
    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

public struct HouseLocationSharing: Decodable, Equatable, Sendable {
    public var sender: HouseLocationSender?
    public var isSender: Bool?
    public var outing: Outing?

    public struct Outing: Decodable, Equatable, Sendable {
        public var location: Place?
        public var companions: [String]?
    }

    public struct Place: Decodable, Equatable, Sendable {
        public let place: String
        public let measuredAt: String

        public init(place: String, measuredAt: String) {
            self.place = place
            self.measuredAt = measuredAt
        }
    }
}

public struct LocationFix: Equatable, Sendable {
    public let latitude: Double
    public let longitude: Double
    public let accuracyM: Double
    public let measuredAt: Date

    public init(latitude: Double, longitude: Double, accuracyM: Double, measuredAt: Date) {
        self.latitude = latitude
        self.longitude = longitude
        self.accuracyM = accuracyM
        self.measuredAt = measuredAt
    }
}

public struct HouseLocationUpload: Encodable, Equatable, Sendable {
    public let place: String
    public let fix: LocationFix

    public init(place: String, fix: LocationFix) {
        self.place = place
        self.fix = fix
    }

    enum CodingKeys: String, CodingKey {
        case place, latitude, longitude, accuracyM = "accuracy_m", measuredAt = "measured_at"
    }

    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(place, forKey: .place)
        try values.encode(fix.latitude, forKey: .latitude)
        try values.encode(fix.longitude, forKey: .longitude)
        try values.encode(fix.accuracyM, forKey: .accuracyM)
        try values.encode(fix.measuredAt.ISO8601Format(Date.ISO8601FormatStyle(includingFractionalSeconds: true)), forKey: .measuredAt)
    }
}

public enum HouseLocationUploadResult: Equatable, Sendable {
    public enum Outcome: String, Decodable, Sendable {
        case stored, stale, inRoom = "in-room"
    }

    case accepted(Outcome)
    case notSender(HouseLocationSender?)
    case unauthorized, failed

    public static func decode(status: Int, body: Data) -> Self {
        let decoder = HouseSnapshot.decoder()
        switch status {
        case 200:
            struct Response: Decodable { let kind: Outcome }
            return (try? decoder.decode(Response.self, from: body)).map { .accepted($0.kind) } ?? .failed
        case 409:
            struct Conflict: Decodable { let error: String; let sender: HouseLocationSender? }
            guard let response = try? decoder.decode(Conflict.self, from: body), response.error == "not-location-sender"
            else { return .failed }
            return .notSender(response.sender)
        case 401: return .unauthorized
        default: return .failed
        }
    }
}

public enum LocationSenderResult: Equatable, Sendable {
    case selected(HouseLocationSender), removed, unauthorized, failed
}

public struct HouseLocationReads: Decodable, Equatable, Sendable {
    public struct Read: Decodable, Equatable, Sendable {
        public let agent: HouseSnapshot.Resident
        public let requestedAt: String
    }

    public let reads: [Read]

    public static func decode(_ data: Data) throws -> Self {
        try HouseSnapshot.decoder().decode(Self.self, from: data)
    }
}
