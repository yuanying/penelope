import Foundation

public struct HouseWakeAccepted: Decodable, Sendable {
    public let expiresAt: Date

    public static func decode(_ data: Data) throws -> Self {
        try HouseSnapshot.decoder().decode(Self.self, from: data)
    }
}
