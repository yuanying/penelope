import PenelopeCore
import SwiftUI

struct ApprovalEntryView: View {
    let props: ApprovalEntryProps
    let send: EventSink

    var body: some View {
        Button { send(props.action.event) } label: {
            HStack(spacing: 6) {
                Label(props.action.label, systemImage: "checkmark.seal")
                if let count = props.count {
                    HStack(spacing: 3) {
                        if props.urgent { Image(systemName: "clock") }
                        Text(count)
                    }
                    .font(.caption.bold()).padding(.horizontal, 7).padding(.vertical, 3)
                    .foregroundStyle(props.urgent ? Palette.onWarningMuted : Palette.onAccent)
                    .background(props.urgent ? Palette.warningMuted : Palette.accent, in: Capsule())
                }
            }
            .font(.subheadline.weight(.semibold))
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(props.accessibilityLabel)
        .help(props.accessibilityLabel)
    }
}

struct ApprovalBannerView: View {
    let props: ApprovalBannerProps
    let send: EventSink

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack { Text(props.message); actions }.fixedSize(horizontal: true, vertical: false)
            VStack { Text(props.message); actions }
        }
        .font(.subheadline).foregroundStyle(Palette.onInfoMuted)
        .padding(.horizontal, 12).frame(maxWidth: .infinity).background(Palette.infoMuted)
    }

    private var actions: some View {
        HStack(spacing: 16) {
            Button(props.open.label) { send(props.open.event) }.bold()
            Button(props.dismiss.label) { send(props.dismiss.event) }
        }
        .buttonStyle(.plain).frame(minHeight: 44)
    }
}

struct ApprovalView: View {
    let props: ApprovalProps
    let header: EventSink
    let list: EventSink
    let detail: EventSink

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Label("承認の窓口", systemImage: "checkmark.seal").font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                TalkButton(action: props.close, send: header)
            }
            .padding(.horizontal, 16).padding(.vertical, 8).background(Palette.surface)
            Divider()
            ScrollViewReader { proxy in
                ScrollView {
                    content.padding(16)
                }
                .onChange(of: props.detail?.checkScope != nil, initial: true) { _, visible in
                    if visible { proxy.scrollTo("confirm", anchor: .bottom) }
                }
            }
            .id(props.back == nil ? "list" : props.detail?.receipt == nil ? "request" : "receipt")
        }
        .foregroundStyle(Palette.text).background(Palette.background.ignoresSafeArea()).tint(Palette.text)
    }

    private var content: some View {
        LazyVStack(alignment: .leading, spacing: 12) {
            if let back = props.back {
                Button { header(back.event) } label: {
                    Label(back.label, systemImage: "chevron.left").font(.subheadline.bold()).frame(minHeight: 44)
                }
            }
            if let reload = props.reload { TalkButton(action: reload, send: header) }
            if let message = props.message { Text(message).font(.subheadline).foregroundStyle(Palette.textSecondary) }
            if let item = props.detail {
                ApprovalDetailView(props: item, send: detail)
            } else if !props.tabs.isEmpty {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 6) { tabs }.fixedSize(horizontal: true, vertical: false)
                    VStack(alignment: .leading, spacing: 4) { tabs }
                }
                if let hint = props.hint { Text(hint).font(.caption).foregroundStyle(Palette.textSecondary) }
                ForEach(props.rows) { row in
                    Button { list(row.show) } label: {
                        VStack(alignment: .leading, spacing: 8) {
                            ApprovalRequesterView(row: row, send: list)
                            Text(row.title).font(.headline)
                            Text(row.summary).font(.subheadline)
                            HStack {
                                Text(row.status).font(.subheadline.weight(.medium))
                                Spacer()
                                Image(systemName: "chevron.right").font(.caption)
                            }
                            .foregroundStyle(Palette.textSecondary)
                        }
                        .approvalCard()
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private var tabs: some View {
        ForEach(props.tabs, id: \.action.label) { tab in
            Button { list(tab.action.event) } label: {
                Text(tab.action.label).font(.subheadline.bold()).frame(minHeight: 44).padding(.horizontal, 10)
                    .foregroundStyle(tab.selected ? Palette.onAccent : Palette.text)
                    .background(tab.selected ? Palette.accent : Palette.surface, in: .rect(cornerRadius: 10))
            }
            .buttonStyle(.plain).accessibilityAddTraits(tab.selected ? .isSelected : [])
        }
    }
}

private struct ApprovalRequesterView: View {
    let row: ApprovalProps.Row
    let send: EventSink

    var body: some View {
        HStack(spacing: 8) {
            AvatarView(initial: row.initial, media: row.avatar, size: 32, send: send)
            Text(row.name).font(.subheadline.bold())
            Text(row.source).font(.subheadline).foregroundStyle(Palette.textSecondary)
        }
    }
}

private struct ApprovalDetailView: View {
    let props: ApprovalProps.Detail
    let send: EventSink

    var body: some View {
        ApprovalRequesterView(row: props.row, send: send)
        if let receipt = props.receipt {
            VStack(alignment: .leading, spacing: 8) {
                Text(receipt.answer).font(.headline).accessibilityAddTraits(.isHeader)
                if let time = receipt.answeredAt { Text(time) }
                Text(receipt.outcome).bold()
                if let reason = receipt.reason { Text(reason) }
                Text(receipt.delivery)
                if let scope = receipt.scope {
                    Text("回答時の範囲").bold()
                    Text(scope)
                    Text("今も有効かは家では分かりません。家からは取り消せません。").foregroundStyle(Palette.textSecondary)
                }
            }
            .font(.subheadline).approvalCard()
        }
        VStack(alignment: .leading, spacing: 4) {
            Text("依頼日時　\(props.requested)")
            Text("回答期限　\(props.expires)")
        }
        .monospacedDigit().font(.subheadline).foregroundStyle(Palette.textSecondary)
        VStack(alignment: .leading, spacing: 10) {
            Text(props.asker).font(.subheadline).foregroundStyle(Palette.textSecondary)
            Text(props.question).font(.headline)
            Text(props.row.title).bold()
            ForEach(props.fields.indices, id: \.self) { i in
                VStack(alignment: .leading, spacing: 2) {
                    Text(props.fields[i].label).font(.caption).foregroundStyle(Palette.textSecondary)
                    Text(props.fields[i].value)
                }
            }
        }
        .approvalCard()
        Text(props.effect).font(.subheadline).foregroundStyle(Palette.onInfoMuted)
            .padding(12).frame(maxWidth: .infinity, alignment: .leading).background(Palette.infoMuted, in: .rect(cornerRadius: 12))
        if !props.choices.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(props.choices, id: \.action.label) { choice in
                    option(choice, symbol: choice.selected ? "largecircle.fill.circle" : "circle")
                }
                if let reason = props.unavailable { Text(reason).font(.subheadline).foregroundStyle(Palette.textSecondary) }
                if let check = props.checkScope {
                    Divider()
                    option(check, symbol: check.selected ? "checkmark.square.fill" : "square")
                }
            }
            .approvalCard()
            if let confirm = props.confirm {
                Button { send(confirm.event) } label: {
                    Text(confirm.label).font(.subheadline.bold()).padding(14).frame(maxWidth: .infinity, minHeight: 48)
                        .foregroundStyle(Palette.onAccent).background(Palette.accent, in: .rect(cornerRadius: 12))
                }
                .buttonStyle(.plain).disabled(!confirm.enabled).opacity(confirm.enabled ? 1 : 0.45)
                .id("confirm")
            }
        }
    }

    private func option(_ option: ApprovalProps.Option, symbol: String) -> some View {
        Button { send(option.action.event) } label: {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: symbol).foregroundStyle(option.selected ? Palette.info : Palette.textSecondary)
                VStack(alignment: .leading, spacing: 6) {
                    Text(option.action.label).font(.body.weight(.medium))
                    if let scope = option.scope { Text(scope).font(.subheadline).foregroundStyle(Palette.textSecondary) }
                }
            }
            .padding(.vertical, 10).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityAddTraits(option.selected ? .isSelected : [])
    }
}

private extension View {
    func approvalCard() -> some View {
        padding(14).frame(maxWidth: .infinity, alignment: .leading).background(Palette.surface, in: .rect(cornerRadius: 14))
    }
}
