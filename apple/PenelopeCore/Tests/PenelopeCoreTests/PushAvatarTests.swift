import Foundation
import Testing

@testable import PenelopeCore

struct PushAvatarTests {
    private let scope = HousePushScope(origin: URL(string: "https://example.com")!, recipientID: "owner")

    @Test(arguments: [["happy", "neutral", "default"], ["neutral", "default"], ["default"]])
    func aNotificationPrefersTheExpressionThenNeutralThenDefault(_ available: [String]) throws {
        let preview = try #require(HousePushPreview.decode(Data(#"{"origin":"https://example.com","recipient_id":"owner","speaker_id":"ivy","speaker":"アイビー","expression":"happy","text":"こんにちは","conversation":{"kind":"dm","agent_id":"ivy"}}"#.utf8), for: scope))
        let files = Dictionary(uniqueKeysWithValues: available.map { face in
            (HousePushAvatar(speakerID: "ivy", expression: face == "default" ? nil : face), face)
        })
        #expect(preview.communication?.avatarCandidates.lazy.compactMap { files[$0] }.first == available.first)
    }

    @Test func aNotificationNeverUsesAnotherResidentsFace() throws {
        let preview = try #require(HousePushPreview.decode(Data(#"{"origin":"https://example.com","recipient_id":"owner","speaker_id":"ivy","speaker":"アイビー","text":"こんにちは","conversation":{"kind":"room","room_id":"living","room_name":"居間"}}"#.utf8), for: scope))
        let files: [HousePushAvatar: String] = [.init(speakerID: "other", expression: "neutral"): "other"]
        #expect(preview.communication?.avatarCandidates.lazy.compactMap { files[$0] }.first == nil)
    }

    @Test func aRoomNotificationIsAGroupConversationNamedByTheHouse() throws {
        let preview = try #require(HousePushPreview.decode(Data(#"{"origin":"https://example.com","recipient_id":"owner","speaker_id":"ivy","speaker":"アイビー","text":"こんにちは","conversation":{"kind":"room","room_id":"living","room_name":"居間"}}"#.utf8), for: scope))
        let communication = try #require(preview.communication)
        #expect(communication.conversation == .room(id: "living", name: "居間"))
    }

    @Test func aDirectNotificationIsAOneToOneConversation() throws {
        let preview = try #require(HousePushPreview.decode(Data(#"{"origin":"https://example.com","recipient_id":"owner","speaker_id":"ivy","speaker":"アイビー","text":"こんにちは","conversation":{"kind":"dm","agent_id":"ivy"}}"#.utf8), for: scope))
        let communication = try #require(preview.communication)
        #expect(communication.conversation == .direct(peerID: "ivy"))
    }

    @Test func aDetachedAgentsDMCanShowTheirFaceWithoutAddingThemToTheWidget() throws {
        let snapshot = try HouseSnapshot.decode(Data("""
            {"name":"家","you":{"id":"owner","name":"ひと","kind":"person"},"rooms":[],"away":[],
             "direct":[{"agent_id":"ivy","resident":false,"paused":false,"connected":true,"sleeping":false,"send":"ready",
                "agent":{"id":"ivy","name":"アイビー","kind":"agent","avatar_url":"https://img.example.com/default.png",
                         "avatar_urls":{"happy":"https://img.example.com/happy.png"}}}],
             "unread":{"rooms":{},"dms":{},"badge":0}}
            """.utf8))
        let opening = AppMediator.reduce(AppState(), .houseLoaded(scope.origin, hasCredential: true)).0
        let (_, effects) = AppMediator.reduce(opening, .houseFetched(1, snapshot))
        #expect(effects.contains(.refreshPushAvatars(scope, [
            .init(speakerID: "ivy", expression: nil): URL(string: "https://img.example.com/default.png")!,
            .init(speakerID: "ivy", expression: "happy"): URL(string: "https://img.example.com/happy.png")!,
        ], residentNames: [:])))
    }

    @Test func anAuthenticatedFloorOffersFacesFromRoomsAndAwayResidents() throws {
        let snapshot = try HouseSnapshot.decode(Data(#"""
        {"name":"家","you":{"id":"owner","name":"ひと","kind":"person"},
         "rooms":[{"id":"living","name":"居間","description":"","occupants":[
            {"id":"ivy","name":"アイビー","kind":"agent","avatar_urls":{"happy":"https://img.example.com/happy.png"}}]}],
         "away":[{"id":"sora","name":"そら","kind":"agent","avatar_url":"https://img.example.com/default.png"}],
         "direct":[],"unread":{"rooms":{},"dms":{},"badge":0}}
        """#.utf8))
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(scope.origin, hasCredential: true))
        let (_, effects) = AppMediator.reduce(opening, .houseFetched(1, snapshot))
        #expect(effects.contains(.refreshPushAvatars(scope, [
            .init(speakerID: "ivy", expression: "happy"): URL(string: "https://img.example.com/happy.png")!,
            .init(speakerID: "sora", expression: nil): URL(string: "https://img.example.com/default.png")!,
        ], residentNames: ["ivy": "アイビー", "sora": "そら"])))
    }
}
