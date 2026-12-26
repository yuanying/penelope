import Foundation

public enum WidgetDay {
    public static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        return calendar
    }()
    private static let format = Date.ISO8601FormatStyle(timeZone: calendar.timeZone).year().month().day()

    public static func cursor(for day: String, now: Date, device: Calendar) -> Date {
        if let selected = try? format.parse(day) { return selected }
        var local = calendar
        local.timeZone = device.timeZone
        let today = local.dateComponents([.year, .month, .day], from: now)
        return calendar.date(from: today) ?? now
    }

    public static func string(for cursor: Date) -> String { format.format(cursor) }
}

public struct WidgetFieldProps: Equatable, Sendable {
    public struct Option: Equatable, Sendable {
        public let label: String
        public let value: String
    }

    public enum Control: Equatable, Sendable {
        case text(multiline: Bool, limit: Int)
        case choices([Option], multiple: Bool)
        case date, check
    }

    public enum Value: Equatable, Sendable {
        case text(String), choices([String]), checked(Bool)

        var normalized: Self {
            guard case .text(let raw) = self else { return self }
            return .text(raw.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n"))
        }

        var json: Any {
            switch self {
            case .text(let text): text
            case .choices(let values): values
            case .checked(let flag): flag
            }
        }
    }

    let widget: String
    public let appearance: Int
    public let id: String
    public let label: String
    public let required: Bool
    public let control: Control
    public let value: Value
    public let enabled: Bool
    public let error: String?

    public func edit(_ value: Value) -> AppEvent {
        .widgets(.edit(widget, appearance: appearance, field: id, value: value))
    }
}

public struct OldDraftProps: Equatable, Sendable {
    public struct Entry: Identifiable, Equatable, Sendable {
        public let id: Int
        public let label: String
        public let text: String
    }

    public let entries: [Entry]
    public let copy: ActionProps
    public let discard: ActionProps
}

struct WidgetField: Equatable, Sendable {
    typealias Value = WidgetFieldProps.Value
    let label: String
    let required: Bool
    let control: WidgetFieldProps.Control

    init?(_ fields: [String: Any]) {
        guard let label = fields["label"] as? String else { return nil }
        self.label = label
        required = fields["required"] as? Bool ?? false
        let variant = fields["variant"] as? String
        switch fields["component"] as? String {
        case "TextField":
            control = .text(multiline: variant == "longText", limit: fields["maxLength"] as? Int ?? 500)
        case "ChoicePicker":
            guard let options = fields["options"] as? [[String: String]] else { return nil }
            let choices = options.compactMap { option -> WidgetFieldProps.Option? in
                guard let label = option["label"], let value = option["value"] else { return nil }
                return .init(label: label, value: value)
            }
            guard choices.count == options.count else { return nil }
            control = .choices(choices, multiple: variant == "multipleSelection")
        case "DateTimeInput": control = .date
        case "CheckBox": control = .check
        default: return nil
        }
    }

    var empty: Value {
        switch control {
        case .check: .checked(false)
        case .choices: .choices([])
        case .text, .date: .text("")
        }
    }

    func display(_ value: Value) -> String {
        switch value {
        case .text(let text): return text
        case .checked(let flag): return flag ? "チェックあり" : ""
        case .choices(let choices):
            guard case .choices(let options, _) = control else { return "" }
            return options.filter { choices.contains($0.value) }.map(\.label).joined(separator: "、")
        }
    }

    func error(_ value: Value) -> String? {
        switch (control, value) {
        case (.text(let multiline, let limit), .text(let text)):
            // ECMAScript trim includes BOM but not NEXT LINE.
            if required && text.unicodeScalars.allSatisfy({ $0 == "\u{feff}" || ($0.properties.isWhitespace && $0 != "\u{85}") }) {
                return "入力してください。"
            }
            if !multiline && text.contains("\n") { return "1行で入力してください。" }
            if text.unicodeScalars.count > limit { return "\(limit)文字以内で入力してください。" }
        case (.choices(let options, let multiple), .choices(let selected)):
            if required && selected.isEmpty { return "選んでください。" }
            if !multiple && selected.count > 1 { return "1つだけ選んでください。" }
            if options.map(\.value).filter(selected.contains) != selected { return "選択肢を確認してください。" }
        case (.check, .checked(let checked)):
            if required && !checked { return "チェックしてください。" }
        case (.date, .text(let day)):
            if day.isEmpty && !required { return nil }
            if !Self.validDay(day) { return "日付を選んでください。" }
        default: return "送る欄を確認してください。"
        }
        return nil
    }

    // Civil dates include years before Foundation's Gregorian cutover.
    private static func validDay(_ day: String) -> Bool {
        let parts = day.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.map(\.utf8.count) == [4, 2, 2], day.utf8.allSatisfy({ $0 == 45 || (48...57).contains($0) }),
            let y = Int(parts[0]), y > 0, let m = Int(parts[1]), (1...12).contains(m), let d = Int(parts[2]) else { return false }
        let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0)
        let lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
        return (1...lengths[m - 1]).contains(d)
    }
}

struct WidgetForm: Equatable, Sendable {
    struct Draft: Equatable, Sendable {
        let number: Int
        let label: String
        let value: WidgetField.Value
        let text: String
    }

    var appearance: Int?
    var active: [String: Draft] = [:]
    var old: [Draft] = []
    private(set) var errors: [String: String] = [:]
    var errorFocusRequest: Int?
    private var editNumber = 0

    mutating func showErrors(_ errors: [String: String]) {
        self.errors = errors
        errorFocusRequest = errors.isEmpty ? nil : (errorFocusRequest ?? 0) + 1
    }

    mutating func updateAppearance(_ next: Int?) {
        guard appearance != next else { return }
        old += active.values.sorted { $0.number < $1.number }
        active.removeAll()
        showErrors([:])
        appearance = next
    }

    mutating func edit(_ id: String, field: WidgetField, value: WidgetField.Value) {
        errors[id] = nil
        errorFocusRequest = nil
        editNumber += 1
        active[id] = value == field.empty ? nil : Draft(number: editNumber, label: field.label,
            value: value, text: field.display(value))
    }

    struct Submission {
        var values: [String: WidgetField.Value] = [:]
        var edits = Set<Int>()
        var errors: [String: String] = [:]

        var problem: String? {
            if !errors.isEmpty { return "送る欄を確認してください。" }
            if values.isEmpty { return nil }
            let bytes = try? JSONSerialization.data(withJSONObject: values.mapValues(\.json), options: .withoutEscapingSlashes)
            guard let bytes, bytes.count <= 4096 else { return "送る内容を合計4 KiB以内にしてください。" }
            return nil
        }
    }

    func submission(_ ids: [String], fields: [String: WidgetField]) -> Submission {
        var result = Submission()
        for id in ids {
            guard let field = fields[id] else {
                result.errors[id] = "欄がありません。"
                continue
            }
            let draft = active[id]
            let value = draft?.value ?? field.empty
            result.errors[id] = field.error(value.normalized)
            result.values[id] = value
            if let draft { result.edits.insert(draft.number) }
        }
        return result
    }

    mutating func accept(_ numbers: Set<Int>) {
        active = active.filter { !numbers.contains($0.value.number) }
        old.removeAll { numbers.contains($0.number) }
    }
}
