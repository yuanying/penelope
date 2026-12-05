import PenelopeCore
import SwiftUI

struct PersonStatusView: View {
    let props: PersonStatusProps
    let send: EventSink

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let sleep = props.sleep {
                VStack(alignment: .leading, spacing: 6) {
                    heading("眠り")
                    if props.asleep {
                        Label(sleep, systemImage: "moon.fill").font(.subheadline)
                    } else {
                        Text(sleep).font(.subheadline)
                    }
                    if let editor = props.editor { sleepActions(editor) }
                }
            }
            if props.note != nil || props.editor != nil {
                if props.sleep != nil { Divider() }
                VStack(alignment: .leading, spacing: 6) {
                    heading("一言")
                    if props.editor?.noteForm == nil {
                        Text(props.note ?? "まだ一言はありません").font(.subheadline)
                        if let written = props.writtenAt {
                            Text(written).font(.caption).foregroundStyle(Palette.textSecondary)
                        }
                    }
                    if let editor = props.editor { noteActions(editor) }
                }
            }
            if let editor = props.editor {
                if editor.busy { ProgressView().accessibilityLabel("更新しています…") }
                if let problem = editor.problem {
                    Text(problem).font(.footnote).foregroundStyle(Palette.textSecondary)
                }
            }
        }
        .multilineTextAlignment(.leading)
        .padding(props.editor == nil ? 0 : 12)
        .background(props.editor == nil ? Color.clear : Palette.surface, in: .rect(cornerRadius: 12))
    }

    private func heading(_ label: String) -> some View {
        Text(label).font(.headline).accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder private func sleepActions(_ editor: PersonStatusProps.Editor) -> some View {
        if let plan = editor.wakePlan {
            Toggle(plan.label, isOn: Binding(get: { editor.wakeAt != nil }, set: { _ in send(plan.event) }))
                .disabled(!plan.enabled)
            if let wakeAt = editor.wakeAt {
                DatePicker(plan.label, selection: Binding(get: { wakeAt }, set: { send(.personStatusWakeTimeChanged($0)) }))
                    .labelsHidden()
                    .disabled(!editor.inputEnabled)
            }
        }
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { sleepButtons(editor) }.fixedSize(horizontal: true, vertical: false)
            VStack(alignment: .leading, spacing: 4) { sleepButtons(editor) }
        }
    }

    @ViewBuilder private func sleepButtons(_ editor: PersonStatusProps.Editor) -> some View {
        TalkButton(action: editor.sleep, send: send)
        if editor.wakePlan != nil, let cancel = editor.cancel { TalkButton(action: cancel, send: send) }
    }

    @ViewBuilder private func noteActions(_ editor: PersonStatusProps.Editor) -> some View {
        if let form = editor.noteForm {
            TextField("今の様子をひとことで", text: Binding(get: { form.text }, set: { send(.personStatusNoteChanged($0)) }))
                .textFieldStyle(.roundedBorder)
                .accessibilityLabel("一言")
                .disabled(!editor.inputEnabled)
            Text(form.count).font(.caption.monospacedDigit()).foregroundStyle(Palette.textSecondary)
            if let problem = form.problem {
                Text(problem).font(.footnote).foregroundStyle(Palette.textSecondary)
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { noteButtons(editor, delete: form.delete) }.fixedSize(horizontal: true, vertical: false)
                VStack(alignment: .leading, spacing: 4) { noteButtons(editor, delete: form.delete) }
            }
        } else {
            TalkButton(action: editor.note, send: send)
        }
    }

    @ViewBuilder private func noteButtons(_ editor: PersonStatusProps.Editor, delete: ActionProps?) -> some View {
        TalkButton(action: editor.note, send: send)
        if let cancel = editor.cancel { TalkButton(action: cancel, send: send) }
        if let delete { TalkButton(action: delete, send: send) }
    }
}
