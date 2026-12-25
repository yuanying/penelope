import Foundation

public struct WidgetVersion: Codable, Hashable, Sendable {
    public let id: String
    public let rev: Int
}

public struct HouseWidget: Equatable, Sendable {
    struct Header: Decodable, Equatable, Sendable {
        let id: String
        let rev: Int
        let name: String
        let title: String
        let author: HouseSnapshot.Resident
        let updatedAt: Date
        let updatedBy: HouseSnapshot.Resident?
        var changed: Bool
        let canRemove: Bool
    }

    var header: Header
    var body: Data
    var id: String { header.id }
    var version: WidgetVersion { WidgetVersion(id: id, rev: header.rev) }

    static func decode(_ data: Data) throws -> [HouseWidget] {
        // Only the house header uses snake_case conversion. The author's data keys are opaque.
        let envelope = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        guard let items = envelope?["widgets"] as? [Any] else { throw CocoaError(.coderReadCorrupt) }
        let decoder = HouseSnapshot.decoder()
        var ids = Set<String>()
        return items.compactMap { item in
            guard let fields = item as? [String: Any],
                let bytes = try? JSONSerialization.data(withJSONObject: fields),
                let header = try? decoder.decode(Header.self, from: bytes), ids.insert(header.id).inserted else { return nil }
            let payload = fields.filter { $0.key == "components" || $0.key == "data" }
            guard let body = try? JSONSerialization.data(withJSONObject: payload) else { return nil }
            return HouseWidget(header: header, body: body)
        }
    }
}
