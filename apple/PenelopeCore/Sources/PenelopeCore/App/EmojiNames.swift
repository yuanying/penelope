import Foundation

public enum EmojiNames {
    static let characters = Dictionary(uniqueKeysWithValues: namesData.split(separator: "\n").map { line in
        let fields = line.split(separator: "\t", maxSplits: 1)
        return (String(fields[0]), String(fields[1]))
    })

    private struct Entry: Sendable {
        let names: [String]
        let keywords: [String]
    }

    private static let groups = pickerData.map { category, data in
        let entries = data.split(separator: "\n").map { line in
            let fields = line.split(separator: "\t")
            return Entry(names: fields[0].split(separator: ",").map(String.init), keywords: fields.dropFirst().map { folded(String($0)) })
        }
        return (category, entries)
    }

    static let categories = groups.map { ($0.0, $0.1.map { $0.names[0] }) }
    private static let entries = groups.flatMap(\.1)
    private static let defaults = ["+1", "heart", "joy", "pray", "eyes", "tada", "sob", "clap", "ok_hand",
        "raised_hands", "sparkles", "coffee", "zzz", "thinking_face", "white_check_mark", "100"]
    private static let representatives = Dictionary((defaults + characters.keys.sorted()).map { (glyph($0), $0) },
        uniquingKeysWith: { first, _ in first })
    private static let shortcode = try! NSRegularExpression(pattern: #"(?<![A-Za-z0-9]):([a-z0-9_+\-]+):(?![A-Za-z0-9])"#)

    static func glyph(_ name: String) -> String { characters[name] ?? ":\(name):" }

    static func representative(_ name: String) -> String { representatives[glyph(name)] ?? name }

    static func frequent(_ used: [String]) -> [String] {
        var scores: [String: (count: Int, last: Int)] = [:]
        for (index, name) in used.enumerated() {
            scores[name] = ((scores[name]?.count ?? 0) + 1, index)
        }
        let ranked = scores.sorted { ($0.value.count, $0.value.last) > ($1.value.count, $1.value.last) }.map(\.key)
        let usedNames = Set(ranked)
        return Array((ranked + defaults.filter { !usedNames.contains($0) }).prefix(defaults.count))
    }

    static func search(_ query: String, frequent: [String] = []) -> [String] {
        let query = folded(query.trimmingCharacters(in: .whitespacesAndNewlines))
        guard !query.isEmpty else { return [] }
        let english = query.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || [95, 43, 45].contains($0) }
        let ranks = Dictionary(uniqueKeysWithValues: frequent.enumerated().map { ($0.element, $0.offset) })
        typealias Match = (name: String, rank: Int, frequent: Int)
        func order(_ match: Match) -> (Int, Int, Int) { (match.rank, match.frequent, match.name.count) }
        let matches: [Match] = entries.compactMap { entry in
            if !english {
                let rank = entry.keywords.contains { $0.hasPrefix(query) } ? 0 : entry.keywords.contains { $0.contains(query) } ? 1 : nil
                guard let rank else { return nil }
                return (entry.names[0], rank, entry.names.compactMap { ranks[$0] }.min() ?? Int.max)
            }
            return entry.names.compactMap { name -> Match? in
                let rank: Int
                if name == query { rank = 0 }
                else if name.hasPrefix(query) { rank = 1 }
                else if name.split(whereSeparator: { $0 == "_" || $0 == "-" }).contains(where: { $0.hasPrefix(query) }) { rank = 2 }
                else if name.contains(query) { rank = 3 }
                else { return nil }
                return (name, rank, ranks[name] ?? Int.max)
            }.min { order($0) < order($1) }
        }
        return matches.sorted { order($0) < order($1) }.map(\.name)
    }

    private static func folded(_ string: String) -> String {
        let normalized = string.precomposedStringWithCompatibilityMapping.lowercased()
        return String(String.UnicodeScalarView(normalized.unicodeScalars.map { scalar in
            (0x3041...0x3096).contains(scalar.value) ? UnicodeScalar(scalar.value + 0x60)! : scalar
        }))
    }

    public static func renderShortcodes(_ text: AttributedString) -> AttributedString {
        let plain = String(text.characters)
        var rendered = AttributedString()
        var cursor = text.startIndex
        for match in shortcode.matches(in: plain, range: NSRange(plain.startIndex..., in: plain)) {
            guard let name = Range(match.range(at: 1), in: plain), let glyph = characters[String(plain[name])],
                let range = Range(match.range, in: plain),
                let start = AttributedString.Index(range.lowerBound, within: text),
                let end = AttributedString.Index(range.upperBound, within: text),
                !text[start..<end].runs.contains(where: protected)
            else { continue }
            rendered.append(AttributedString(text[cursor..<start]))
            rendered.append(AttributedString(glyph, attributes: text[start..<end].runs.first?.attributes ?? AttributeContainer()))
            cursor = end
        }
        guard cursor != text.startIndex else { return text }
        rendered.append(AttributedString(text[cursor...]))
        return rendered
    }

    private static func protected(_ run: AttributedString.Runs.Run) -> Bool {
        #if canImport(Darwin)
        if run.inlinePresentationIntent?.contains(.code) == true || run.presentationIntent?.components.contains(where: {
            if case .codeBlock = $0.kind { return true }
            return false
        }) == true { return true }
        #endif
        return run.link != nil
    }
}
