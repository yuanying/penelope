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
                else { Image(systemName: "chevron.down").font(.caption.weight(.semibold)) }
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

struct OwnerConfirmation<Content: View>: View {
    let title: String
    let confirm: ActionProps
    let dismiss: ActionProps
    let send: EventSink
    @ViewBuilder let content: () -> Content

    var body: some View {
        ZStack {
            Color.black.opacity(0.7).ignoresSafeArea()
                .onTapGesture { send(dismiss.event) }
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
        .accessibilityAction(.escape) { send(dismiss.event) }
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(title).font(.headline).accessibilityAddTraits(.isHeader)
            content().font(.subheadline).foregroundStyle(Palette.textSecondary)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { buttons }.fixedSize(horizontal: true, vertical: false)
                VStack(spacing: 8) { buttons }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .foregroundStyle(Palette.text)
        .padding(20)
    }

    @ViewBuilder private var buttons: some View {
        Button(dismiss.label) { send(dismiss.event) }
            .buttonStyle(.plain).frame(minHeight: 44)
        Button { send(confirm.event) } label: {
            Text(confirm.label).fontWeight(.semibold)
                .foregroundStyle(Palette.onAccent)
                .padding(.horizontal, 12).frame(minHeight: 44)
                .background(Palette.accent, in: .rect(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .disabled(!confirm.enabled)
        .opacity(confirm.enabled ? 1 : 0.5)
    }
}
