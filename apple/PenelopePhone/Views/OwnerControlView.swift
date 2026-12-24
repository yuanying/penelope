import PenelopeCore
import SwiftUI

struct MoveControlView: View {
    let props: MoveControlProps
    let send: EventSink

    var body: some View {
        Button { send(props.action.event) } label: {
            HStack(spacing: 8) {
                Text(props.action.label).font(.subheadline.weight(.semibold))
                if props.busy { ProgressView() }
                else {
                    Image(systemName: "chevron.down").font(.caption.weight(.semibold)).accessibilityHidden(true)
                }
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .background(Palette.neutral, in: .rect(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .disabled(!props.action.enabled)
        .opacity(props.action.enabled ? 1 : 0.5)
        .popover(isPresented: Binding(get: { props.rooms != nil }, set: {
            if !$0, props.rooms != nil { send(props.dismiss.event) }
        })) {
            ViewThatFits(in: .vertical) {
                rooms.fixedSize(horizontal: false, vertical: true)
                ScrollView { rooms }
            }
            .frame(idealWidth: 240)
            .presentationCompactAdaptation(.popover)
        }
        if let message = props.message {
            Text(message).font(.subheadline).foregroundStyle(Palette.textSecondary)
        }
    }

    private var rooms: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array((props.rooms ?? []).enumerated()), id: \.offset) { _, room in
                Button { send(room.event) } label: {
                    Text(room.label)
                        .multilineTextAlignment(.leading)
                        .padding(.horizontal, 16)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!room.enabled)
                .foregroundStyle(room.enabled ? Palette.text : Palette.textSecondary)
            }
        }
        .padding(.vertical, 8)
    }
}

struct SleepConfirmation: View {
    enum Focus: Hashable { case action, heading }

    let form: SleepControlProps.Confirmation
    let send: EventSink
    let focus: AccessibilityFocusState<Focus?>.Binding

    var body: some View {
        ZStack {
            Color.black.opacity(0.7).ignoresSafeArea()
                .onTapGesture { send(form.dismiss.event) }
                .accessibilityHidden(true)
            ViewThatFits(in: .vertical) {
                card.fixedSize(horizontal: false, vertical: true)
                ScrollView { card }
            }
            .frame(maxWidth: 400)
            .background(Palette.surface, in: .rect(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(Palette.border) }
            .padding(16)
        }
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(form.title).font(.headline).accessibilityAddTraits(.isHeader)
                .accessibilityFocused(focus, equals: .heading)
            Group {
                Text("今の作業を終えてから、記憶を整理して眠ります。")
                VStack(alignment: .leading, spacing: 6) {
                    Text("起きる時刻").font(.subheadline.weight(.medium))
                    DatePicker("起きる時刻", selection: Binding(get: { form.wakeAt }, set: { send(form.changeTime($0)) }))
                        .labelsHidden()
                }
                Text(form.hint).foregroundStyle(form.confirm.enabled ? Palette.textSecondary : Palette.danger)
            }
            .font(.subheadline)
            .foregroundStyle(Palette.textSecondary)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { buttons }.fixedSize(horizontal: true, vertical: false)
                VStack(spacing: 8) { buttons }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .foregroundStyle(Palette.text)
        .padding(20)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) { send(form.dismiss.event) }
    }

    @ViewBuilder private var buttons: some View {
        Button(form.dismiss.label) { send(form.dismiss.event) }
            .buttonStyle(.plain).frame(minHeight: 44)
        Button { send(form.confirm.event) } label: {
            Text(form.confirm.label).fontWeight(.semibold)
                .foregroundStyle(Palette.onAccent)
                .padding(.horizontal, 12).frame(minHeight: 44)
                .background(Palette.accent, in: .rect(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .disabled(!form.confirm.enabled)
        .opacity(form.confirm.enabled ? 1 : 0.5)
    }
}
