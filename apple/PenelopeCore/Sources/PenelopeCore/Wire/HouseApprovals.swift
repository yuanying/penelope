import Foundation

public enum ApprovalChoice: String, Decodable, Sendable {
    case once, always, deny
}

public struct HouseApprovalAnswer: Decodable, Equatable, Sendable {
    let choice: ApprovalChoice
    let answeredAt: Date
}

public struct HouseApprovals: Decodable, Equatable, Sendable {
    enum Row: Equatable, Sendable {
        case tool(HouseApprovalRow)
        case access(HouseAccessRow)

        var id: String {
            switch self { case .tool(let row): row.id; case .access(let row): row.id }
        }
        var agentId: String {
            switch self { case .tool(let row): row.agentId; case .access(let row): row.agentId }
        }
        var expiresAt: Date {
            switch self { case .tool(let row): row.expiresAt; case .access(let row): row.expiresAt }
        }
        var closedAt: Date {
            switch self {
            case .tool(let row): row.state.answeredAt ?? row.state.finishedAt ?? .distantPast
            case .access(let row): row.outcome?.at ?? .distantPast
            }
        }
    }

    private struct Inbox: Decodable {
        let enabled: Bool
        let pending: [HouseApprovalRow]
        let history: [HouseApprovalRow]
        // compat(until: v0.55.0): houses with the new desk always send access, even when empty.
        let access: Access?
    }

    private struct Access: Decodable {
        struct Entry: Decodable {
            let row: HouseAccessRow?
            init(from decoder: Decoder) { row = try? HouseAccessRow(from: decoder) }
        }
        let pending: [Entry]
        let history: [Entry]
        let unavailable: [String]
    }

    let enabled: Bool
    let pending: [Row]
    let history: [Row]
    let unavailable: [String]

    public init(from decoder: Decoder) throws {
        let inbox = try Inbox(from: decoder)
        enabled = inbox.enabled
        unavailable = inbox.access?.unavailable ?? []
        let requests = inbox.access?.pending.compactMap(\.row).filter { $0.status == .pending } ?? []
        let results = inbox.access?.history.compactMap(\.row).filter { $0.status != .pending } ?? []
        pending = (inbox.pending.map(Row.tool) + requests.map(Row.access)).sorted { $0.expiresAt < $1.expiresAt }
        history = (inbox.history.map(Row.tool) + results.map(Row.access)).sorted { $0.closedAt > $1.closedAt }
    }
}

struct HouseApprovalRow: Decodable, Equatable, Sendable {
    struct Source: Decodable, Equatable, Sendable {
        let name: String
        let asker: String
    }

    struct State: Decodable, Equatable, Sendable {
        enum Status: String, Decodable, Sendable { case pending, running, succeeded, failed, unknown, denied, expired }
        struct Delivery: Decodable, Equatable, Sendable {
            enum Status: String, Decodable, Sendable { case pending, delivered, expired }
            let status: Status
            let at: Date?
        }
        let status: Status
        let choice: ApprovalChoice?
        let answeredAt: Date?
        let finishedAt: Date?
        let reason: String?
        let delivery: Delivery?
    }

    let id: String
    let agentId: String
    let source: Source
    let title: String
    let summary: String
    let tool: String?
    let requestedAt: Date
    let expiresAt: Date
    let state: State
}

public struct HouseApprovalDetail: Decodable, Equatable, Sendable {
    struct Request: Decodable, Equatable, Sendable {
        struct Field: Decodable, Equatable, Sendable {
            let label: String
            let value: String
        }
        struct Always: Decodable, Equatable, Sendable {
            let scope: String?
            let unavailable: String?
        }
        let question: String
        let fields: [Field]
        let effect: String
        let choices: [ApprovalChoice]
        let always: Always
    }

    let row: HouseApprovalRow
    let request: Request

    public init(from decoder: Decoder) throws {
        row = try HouseApprovalRow(from: decoder)
        request = try Request(from: decoder)
        if request.choices.contains(.always), request.always.scope?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Missing approval scope"))
        }
    }
}
