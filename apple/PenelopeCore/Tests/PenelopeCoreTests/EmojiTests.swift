import Foundation
import Testing

@testable import PenelopeCore

struct EmojiTests {
    @Test func shortcodesDoNotReplaceUnknownNamesOrNamesTouchingASCIIAlphanumerics() {
        let text = AttributedString("a:coffee: :coffee:2 :coffee: コーヒー:coffee: :not_an_emoji:")
        #expect(String(EmojiNames.renderShortcodes(text).characters) == "a:coffee: :coffee:2 ☕ コーヒー☕ :not_an_emoji:")
    }

    #if canImport(Darwin)
    @Test func shortcodesAreLiteralInInlineAndBlockCode() throws {
        let text = try AttributedString(markdown: "☕ `:coffee:`\n\n```\n:coffee:\n```\n\n**:coffee:**")
        let rendered = EmojiNames.renderShortcodes(text)
        #expect(String(rendered.characters) == "☕ :coffee::coffee:\n☕")
    }
    #endif

    @Test func japaneseSearchFindsTheSameEmojiAsTheSlackName() {
        #expect(EmojiNames.search("コーヒー").contains("coffee"))
        #expect(EmojiNames.search("COFFEE").first == "coffee")
    }
}
