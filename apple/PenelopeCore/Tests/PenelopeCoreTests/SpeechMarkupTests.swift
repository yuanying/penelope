#if canImport(Darwin)
import Foundation
import Testing

@testable import PenelopeCore

struct SpeechMarkupTests {
    @Test func breakTagsStartNewLines() {
        let text = SpeechMarkup.render("朝<br>昼<BR/>夕方<br />夜", underline: .init())
        #expect(String(text.characters) == "朝\n昼\n夕方\n夜")
    }

    @Test func aBreakOnItsOwnLineIsNotPrintedAsAnHTMLBlock() {
        let text = SpeechMarkup.render("<br>\n次の行", underline: .init())
        #expect(String(text.characters) == "\n\n次の行")
    }

    @Test func nestedTagsCombineWithMarkdownEmphasis() {
        let text = SpeechMarkup.render("<strong><del>*昨日*</del></strong>", underline: .init())
        #expect(String(text.characters) == "昨日")
        #expect(text.inlinePresentationIntent == [.stronglyEmphasized, .strikethrough, .emphasized])
    }

    @Test func attributesAndUnknownTagsStayLiteral() {
        let source = #"前<br class="x"><b title="<br>">後</b><img><script>文字</script>"#
        #expect(String(SpeechMarkup.render(source, underline: .init()).characters) == source)
    }

    @Test func unmatchedTagsStayLiteralEvenWhenTheyMeanTheSameStyle() {
        let source = "<b>朝</strong><i>昼"
        #expect(String(SpeechMarkup.render(source, underline: .init()).characters) == source)
    }

    @Test func tagsInInlineAndFencedCodeStayLiteral() {
        let text = SpeechMarkup.render("`<br>`<br>例\n\n```\n<b>文字</b>\n```", underline: .init())
        #expect(String(text.characters) == "<br>\n例<b>文字</b>\n")
    }
}
#endif
