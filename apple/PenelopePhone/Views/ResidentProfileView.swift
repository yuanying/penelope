import PenelopeCore
import SwiftUI

extension View {
    func residentProfileSheet(_ props: ResidentProfileProps?, send: EventSink) -> some View {
        sheet(isPresented: Binding(get: { props != nil }, set: {
            if !$0, let props { send(props.close.event) }
        })) {
            if let props {
                ResidentProfileView(props: props, send: send)
                    .presentationDetents(props.whereabouts == nil && props.companion == nil ? [.medium, .large] : [.large])
                    .presentationDragIndicator(.visible)
            }
        }
    }
}

struct ProfileAvatarButton<Face: View>: View {
    let action: ActionProps?
    let send: EventSink
    @ViewBuilder let face: () -> Face

    var body: some View {
        if let action {
            Button { send(action.event) } label: { framedFace }
            .buttonStyle(.plain)
            .disabled(!action.enabled)
            .accessibilityLabel(action.label)
        } else {
            framedFace
        }
    }

    private var framedFace: some View {
        face()
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
            .accessibilityHidden(true)
    }
}

private struct ResidentProfileView: View {
    let props: ResidentProfileProps
    let send: EventSink
    @ScaledMetric(relativeTo: .title) private var avatarSize = 80.0

    var body: some View {
        let detailed = props.whereabouts != nil || props.companion != nil
        ScrollView {
            VStack(alignment: detailed ? .leading : .center, spacing: 8) {
                AvatarView(initial: props.initial, media: props.avatar, size: avatarSize, send: send)
                Text(props.name)
                    .font(.title2.bold())
                    .accessibilityAddTraits(.isHeader)
                if let state = props.state {
                    HStack(spacing: 6) {
                        if props.whereabouts != nil { Image(systemName: "circle.fill").font(.caption2).accessibilityHidden(true) }
                        Text(state).font(.subheadline.weight(.medium))
                    }
                }
                if let activity = props.activity { Text(activity).font(.subheadline) }
                if let mood = props.mood { Text(mood).font(.body) }
                if let sleepiness = props.sleepiness {
                    HStack(spacing: 8) {
                        Text("眠気")
                        ProgressView(value: sleepiness.fraction).tint(Palette.accent)
                        Text(sleepiness.text).monospacedDigit()
                    }
                    .font(.subheadline)
                    .foregroundStyle(Palette.textSecondary)
                    .frame(maxWidth: 220)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(sleepiness.accessibilityLabel)
                }
                if let wake = props.wake {
                    VStack(alignment: detailed ? .leading : .center, spacing: 4) {
                        HStack {
                            TalkButton(action: wake.action, send: send)
                            if wake.busy { ProgressView().accessibilityHidden(true) }
                        }
                        if let message = wake.message {
                            Text(message).font(.subheadline).foregroundStyle(Palette.textSecondary)
                        }
                    }
                }
                if let location = props.location {
                    Text(location).font(.subheadline).foregroundStyle(Palette.textSecondary)
                }
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { actions }.fixedSize(horizontal: true, vertical: false)
                    VStack(spacing: 8) { actions }
                }
                if let companion = props.companion {
                    CompanionBand(props: companion, send: send)
                        .padding(.top, 8)
                }
                if let whereabouts = props.whereabouts {
                    WhereaboutsView(props: whereabouts, send: send)
                        .padding(.top, 12)
                        .multilineTextAlignment(.leading)
                }
            }
            .multilineTextAlignment(detailed ? .leading : .center)
            .frame(maxWidth: 480, alignment: detailed ? .leading : .center)
            .padding(.horizontal, 20)
            .padding(.bottom, 16)
            .frame(maxWidth: .infinity)
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            HStack {
                Spacer()
                Button { send(props.close.event) } label: {
                    Image(systemName: "xmark")
                        .font(.subheadline.weight(.semibold))
                        .frame(width: 44, height: 44)
                        .background(Palette.neutral, in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(props.close.label)
            }
            .padding(.horizontal, 16)
            .padding(.top, 14)
            .background(props.whereabouts == nil ? Palette.surface : Palette.background)
        }
        .foregroundStyle(Palette.text)
        .background((props.whereabouts == nil ? Palette.surface : Palette.background).ignoresSafeArea())
        .alert(props.wake?.confirmation?.title ?? "", isPresented: .constant(props.wake?.confirmation != nil),
            presenting: props.wake?.confirmation) { confirmation in
            if let confirm = confirmation.confirm {
                Button(confirm.label) { send(confirm.event) }
            }
            Button(confirmation.dismiss.label, role: .cancel) { send(confirmation.dismiss.event) }
        } message: { confirmation in
            Text(confirmation.message)
        }
    }

    @ViewBuilder private var actions: some View {
        if let direct = props.direct { ConversationButton(props: direct, send: send) }
        if let personalPage = props.personalPage { TalkButton(action: personalPage, send: send) }
    }
}
