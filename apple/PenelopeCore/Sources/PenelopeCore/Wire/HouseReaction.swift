import Foundation

public struct HouseReactionUpdate: Decodable, Equatable, Sendable {
    let id: String
    let seq: Int
    let conversation: ConversationRef
    let reactions: [HouseReactionGroup]
    let reactionVersion: Int
}

struct HouseReactionGroup: Decodable, Equatable, Sendable {
    let emoji: String
    var count: Int
    var actors: [HouseSnapshot.Resident]
    var mine: Bool
}
