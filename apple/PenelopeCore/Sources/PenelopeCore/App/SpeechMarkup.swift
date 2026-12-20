#if canImport(Darwin)
import Foundation

@available(macOS 13, iOS 16, *)
public enum SpeechMarkup {
    private enum Tag: String { case b, strong, i, em, u, s, del }

    private enum Mark {
        case lineBreak, open(Tag), close(Tag)

        init?(_ text: String) {
            guard text.hasPrefix("<"), text.hasSuffix(">") else { return nil }
            let tag = text.lowercased()
            switch tag {
            case "<br>", "<br/>", "<br />": self = .lineBreak
            default:
                let closing = tag.hasPrefix("</")
                guard let name = Tag(rawValue: String(tag.dropFirst(closing ? 2 : 1).dropLast())) else { return nil }
                self = closing ? .close(name) : .open(name)
            }
        }
    }

    public static func render(_ source: String, underline: AttributeContainer) -> AttributedString {
        // Source positions keep adjacent HTML tags in separate Markdown runs.
        let hasTags = source.contains("<")
        let options = AttributedString.MarkdownParsingOptions(appliesSourcePositionAttributes: hasTags)
        guard let parsed = try? AttributedString(markdown: source, options: options) else { return AttributedString(source) }
        return hasTags ? renderTags(in: parsed, underline: underline) : parsed
    }

    private static func matchedMarks(in text: AttributedString) -> [Int: Mark] {
        var stack: [(tag: Tag, index: Int)] = []
        var matched: [Int: Mark] = [:]
        var block: Int?
        for (index, run) in text.runs.enumerated() {
            let id = run.presentationIntent?.components.first?.identity
            if id != block {
                stack.removeAll()
                block = id
            }
            guard run.inlinePresentationIntent?.contains(.inlineHTML) == true,
                let mark = Mark(String(text[run.range].characters)) else { continue }
            switch mark {
            case .lineBreak: matched[index] = mark
            case .open(let tag): stack.append((tag, index))
            case .close(let tag):
                guard let opening = stack.popLast(), opening.tag == tag else {
                    stack.removeAll()
                    continue
                }
                matched[opening.index] = .open(tag)
                matched[index] = mark
            }
        }

        return matched
    }

    private static func renderTags(in text: AttributedString, underline: AttributeContainer) -> AttributedString {
        let matched = matchedMarks(in: text)
        var result = AttributedString()
        var styles: [(intent: InlinePresentationIntent, underline: Bool)] = []
        for (index, run) in text.runs.enumerated() {
            var part = AttributedString(text[run.range])
            switch matched[index] {
            case .open(let tag):
                var style = styles.last ?? (intent: [], underline: false)
                switch tag {
                case .b, .strong: style.intent.insert(.stronglyEmphasized)
                case .i, .em: style.intent.insert(.emphasized)
                case .s, .del: style.intent.insert(.strikethrough)
                case .u: style.underline = true
                }
                styles.append(style)
                continue
            case .close:
                styles.removeLast()
                continue
            case .lineBreak:
                part = AttributedString("\n", attributes: run.attributes)
                part.inlinePresentationIntent = .lineBreak
            case nil:
                if run.inlinePresentationIntent == .blockHTML {
                    part = renderBlock(part, underline: underline)
                }
            }
            if let style = styles.last {
                part.inlinePresentationIntent = (part.inlinePresentationIntent ?? []).union(style.intent)
                if style.underline { part.mergeAttributes(underline) }
            }
            result.append(part)
        }
        return result
    }

    // Foundation turns a tag on its own line and the following lines into one raw block with a final newline.
    private static func renderBlock(_ raw: AttributedString, underline: AttributeContainer) -> AttributedString {
        let block = String(raw.characters.dropLast())
        let first = block.prefix { !$0.isNewline }.trimmingCharacters(in: .whitespaces)
        let options = AttributedString.MarkdownParsingOptions(
            interpretedSyntax: .inlineOnlyPreservingWhitespace, appliesSourcePositionAttributes: true)
        guard Mark(first) != nil, let inline = try? AttributedString(markdown: block, options: options) else { return raw }
        return renderTags(in: inline, underline: underline)
    }
}
#endif
