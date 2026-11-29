import Foundation
import Testing

@testable import PenelopeCore

struct PushTests {
    private let scope = HousePushScope(origin: URL(string: "https://example.com")!, recipientID: "owner")
    private let room = ConversationRef.room("living")

    @Test func notificationPermissionWaitsForTheFloor() throws {
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(scope.origin, hasCredential: true))
        let (active, beforeFloor) = AppMediator.reduce(opening, .sceneActive(true))
        #expect(!beforeFloor.contains(.authorizePush(generation: 1)))
        let (_, afterFloor) = AppMediator.reduce(active, .houseFetched(1, try snapshot()))
        #expect(afterFloor.contains(.authorizePush(generation: 1)))
    }

    @Test func aColdNotificationTapWaitsForAnAuthenticatedFloorThenOpensWithoutEntering() throws {
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(scope.origin, hasCredential: true))
        let (waiting, _) = AppMediator.reduce(opening, .pushInspected(.init(scope: scope, conversation: room), .tap))
        #expect(!isTalking(waiting))
        let (state, effects) = AppMediator.reduce(waiting, .streamMessage(1, .ready(connection: "phone", house: try snapshot())))
        guard let talk = AppProps.root(state, calendar: .current).talk else {
            Issue.record("Expected the room conversation")
            return
        }
        #expect(talk.composer == nil)
        #expect(!effects.contains(.houseRequest(scope.origin, generation: 1, .enter("living", connection: "phone"))))
    }

    @Test(arguments: ["https://other.example.com", "https://example.com"])
    func aTapFromADifferentHouseOrRecipientReturnsToTheFloor(_ address: String) throws {
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(scope.origin, hasCredential: true))
        let (floor, _) = AppMediator.reduce(opening, .houseFetched(1, try snapshot()))
        let (talking, _) = AppMediator.reduce(floor, .conversationOpened(room))
        let foreign = HousePushScope(origin: URL(string: address)!, recipientID: address == scope.origin.absoluteString ? "other" : scope.recipientID)
        let (state, _) = AppMediator.reduce(talking, .pushInspected(.init(scope: foreign, conversation: room), .tap))
        #expect(!isTalking(state))
    }

    @Test func foregroundNotificationForTheVisibleConversationDoesNotPresentAnAlert() throws {
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(scope.origin, hasCredential: true))
        let (floor, _) = AppMediator.reduce(opening, .houseFetched(1, try snapshot()))
        let (active, _) = AppMediator.reduce(floor, .sceneActive(true))
        let (talking, _) = AppMediator.reduce(active, .conversationOpened(room))
        let (_, effects) = AppMediator.reduce(talking, .pushInspected(.init(scope: scope, conversation: room), .foreground))
        #expect(effects.contains(.presentPush(false)))
    }

    @Test func reconnectingReappliesTheHousesAbsoluteBadge() throws {
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(scope.origin, hasCredential: true))
        let (floor, _) = AppMediator.reduce(opening, .houseFetched(1, try snapshot()))
        let (retrying, _) = AppMediator.reduce(floor, .connectionEnded(1, .failed))
        let (_, effects) = AppMediator.reduce(retrying, .houseFetched(2, try snapshot()))
        #expect(effects.contains(.setPushBadge(3)))
    }

    @Test func anImageOnlyDirectNotificationNamesTheSpeakerAndCountsImages() throws {
        let data = Data(#"{"origin":"https://example.com","recipient_id":"owner","speaker":"そら","text":"","images":2,"conversation":{"kind":"dm","agent_id":"sora"}}"#.utf8)
        let preview = try #require(HousePushPreview.decode(data, for: scope))
        #expect(preview.title == "そら")
        #expect(preview.body == "画像 2 枚")
        #expect(preview.destination.conversation == .dm("sora"))
    }

    @Test func aLegacyNotificationWithoutSpeakerIDDoesNotBecomeACommunicationNotification() throws {
        let data = Data(#"{"origin":"https://example.com","recipient_id":"owner","speaker":"そら","text":"こんにちは","conversation":{"kind":"dm","agent_id":"sora"}}"#.utf8)
        let preview = try #require(HousePushPreview.decode(data, for: scope))
        #expect(preview.communication == nil)
    }

    private func isTalking(_ state: AppState) -> Bool {
        AppProps.root(state, calendar: .current).talk != nil
    }

    private func snapshot() throws -> HouseSnapshot {
        try HouseSnapshot.decode(Data(#"{"name":"家","you":{"id":"owner","name":"ひと","kind":"person"},"rooms":[{"id":"living","name":"居間","description":"","occupants":[]}],"away":[],"direct":[],"unread":{"rooms":{},"dms":{},"badge":3}}"#.utf8))
    }
}
