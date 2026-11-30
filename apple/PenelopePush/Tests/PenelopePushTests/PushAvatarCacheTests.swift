import Foundation
import PenelopeCore
import PenelopePush
import Testing

struct PushAvatarCacheTests {
    @Test func aResidentWidgetUsesTheDefaultFaceEvenWhenAnExpressionIsCached() throws {
        let cache = PushAvatarCache(directory: URL.temporaryDirectory.appending(path: UUID().uuidString))
        defer { cache.discard() }
        let scope = HousePushScope(origin: URL(string: "https://example.com")!, recipientID: "owner")
        let normal = URL(string: "https://images.example.com/ivy.png")!
        let happy = URL(string: "https://images.example.com/happy.png")!
        _ = try cache.prepare(scope, sources: [
            .init(speakerID: "ivy", expression: nil): normal,
            .init(speakerID: "ivy", expression: "happy"): happy,
        ], residentNames: ["ivy": "アイビー"])
        try cache.store(Data([1]), from: normal)
        try cache.store(Data([2]), from: happy)

        #expect(cache.widgetResident(id: "ivy")?.face == Data([1]))
    }

    @Test func aResidentWidgetCanShowTheNeutralFaceWithoutADefaultImage() throws {
        let cache = PushAvatarCache(directory: URL.temporaryDirectory.appending(path: UUID().uuidString))
        defer { cache.discard() }
        let scope = HousePushScope(origin: URL(string: "https://example.com")!, recipientID: "owner")
        let neutral = URL(string: "https://images.example.com/neutral.png")!
        _ = try cache.prepare(scope, sources: [
            .init(speakerID: "ivy", expression: "neutral"): neutral,
        ], residentNames: ["ivy": "アイビー"])
        try cache.store(Data([1]), from: neutral)

        #expect(cache.widgetResident(id: "ivy")?.face == Data([1]))
    }

    @Test func aResidentWithoutAFaceCanStillBeSelectedForAWidget() throws {
        let cache = PushAvatarCache(directory: URL.temporaryDirectory.appending(path: UUID().uuidString))
        defer { cache.discard() }
        let scope = HousePushScope(origin: URL(string: "https://example.com")!, recipientID: "owner")
        _ = try cache.prepare(scope, sources: [:], residentNames: ["ivy": "アイビー"])

        #expect(cache.widgetResidentNames() == ["ivy": "アイビー"])
    }

    @Test func aCacheForAnotherRecipientDoesNotProvideAFace() throws {
        let directory = URL.temporaryDirectory.appending(path: UUID().uuidString)
        let cache = PushAvatarCache(directory: directory)
        defer { cache.discard() }
        let origin = URL(string: "https://example.com")!
        let owner = HousePushScope(origin: origin, recipientID: "owner")
        let other = HousePushScope(origin: origin, recipientID: "other")
        let source = URL(string: "https://images.example.com/ivy.png")!
        let sources = [HousePushAvatar(speakerID: "ivy", expression: nil): source]
        let bytes = Data([1, 2, 3])
        let preview = try #require(HousePushPreview.decode(Data(#"{"origin":"https://example.com","recipient_id":"owner","speaker_id":"ivy","speaker":"アイビー","text":"こんにちは","conversation":{"kind":"dm","agent_id":"ivy"}}"#.utf8), for: owner))

        _ = try cache.prepare(owner, sources: sources, residentNames: [:])
        try cache.store(bytes, from: source)
        try #require(cache.face(for: preview) == bytes)

        _ = try cache.prepare(other, sources: sources, residentNames: [:])
        #expect(cache.face(for: preview) == nil)
    }
}
