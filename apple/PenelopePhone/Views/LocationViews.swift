import PenelopeCore
import SwiftUI

struct LocationSettingsView: View {
    let props: LocationSettingsProps
    let send: EventSink

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("居場所の共有").font(.headline).accessibilityAddTraits(.isHeader)
            Toggle(props.toggle.label, isOn: Binding(get: { props.enabled }, set: { _ in send(props.toggle.event) }))
                .tint(Palette.accent)
                .disabled(!props.toggle.enabled)
            Text("外出中にアプリを閉じていても家に居場所を送るには、位置情報の「常に」の許可が必要です。地名を調べるために位置を Apple に送ります。")
                .font(.subheadline)
                .foregroundStyle(Palette.textSecondary)
            if let notice = props.notice {
                Text(notice).font(.subheadline).foregroundStyle(Palette.textSecondary)
            }
            if let action = props.openSystemSettings { TalkButton(action: action, send: send) }
            if let action = props.retryStop { TalkButton(action: action, send: send) }
            Divider()
            Text("端末").font(.headline).accessibilityAddTraits(.isHeader)
            if let sender = props.senderName {
                VStack(alignment: .leading, spacing: 3) {
                    Text(sender).font(.subheadline.weight(.medium))
                    Label("居場所の送り手", systemImage: "iphone")
                        .font(.footnote)
                        .foregroundStyle(Palette.textSecondary)
                }
                .accessibilityElement(children: .combine)
            }
            TalkButton(action: props.devicesOnWeb, send: send)
        }
    }
}

struct WhereaboutsView: View {
    let props: WhereaboutsProps
    let send: EventSink

    var body: some View {
        VStack(spacing: 14) {
            VStack(alignment: .leading, spacing: 12) {
                heading("居場所", note: "自分にだけ見えています")
                VStack(alignment: .leading, spacing: 4) {
                    if props.known {
                        Label(props.name, systemImage: "mappin")
                            .font(.title2.bold())
                    } else {
                        Text(props.name).font(.title3.weight(.semibold)).foregroundStyle(Palette.textSecondary)
                    }
                    note(props.detail)
                }
                Divider()
                VStack(alignment: .leading, spacing: 5) {
                    note("伝わる相手")
                    if !props.recipients.isEmpty {
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 4) {
                                ForEach(props.recipients) { person in
                                    AvatarView(initial: person.initial, media: person.avatar, size: 24, send: send)
                                }
                            }
                            .fixedSize()
                            .accessibilityHidden(true)
                        }
                        Text(props.recipientNames).font(.subheadline)
                    }
                    note("自分のエージェントだけです。ほかの人には見えません。")
                }
                VStack(alignment: .leading, spacing: 5) {
                    note("送り手")
                    Label(props.sender, systemImage: "iphone").font(.subheadline)
                    note("送り手は家のアプリの設定で切り替えます。")
                }
            }
            .modifier(LocationCard())

            VStack(alignment: .leading, spacing: 10) {
                heading("座標を頼んだ記録", note: "30 日分")
                note("普段は地名が伝わります。座標はエージェントが頼んだときだけ渡り、ここに記録が残ります。")
                if let message = props.readsMessage { note(message) }
                ForEach(props.reads) { read in
                    HStack(spacing: 8) {
                        AvatarView(initial: String(read.name.prefix(1)), media: read.avatar, size: 24, send: send)
                            .accessibilityHidden(true)
                        Text(read.name).font(.subheadline.weight(.semibold))
                        Spacer(minLength: 4)
                        note(read.time).monospacedDigit()
                    }
                    .accessibilityElement(children: .combine)
                }
                if let action = props.readsAction { TalkButton(action: action, send: send) }
            }
            .modifier(LocationCard())
        }
    }

    private func heading(_ title: String, note detail: String) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline) {
                Text(title).font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                note(detail)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.headline).accessibilityAddTraits(.isHeader)
                note(detail)
            }
        }
    }

    private func note(_ text: String) -> Text {
        Text(text).font(.subheadline).foregroundColor(Palette.textSecondary)
    }
}

private struct LocationCard: ViewModifier {
    func body(content: Content) -> some View {
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .background(Palette.surface, in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.border) }
    }
}
