import PenelopeCore
import SwiftUI

struct TalkComposer: View {
    let props: ComposerProps
    let send: EventSink

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let pick = props.pick {
                ScrollView(.horizontal) {
                    HStack(spacing: 6) {
                        TalkButton(action: pick, send: send)
                        ForEach(Array(props.addresses.enumerated()), id: \.offset) { _, address in
                            Button { send(address.event) } label: {
                                Label(address.label, systemImage: "xmark.circle.fill")
                                    .font(.subheadline)
                                    .padding(.horizontal, 10)
                                    .frame(minHeight: 44)
                                    .background(Palette.neutral, in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("\(address.label) を宛先から外す")
                            .disabled(!address.enabled)
                        }
                    }
                }
                .scrollIndicators(.hidden)
            }
            HStack(alignment: .bottom, spacing: 8) {
                TextField("メッセージ", text: Binding(get: { props.text }, set: { send(props.textChanged($0)) }), axis: .vertical)
                    .lineLimit(1...5)
                    .submitLabel(.return)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .frame(minHeight: 44)
                    .background(Palette.neutral, in: RoundedRectangle(cornerRadius: 20))
                    .disabled(!props.enabled)
                TalkButton(action: props.send, send: send, primary: true)
            }
        }
    }
}

struct RecipientSheet: View {
    let props: RecipientPickerProps
    let send: EventSink

    var body: some View {
        NavigationStack {
            List {
                if let empty = props.empty { Text(empty).foregroundStyle(Palette.textSecondary) }
                ForEach(props.choices) { recipient in
                    Button { send(recipient.action.event) } label: {
                        HStack {
                            Text(recipient.action.label)
                            Spacer()
                            Image(systemName: recipient.selected ? "checkmark.circle.fill" : "circle")
                                .accessibilityHidden(true)
                        }
                    }
                    .disabled(!recipient.action.enabled)
                    .accessibilityAddTraits(recipient.selected ? .isSelected : [])
                }
            }
            .navigationTitle("宛先")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(props.close.label) { send(props.close.event) }
                }
            }
        }
        .tint(Palette.text)
        .presentationDetents([.medium, .large])
    }
}

struct FailedSpeechView: View {
    let props: SendFailureProps
    let send: EventSink

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Label(props.notice, systemImage: "exclamationmark.triangle")
                .font(.subheadline.weight(.semibold))
            if props.expanded {
                ScrollView { Text(props.text).font(.subheadline).frame(maxWidth: .infinity, alignment: .leading) }
                    .frame(maxHeight: 96)
            } else {
                Text(props.text).font(.subheadline).lineLimit(3)
            }
            ViewThatFits(in: .horizontal) {
                HStack { actions }
                VStack(alignment: .leading, spacing: 4) { actions }
            }
        }
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.neutral, in: RoundedRectangle(cornerRadius: 10))
    }

    @ViewBuilder private var actions: some View {
        TalkButton(action: props.expand, send: send)
        TalkButton(action: props.retry, send: send)
        TalkButton(action: props.dismiss, send: send)
    }
}
