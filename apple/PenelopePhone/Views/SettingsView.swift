import PenelopeCore
import SwiftUI

struct SettingsView: View {
    let props: SettingsProps
    let send: EventSink

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                if let submit = props.submit {
                    Image(systemName: "house")
                        .font(.title2.weight(.medium))
                        .padding(12)
                        .background(Palette.neutral, in: RoundedRectangle(cornerRadius: 12))
                        .accessibilityHidden(true)
                    Text("家をつなぐ")
                        .font(.largeTitle.bold())
                        .accessibilityAddTraits(.isHeader)
                    Text("家の Web を開くときの URL を入力してください。確認できたら、GitHub でログインします。")
                        .foregroundStyle(Palette.textSecondary)
                    VStack(alignment: .leading, spacing: 8) {
                        Text("家の URL").font(.subheadline.weight(.semibold))
                        TextField(
                            "家の URL",
                            text: Binding(get: { props.address }, set: { send(.addressChanged($0)) }),
                            prompt: Text("https://example.com").foregroundStyle(Palette.textSecondary)
                        )
                        .textContentType(.URL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.go)
                        .disabled(props.busy)
                        .padding(12)
                        .background(Palette.background, in: RoundedRectangle(cornerRadius: 10))
                        .overlay {
                            RoundedRectangle(cornerRadius: 10)
                                .strokeBorder(props.problem == nil ? Palette.border : Palette.danger)
                        }
                        .onSubmit { if submit.enabled { send(submit.event) } }
                        if let problem = props.problem {
                            ProblemLabel(text: problem)
                        }
                    }
                    PrimaryAction(props: submit, send: send, busy: props.busy)
                } else if let remove = props.remove {
                    if let location = props.location {
                        LocationSettingsView(props: location, send: send)
                        Divider()
                    }
                    Text("接続先の家")
                        .font(.headline)
                        .accessibilityAddTraits(.isHeader)
                    Text(props.address)
                        .foregroundStyle(Palette.textSecondary)
                        .textSelection(.enabled)
                    Button(remove.label, role: .destructive) { send(remove.event) }
                        .disabled(!remove.enabled)
                        .frame(minHeight: 44)
                }
            }
            .padding(20)
            .frame(maxWidth: 520, alignment: .leading)
            .background(Palette.surface, in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.border) }
            .padding(20)
            .frame(maxWidth: .infinity)
        }
        .background(Palette.background.ignoresSafeArea())
        .foregroundStyle(Palette.text)
    }
}

struct LoginView: View {
    let props: LoginProps
    let header: EventSink
    let send: EventSink

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack(alignment: .top) {
                    Image(systemName: "door.left.hand.closed")
                        .font(.title2.weight(.medium))
                        .padding(12)
                        .background(Palette.neutral, in: RoundedRectangle(cornerRadius: 12))
                        .accessibilityHidden(true)
                    Spacer()
                    SettingsButton(action: props.settings, send: header)
                }
                Text("家にログイン")
                    .font(.largeTitle.bold())
                    .accessibilityAddTraits(.isHeader)
                Text(props.address)
                    .foregroundStyle(Palette.textSecondary)
                Text("この家に登録されている GitHub アカウントでログインしてください。")
                    .foregroundStyle(Palette.textSecondary)
                if let problem = props.problem { ProblemLabel(text: problem) }
                PrimaryAction(props: props.signIn, send: send, busy: props.busy)
            }
            .padding(20)
            .frame(maxWidth: 520, alignment: .leading)
            .background(Palette.surface, in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.border) }
            .padding(20)
            .frame(maxWidth: .infinity)
        }
        .background(Palette.background.ignoresSafeArea())
        .foregroundStyle(Palette.text)
    }
}

struct SettingsButton: View {
    let action: ActionProps
    let send: EventSink

    var body: some View {
        Button { send(action.event) } label: {
            Image(systemName: "gearshape")
                .font(.title3)
                .frame(width: 44, height: 44)
                .background(Palette.surface, in: RoundedRectangle(cornerRadius: 10))
                .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(Palette.border) }
        }
        .buttonStyle(.plain)
        .disabled(!action.enabled)
        .accessibilityLabel(action.label)
    }
}

private struct PrimaryAction: View {
    let props: ActionProps
    let send: EventSink
    let busy: Bool

    var body: some View {
        Button { send(props.event) } label: {
            HStack {
                if busy { ProgressView().tint(Palette.onAccent).accessibilityHidden(true) }
                Text(props.label).fontWeight(.semibold)
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .padding(.horizontal, 12)
            .foregroundStyle(props.enabled || busy ? Palette.onAccent : Palette.textSecondary)
            .background(props.enabled || busy ? Palette.accent : Palette.neutral, in: RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .disabled(!props.enabled)
    }
}

private struct ProblemLabel: View {
    let text: String

    var body: some View {
        Label(text, systemImage: "exclamationmark.circle.fill")
            .font(.subheadline)
            .foregroundStyle(Palette.text)
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.warningMuted, in: RoundedRectangle(cornerRadius: 10))
            .accessibilityAddTraits(.updatesFrequently)
    }
}
