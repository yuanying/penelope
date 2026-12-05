import PenelopeCore
import SwiftUI

struct PersonStatusView: View {
    let props: PersonStatusProps
    let send: EventSink

    var body: some View {
        if props.editor != nil { content.modifier(ProfileCard()) }
        else { content }
    }

    private var content: some View {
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
            if let note = props.note {
                if props.sleep != nil { Divider() }
                VStack(alignment: .leading, spacing: 6) {
                    heading("一言")
                    if props.editor?.noteForm == nil {
                        Text(note).font(.subheadline)
                        if let written = props.writtenAt {
                            Text(written).font(.caption).foregroundStyle(Palette.textSecondary)
                        }
                    }
                    if let editor = props.editor { noteActions(editor) }
                }
            }
            if let editor = props.editor {
                if editor.busy { ProgressView().accessibilityLabel("更新しています…") }
                if let problem = editor.problem { ProblemLabel(text: problem) }
            }
        }
        .multilineTextAlignment(.leading)
    }

    private func heading(_ label: String) -> some View {
        Text(label).font(.headline).accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder private func sleepActions(_ editor: PersonStatusProps.Editor) -> some View {
        if let form = editor.sleepForm {
            if let plan = form.optionalPlan {
                Toggle(plan.label, isOn: Binding(get: { form.wakeAt != nil }, set: { _ in send(plan.event) }))
                    .tint(Palette.switchOn)
                    .disabled(!plan.enabled)
            }
            if let wakeAt = form.wakeAt {
                DatePicker("起きる予定", selection: Binding(get: { wakeAt }, set: { send(.personStatusWakeTimeChanged($0)) }))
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
        if let change = editor.changeWakePlan { TalkButton(action: change, send: send) }
        if let form = editor.sleepForm {
            if let cancel = editor.cancel { TalkButton(action: cancel, send: send) }
            if let clear = form.clearPlan { TalkButton(action: clear, send: send) }
        }
    }

    @ViewBuilder private func noteActions(_ editor: PersonStatusProps.Editor) -> some View {
        if let form = editor.noteForm {
            TextField("今の様子をひとことで", text: Binding(get: { form.text }, set: { send(.personStatusNoteChanged($0)) }))
                .textFieldStyle(.roundedBorder)
                .accessibilityLabel("一言")
                .disabled(!editor.inputEnabled)
            Text(form.count).font(.caption.monospacedDigit()).foregroundStyle(Palette.textSecondary)
            if let problem = form.problem { ProblemLabel(text: problem) }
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
