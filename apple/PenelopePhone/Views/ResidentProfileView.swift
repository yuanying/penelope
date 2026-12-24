import PenelopeCore
import SwiftUI

extension View {
    func residentProfileSheet(_ props: ResidentProfileProps?, send: EventSink, statusEvents: EventSink,
        ownerEvents: EventSink, camera: CameraPresentation) -> some View {
        sheet(isPresented: Binding(get: { props != nil }, set: {
            if !$0, let props { send(props.close.event) }
        })) {
            if let props {
                ResidentProfileView(props: props, send: send, statusEvents: statusEvents, ownerEvents: ownerEvents)
                    .houseCamera(camera)
                    .presentationDetents(props.whereabouts == nil && props.companion == nil && props.outfit == nil
                        && props.direct == nil && props.personStatus?.editor == nil ? [.medium, .large] : [.large])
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

struct OutfitSampleView: View {
    let media: MediaProps?
    let send: EventSink
    var width: CGFloat = 52
    var height: CGFloat = 60

    var body: some View {
        Group {
            if let data = media?.data, let image = UIImage(data: data) {
                Image(uiImage: image).resizable().scaledToFit()
            } else {
                Image(systemName: "person.crop.rectangle").foregroundStyle(.secondary)
            }
        }
        .frame(width: width, height: height)
        .task(id: media?.load) { if let event = media?.load { send(event) } }
        .accessibilityLabel("見本")
    }
}

private struct ResidentProfileView: View {
    let props: ResidentProfileProps
    let send: EventSink
    let statusEvents: EventSink
    let ownerEvents: EventSink
    @ScaledMetric(relativeTo: .title) private var avatarSize = 80.0

    var body: some View {
        let ownDetails = props.whereabouts != nil || props.personStatus?.editor != nil
        let detailed = ownDetails || props.direct != nil || props.companion != nil
        let background = ownDetails || props.direct != nil ? Palette.background : Palette.surface
        ScrollView {
            VStack(alignment: detailed ? .leading : .center, spacing: 8) {
                AvatarView(initial: props.initial, media: props.avatar, size: avatarSize, send: send)
                Text(props.name)
                    .font(.title2.bold())
                    .accessibilityAddTraits(.isHeader)
                if let state = props.state {
                    HStack(spacing: 6) {
                        if props.showsConnectionDot { Image(systemName: "circle.fill").font(.caption2).accessibilityHidden(true) }
                        Text(state).font(.subheadline.weight(.medium))
                    }
                }
                if let status = props.personStatus {
                    PersonStatusView(props: status, send: statusEvents)
                }
                if let activity = props.activity { Text(activity).font(.subheadline) }
                if let mood = props.mood {
                    HStack(spacing: 8) {
                        if let face = props.moodFace {
                            AvatarView(initial: props.initial, media: face, size: 28, send: send)
                                .accessibilityHidden(true)
                        }
                        Text(mood).font(.body)
                    }
                }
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
                if let outfit = props.outfit {
                    HStack(spacing: 12) {
                        if let sample = outfit.sample {
                            OutfitSampleView(media: sample, send: send, width: 76, height: 100)
                                .padding(6)
                                .background(Palette.surface, in: .rect(cornerRadius: 9))
                                .overlay(alignment: .topLeading) {
                                    Text("見本").font(.caption2.bold()).padding(5).accessibilityHidden(true)
                                }
                        }
                        VStack(alignment: .leading, spacing: 4) {
                            Text("いまの服").font(.caption).foregroundStyle(Palette.textSecondary)
                            Text(outfit.name).font(.subheadline.weight(.semibold))
                            if let changed = outfit.changed { Text(changed).font(.caption).foregroundStyle(Palette.textSecondary) }
                            if let camera = props.camera { TalkButton(action: camera, send: send) }
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(12)
                    .background(Palette.neutral, in: .rect(cornerRadius: 12))
                }
                if props.outfit == nil, let camera = props.camera { TalkButton(action: camera, send: send) }
                if let sleep = props.sleep {
                    HStack {
                        TalkButton(action: sleep.action, send: ownerEvents)
                        if sleep.busy { ProgressView().accessibilityHidden(true) }
                    }
                    if let message = sleep.message {
                        Text(message).font(.subheadline).foregroundStyle(Palette.textSecondary)
                    }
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
                if let adjustment = props.sleepAdjustment {
                    Text(adjustment).font(.subheadline).foregroundStyle(Palette.textSecondary)
                }
                if let approval = props.approval { TalkButton(action: approval, send: send) }
                if let location = props.location {
                    Text(location).font(.subheadline).foregroundStyle(Palette.textSecondary)
                }
                if let move = props.move { MoveControlView(props: move, send: ownerEvents) }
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
            .background(background)
        }
        .foregroundStyle(Palette.text)
        .background(background.ignoresSafeArea())
        .accessibilityHidden(props.sleep?.confirmation != nil || props.move?.confirmation != nil)
        .overlay {
            if let form = props.sleep?.confirmation {
                OwnerConfirmation(title: form.title, confirm: form.confirm, dismiss: form.dismiss, send: ownerEvents) {
                    Text("今の作業を終えてから、記憶を整理して眠ります。")
                    VStack(alignment: .leading, spacing: 6) {
                        Text("起きる時刻").font(.subheadline.weight(.medium))
                        DatePicker("起きる時刻", selection: Binding(get: { form.wakeAt }, set: { ownerEvents(form.changeTime($0)) }))
                            .labelsHidden()
                    }
                    Text(form.hint).foregroundStyle(form.confirm.enabled ? Palette.textSecondary : Palette.danger)
                }
            } else if let alert = props.move?.confirmation, let confirm = alert.confirm {
                OwnerConfirmation(title: alert.title, confirm: confirm, dismiss: alert.dismiss, send: ownerEvents) {
                    Text(alert.message)
                }
            }
        }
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
