import Foundation

public struct HouseWakeAccepted: Decodable, Sendable {
    public let expiresAt: Date

    public static func decode(_ data: Data) throws -> Self {
        let decoder = HouseSnapshot.decoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let value = try decoder.singleValueContainer().decode(String.self)
            let fractional = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
            if let date = try? fractional.parse(value) { return date }
            return try Date.ISO8601FormatStyle().parse(value)
        }
        return try decoder.decode(Self.self, from: data)
    }
}
