import Foundation

public struct WidgetVersion: Codable, Hashable, Sendable {
    public let id: String
    public let rev: Int
}

struct WidgetAction: Decodable, Equatable, Sendable {
    let kind: WidgetActionKind
    let inputs: [String]?
}

enum WidgetActionKind: String, Decodable, Sendable {
    case patch, notify
}

public struct WidgetPress: Equatable, Sendable {
    public let id: String
    let body: Data

    init?(version: WidgetVersion, action: String, component: String, context: Data?, inputs: [String: Any]) {
        guard let context, context.count <= 1024,
            let values = try? JSONSerialization.jsonObject(with: context) as? [String: Any],
            values.values.allSatisfy({ $0 is String || $0 is NSNumber }) else { return nil }
        id = version.id
        var payload: [String: Any] = [
            "id": id, "rev": version.rev, "action": action, "component": component, "context": values,
        ]
        if !inputs.isEmpty { payload["inputs"] = inputs }
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: .withoutEscapingSlashes) else { return nil }
        body = data
    }
}

public struct HouseWidget: Equatable, Sendable {
    struct Header: Decodable, Equatable, Sendable {
        let id: String
        let rev: Int
        let appearanceRev: Int?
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
    var actions: [String: WidgetAction]
    var fields: [String: WidgetField]
    struct Image: Decodable, Equatable, Sendable {
        let id: String
        let width: Int
        let height: Int
    }

    var images: [String: Image]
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
            var inputs: [String: WidgetField] = [:]
            for component in fields["components"] as? [[String: Any]] ?? [] {
                if let id = component["id"] as? String { inputs[id] = WidgetField(component) }
            }
            let actions = (fields["actions"] as? [String: Any] ?? [:]).compactMapValues { raw -> WidgetAction? in
                guard JSONSerialization.isValidJSONObject(raw), let bytes = try? JSONSerialization.data(withJSONObject: raw),
                    let action = try? JSONDecoder().decode(WidgetAction.self, from: bytes) else { return nil }
                if let ids = action.inputs, header.appearanceRev == nil || ids.isEmpty || !ids.allSatisfy({ inputs[$0] != nil }) {
                    return nil
                }
                return action
            }
            let images = (fields["images"] as? [String: Any] ?? [:]).compactMapValues { raw -> Image? in
                guard JSONSerialization.isValidJSONObject(raw), let data = try? JSONSerialization.data(withJSONObject: raw),
                    let image = try? JSONDecoder().decode(Image.self, from: data),
                    (1...2048).contains(image.width), (1...2048).contains(image.height) else { return nil }
                return image
            }
            return HouseWidget(header: header, body: body, actions: actions, fields: inputs, images: images)
        }
    }
}
