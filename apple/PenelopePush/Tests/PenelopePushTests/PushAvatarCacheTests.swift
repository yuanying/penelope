import Foundation
import PenelopeCore
import PenelopePush
import Testing

struct PushAvatarCacheTests {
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

        _ = try cache.prepare(owner, sources: sources)
        try cache.store(bytes, from: source)
        try #require(cache.face(for: preview) == bytes)

        _ = try cache.prepare(other, sources: sources)
        #expect(cache.face(for: preview) == nil)
    }
}
