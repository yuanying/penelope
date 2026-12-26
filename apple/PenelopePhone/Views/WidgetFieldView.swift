import PenelopeCore
import SwiftUI

struct WidgetFieldView: View {
    let props: WidgetFieldProps
    let send: EventSink

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            switch (props.control, props.value) {
            case (.text(let multiline, _), .text(let value)):
                label
                TextField("", text: Binding(get: { value }, set: { send(props.edit(.text($0))) }),
                    axis: multiline ? .vertical : .horizontal)
                    .lineLimit(multiline ? 3...6 : 1...1)
                    .textFieldStyle(.roundedBorder)
                    .accessibilityLabel(accessibleLabel)
            case (.date, .text(let value)):
                label
                DayPicker(label: accessibleLabel, day: value) { send(props.edit(.text($0))) }
                    .opacity(props.enabled ? 1 : 0.45)
            case (.choices(let options, false), .choices(let selected)):
                label
                Picker(accessibleLabel, selection: Binding(get: { selected.first ?? "" }, set: {
                    send(props.edit(.choices($0.isEmpty ? [] : [$0])))
                })) {
                    Text("選んでください").tag("")
                    ForEach(options, id: \.value) { option in Text(option.label).tag(option.value) }
                }
                .labelsHidden().pickerStyle(.menu).buttonStyle(.borderless)
            case (.choices(let options, true), .choices(let selected)):
                label
                ForEach(options, id: \.value) { option in
                    Toggle(option.label, isOn: Binding(get: { selected.contains(option.value) }, set: { on in
                        let values = options.map(\.value).filter { $0 == option.value ? on : selected.contains($0) }
                        send(props.edit(.choices(values)))
                    }))
                    .frame(minHeight: 44)
                    .accessibilityLabel("\(accessibleLabel)、\(option.label)")
                }
            case (.check, .checked(let checked)):
                Toggle(isOn: Binding(get: { checked }, set: { send(props.edit(.checked($0))) })) { label }
                    .frame(minHeight: 44)
            default: EmptyView()
            }
            if let error = props.error {
                Text(error).font(.footnote).foregroundStyle(Palette.danger)
                    .onAppear { AccessibilityNotification.Announcement(error).post() }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .disabled(!props.enabled)
    }

    private var accessibleLabel: String { props.required ? "\(props.label)、必須" : props.label }

    private var label: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(props.label).font(.subheadline.weight(.medium))
            if props.required { Text("必須").font(.caption).foregroundStyle(Palette.textSecondary) }
        }
    }
}

private struct DayPicker: View {
    let label: String
    let day: String
    let choose: (String) -> Void

    // The date wheel needs a cursor even when the field is empty. Only 決定 commits it.
    @State private var cursor: Date?
    private static let utc = TimeZone.gmt
    private static let format = Date.ISO8601FormatStyle(timeZone: utc).year().month().day()

    var body: some View {
        HStack {
            Button {
                cursor = (try? Self.format.parse(day)) ?? Self.localToday
            } label: {
                Label(day.isEmpty ? "日付を選ぶ" : day, systemImage: "calendar").frame(minHeight: 44)
            }
            .accessibilityLabel(label).accessibilityValue(day.isEmpty ? "未選択" : day)
            if !day.isEmpty { Button("消す") { choose("") }.accessibilityLabel("\(label)を消す") }
        }
        .buttonStyle(.borderless)
        .sheet(isPresented: Binding(get: { cursor != nil }, set: { if !$0 { cursor = nil } })) {
            NavigationStack {
                DatePicker(label, selection: Binding(get: { cursor ?? Self.localToday }, set: { cursor = $0 }),
                    displayedComponents: .date)
                    .datePickerStyle(.wheel).labelsHidden()
                    .environment(\.calendar, Calendar(identifier: .gregorian))
                    .environment(\.timeZone, Self.utc)
                    .navigationTitle(label).navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("キャンセル") { cursor = nil } }
                        ToolbarItem(placement: .confirmationAction) {
                            Button("決定") {
                                if let cursor { choose(Self.format.format(cursor)) }
                                cursor = nil
                            }
                        }
                    }
            }
            .presentationDetents([.medium, .large])
        }
    }

    private static var localToday: Date {
        var calendar = Calendar(identifier: .gregorian)
        let today = calendar.dateComponents([.year, .month, .day], from: .now)
        calendar.timeZone = utc
        return calendar.date(from: today) ?? .now
    }
}

struct OldDraftView: View {
    let props: OldDraftProps
    let send: EventSink

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("置きものが変わりました").fontWeight(.semibold)
            Text("前の書きかけは新しい欄に引き継ぎません。")
            ForEach(props.entries) { entry in
                Text(entry.label).foregroundStyle(Palette.textSecondary)
                Text(entry.text).textSelection(.enabled)
            }
            HStack(spacing: 16) {
                Button(props.copy.label) { send(props.copy.event) }
                Button(props.discard.label, role: .destructive) { send(props.discard.event) }
            }
            .buttonStyle(.borderless).frame(minHeight: 44)
        }
        .font(.footnote).frame(maxWidth: .infinity, alignment: .leading)
        .padding(12).overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.border) }
        .padding([.horizontal, .bottom], 8)
    }
}
