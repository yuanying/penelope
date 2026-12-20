import Foundation
import PenelopeCore
import SwiftUI

struct SpeechMarkdown: View {
    let source: String
    let send: EventSink

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                switch block.style {
                case .heading: linked(block.text).font(.headline)
                case .code: Text(block.text).font(.system(.subheadline, design: .monospaced)).textSelection(.enabled)
                case .quote:
                    HStack(spacing: 6) {
                        Rectangle().fill(Palette.border).frame(width: 3)
                        linked(block.text).italic()
                    }
                    .fixedSize(horizontal: false, vertical: true)
                case .list(let marker):
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(marker).accessibilityHidden(true)
                        linked(block.text)
                    }
                case .paragraph: linked(block.text)
                }
            }
        }
        .environment(\.openURL, OpenURLAction { url in
            guard WebLink.url(url.absoluteString) != nil else { return .discarded }
            send(.openWebLink(url))
            return .handled
        })
    }

    private enum Style { case heading, code, quote, list(String), paragraph }
    private struct Block {
        var identity: Int?
        var style: Style
        var text: AttributedString
    }

    private var blocks: [Block] {
        let parsed = SpeechMarkup.render(source, underline: AttributeContainer().underlineStyle(.single))
        var blocks: [Block] = []
        for run in parsed.runs {
            let components = run.presentationIntent?.components ?? []
            let id = components.first?.identity
            var part = AttributedString(parsed[run.range])
            if let url = run.link, WebLink.url(url.absoluteString) == nil { part.link = nil }
            part.imageURL = nil
            if let index = blocks.indices.last, blocks[index].identity == id {
                blocks[index].text.append(part)
                continue
            }
            let style: Style
            switch components.first?.kind {
            case .header: style = .heading
            case .codeBlock: style = .code
            default:
                let ordered = components.contains { if case .orderedList = $0.kind { return true }; return false }
                if let item = components.first(where: { if case .listItem = $0.kind { return true }; return false }),
                    case .listItem(let ordinal) = item.kind {
                    style = .list(ordered ? "\(ordinal)." : "•")
                } else if components.contains(where: { if case .blockQuote = $0.kind { return true }; return false }) {
                    style = .quote
                } else { style = .paragraph }
            }
            blocks.append(Block(identity: id, style: style, text: part))
        }
        return blocks.isEmpty ? [Block(style: .paragraph, text: AttributedString(source))] : blocks
    }

    private static let webAddresses = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)

    private func linked(_ parsed: AttributedString) -> Text {
        var text = parsed
        let plain = String(parsed.characters)
        let matches = Self.webAddresses?.matches(in: plain, range: NSRange(plain.startIndex..., in: plain)) ?? []
        for match in matches {
            guard let range = Range(match.range, in: plain), let url = WebLink.url(String(plain[range])),
                let start = AttributedString.Index(range.lowerBound, within: text),
                let end = AttributedString.Index(range.upperBound, within: text),
                text[start..<end].runs.allSatisfy({ $0.link == nil && $0.inlinePresentationIntent?.contains(.code) != true })
            else { continue }
            text[start..<end].link = url
        }
        return Text(EmojiNames.renderShortcodes(text))
    }
}
