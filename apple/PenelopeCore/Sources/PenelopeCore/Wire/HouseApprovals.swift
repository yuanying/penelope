import Foundation

public enum ApprovalChoice: String, Decodable, Sendable {
    case once, always, deny
}

public struct HouseApprovalAnswer: Decodable, Equatable, Sendable {
    let choice: ApprovalChoice
    let answeredAt: Date
}

public struct HouseApprovals: Decodable, Equatable, Sendable {
    let enabled: Bool
    let pending: [HouseApprovalRow]
    let history: [HouseApprovalRow]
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
