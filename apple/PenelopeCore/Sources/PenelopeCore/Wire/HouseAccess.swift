import Foundation

struct HouseAccessRow: Decodable, Equatable, Sendable {
    enum Status: String, Decodable, Sendable { case pending, granted, denied, withdrawn, expired }
    struct Outcome: Decodable, Equatable, Sendable {
        let at: Date
        let until: Date?
    }

    let id: String
    let agentId: String
    let agent: String
    let requestId: String
    let title: String
    let requestedAt: Date
    let expiresAt: Date
    let status: Status
    let outcome: Outcome?

    var command: String? {
        status == .pending ? "penelope-grant --agent \(agent) grant \(requestId)" : nil
    }

    private enum Key: CodingKey {
        case id, agentId, agent, requestId, origin, answer, title, requestedAt, expiresAt, status, outcome
    }

    init(from decoder: Decoder) throws {
        let data = try decoder.container(keyedBy: Key.self)
        id = try data.decode(String.self, forKey: .id)
        agentId = try data.decode(String.self, forKey: .agentId)
        agent = try data.decode(String.self, forKey: .agent)
        requestId = try data.decode(String.self, forKey: .requestId)
        title = try data.decode(String.self, forKey: .title)
        requestedAt = try data.decode(Date.self, forKey: .requestedAt)
        expiresAt = try data.decode(Date.self, forKey: .expiresAt)
        status = try data.decode(Status.self, forKey: .status)
        outcome = try data.decodeIfPresent(Outcome.self, forKey: .outcome)
        guard try data.decode(String.self, forKey: .origin) == "access",
            try data.decode(String.self, forKey: .answer) == "elsewhere",
            id == "access.\(agentId).\(requestId)", Self.argument(agent, limit: 63), Self.argument(requestId, limit: 40),
            (status == .pending) == (outcome == nil), (status == .granted) == (outcome?.until != nil) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Invalid access request"))
        }
    }

    private static func argument(_ value: String, limit: Int) -> Bool {
        !value.isEmpty && !value.hasPrefix("-") && value.utf8.count <= limit && value.utf8.allSatisfy {
            (97...122).contains($0) || (48...57).contains($0) || $0 == 45
        }
    }
}

public struct HouseAccessDetail: Decodable, Equatable, Sendable {
    struct Field: Decodable, Equatable, Sendable {
        let label: String
        let value: String
        let claimed: Bool
    }
    let row: HouseAccessRow
    let fields: [Field]

    private enum Key: CodingKey { case fields }

    public init(from decoder: Decoder) throws {
        row = try HouseAccessRow(from: decoder)
        fields = try decoder.container(keyedBy: Key.self).decode([Field].self, forKey: .fields)
    }
}
