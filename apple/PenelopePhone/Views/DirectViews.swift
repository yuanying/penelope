import PenelopeCore
import SwiftUI

struct AccountBarView: View {
    let props: AccountBarProps
    let send: EventSink

    var body: some View {
        VStack(spacing: 0) {
            Divider()
            HStack(spacing: 0) {
                ProfileAvatarButton(action: props.profile, send: send) {
                    AvatarView(initial: props.initial, media: props.avatar, size: 32, send: send)
                        .frame(minHeight: 44)
                }
                .frame(maxWidth: .infinity)
                if let approvals = props.approvals {
                    ApprovalEntryView(props: approvals, send: send)
                        .foregroundStyle(approvals.selected ? Palette.text : Palette.textSecondary)
                        .accessibilityAddTraits(approvals.selected ? .isSelected : [])
                }
                if let direct = props.direct {
                    entry(direct, icon: "lock")
                        .foregroundStyle(props.viewingDM ? Palette.text : Palette.textSecondary)
                        .accessibilityAddTraits(props.viewingDM ? .isSelected : [])
                }
            }
            .buttonStyle(.plain)
            .frame(maxWidth: 600)
            .padding(.vertical, 2)
        }
        .foregroundStyle(Palette.text)
        .background(Palette.background)
    }

    private func entry(_ link: ConversationLabelProps, icon: String) -> some View {
        Button { send(link.action.event) } label: {
            HStack(spacing: 5) {
                Label(link.action.label, systemImage: icon).font(.subheadline.weight(.semibold))
                if let unread = link.unread { UnreadBadge(props: unread) }
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
        }
        .disabled(!link.action.enabled)
    }
}

struct DMListView: View {
    let props: DMListProps
    let header: EventSink
    let rows: EventSink

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                section("家に住んでいる", props.residents)
                section("家を離れている", props.detached)
            }
            .padding(16)
            .frame(maxWidth: 600)
        }
        .foregroundStyle(Palette.text)
        .background(Palette.background.ignoresSafeArea())
        .navigationBarBackButtonHidden()
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Label("DM", systemImage: "lock")
                    .labelStyle(.titleAndIcon)
                    .font(.headline)
                    .accessibilityAddTraits(.isHeader)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button { header(props.close.event) } label: { Label(props.close.label, systemImage: "xmark") }
            }
        }
    }

    @ViewBuilder
    private func section(_ title: String, _ contacts: [DMListProps.Row]) -> some View {
        if !contacts.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                Text(title).font(.headline).accessibilityAddTraits(.isHeader)
                ForEach(contacts) { contact in
                    Button { rows(contact.open.event) } label: {
                        HStack(spacing: 12) {
                            AvatarView(initial: contact.initial, media: contact.avatar, size: 40, send: rows)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(contact.name).font(.body.weight(.semibold))
                                Text(contact.detail).font(.subheadline).foregroundStyle(Palette.textSecondary)
                            }
                            Spacer(minLength: 0)
                            if let unread = contact.unread { UnreadBadge(props: unread) }
                            Image(systemName: "chevron.right").font(.caption).accessibilityHidden(true)
                        }
                        .padding(14)
                        .modifier(TileStyle())
                        .contentShape(Rectangle())
                        .multilineTextAlignment(.leading)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }
}

struct ResidenceView: View {
    let props: ResidenceProps
    let send: EventSink

    var body: some View {
        VStack(alignment: .trailing, spacing: 4) {
            HStack {
                if let page = props.personalPage {
                    Button { send(page.event) } label: {
                        Label(page.label, systemImage: "arrow.up.right.square")
                            .font(.footnote)
                            .frame(minHeight: 44)
                    }
                }
                Spacer(minLength: 0)
                ForEach(props.actions, id: \.label) { action in
                    TalkButton(action: action, send: send)
                }
            }
            if let message = props.message {
                Text(message).font(.footnote).foregroundStyle(Palette.textSecondary)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .trailing)
        .background(Palette.surface)
        .alert(props.confirmation?.title ?? "", isPresented: .constant(props.confirmation != nil),
            presenting: props.confirmation
        ) { alert in
            if let confirm = alert.confirm {
                Button(confirm.label, role: alert.destructive ? .destructive : nil) { send(confirm.event) }
            }
            Button(alert.dismiss.label, role: .cancel) { send(alert.dismiss.event) }
        } message: { alert in
            Text(alert.message)
        }
    }
}
