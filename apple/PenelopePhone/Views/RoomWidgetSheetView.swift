import PenelopeCore
import SwiftUI

struct WidgetEntryView: View {
    let props: WidgetEntryProps
    let send: EventSink

    var body: some View {
        Button { send(props.open) } label: {
            HStack(spacing: 7) {
                Text(props.label).fontWeight(.semibold).layoutPriority(1)
                AvatarView(initial: String(props.author.prefix(1)), media: props.avatar, size: 24, send: send)
                Text(props.title).frame(maxWidth: .infinity, alignment: .leading)
                if let change = props.change {
                    Text(change).font(.caption).foregroundStyle(Palette.info).layoutPriority(1)
                }
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(Palette.textSecondary)
            }
            .font(.footnote).lineLimit(1)
            .padding(.horizontal, 12).frame(minHeight: 44).background(Palette.surface)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(props.accessibilityLabel)
    }
}

struct RoomWidgetSheetView: View {
    let props: RoomWidgetSheetProps
    let send: EventSink
    let frames: EventSink

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(props.title).font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                Button { send(props.close) } label: {
                    Image(systemName: "xmark").frame(width: 44, height: 44)
                }
                .accessibilityLabel("置きものを閉じる")
            }
            .padding(.leading, 16).padding(.trailing, 6).padding(.top, 8)
            Divider()
            ScrollViewReader { proxy in
                List {
                    VStack(alignment: .leading, spacing: 12) {
                        Text(props.note).font(.footnote).foregroundStyle(Palette.textSecondary)
                        if let error = props.error { Text(error).foregroundStyle(Palette.danger) }
                        if let retry = props.retry { TalkButton(action: retry, send: send) }
                        if props.showsIndex { index }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .listRowInsets(EdgeInsets(top: 12, leading: 12, bottom: 6, trailing: 12))
                    .listRowBackground(Color.clear).listRowSeparator(.hidden)
                    ForEach(props.frames) { frame in
                        WidgetFrameView(props: frame, send: frames)
                            .listRowInsets(EdgeInsets(top: 6, leading: 12, bottom: 6, trailing: 12))
                            .listRowBackground(Color.clear).listRowSeparator(.hidden)
                            .moveDisabled(!props.movable)
                    }
                    .onMove { source, destination in
                        guard let from = source.first else { return }
                        frames(props.frames[from].move(to: destination > from ? destination - 1 : destination))
                    }
                }
                .listStyle(.plain).scrollContentBackground(.hidden)
                .onChange(of: props.jump, initial: true) {
                    if props.jump != 0 || props.target != props.frames.first?.id {
                        proxy.scrollTo(props.target, anchor: .top)
                    }
                }
            }
        }
        .foregroundStyle(Palette.text).background(Palette.background.ignoresSafeArea())
        .presentationDragIndicator(.visible)
        .alert(props.confirmation?.title ?? "", isPresented: .constant(props.confirmation != nil),
            presenting: props.confirmation) { alert in
            if let confirm = alert.confirm {
                Button(confirm.label, role: .destructive) { frames(confirm.event) }.disabled(!confirm.enabled)
            }
            Button(alert.dismiss.label, role: .cancel) { frames(alert.dismiss.event) }
        } message: { Text($0.message) }
    }

    private var index: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 140), spacing: 12)], alignment: .leading, spacing: 0) {
            ForEach(props.frames) { frame in
                Button { frames(frame.jump) } label: {
                    HStack(spacing: 6) {
                        Circle().fill(frame.change == nil ? Palette.border : Palette.info).frame(width: 7, height: 7)
                        Text(frame.title).font(.footnote.weight(.semibold)).lineLimit(1)
                    }
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityValue(frame.change ?? "")
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 4).background(Palette.surface, in: RoundedRectangle(cornerRadius: 12))
    }
}

private struct WidgetFrameView: View {
    let props: WidgetFrameProps
    let send: EventSink

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                Button { send(props.toggle) } label: {
                    HStack(spacing: 8) {
                        Image(systemName: props.content == nil ? "chevron.right" : "chevron.down")
                            .font(.caption).frame(width: 14)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(props.title).font(.headline)
                            ViewThatFits(in: .horizontal) {
                                HStack(spacing: 6) { byline }.fixedSize(horizontal: true, vertical: false)
                                VStack(alignment: .leading, spacing: 4) { byline }
                            }
                            .font(.caption).foregroundStyle(Palette.textSecondary)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(10).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(props.expansion)
                .accessibilityActions { moves }
                Menu {
                    moves
                    if let remove = props.remove {
                        Button(remove.label, role: .destructive) { send(remove.event) }.disabled(!remove.enabled)
                    }
                } label: {
                    Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.borderless).accessibilityLabel("\(props.title)の操作")
            }
            if let content = props.content {
                WidgetContentView(content: content, endVisible: props.endVisible, send: send)
                    .id(content.version)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(12)
                    .background(Palette.background, in: RoundedRectangle(cornerRadius: 8))
                    .padding([.horizontal, .bottom], 8)
            }
        }
        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 14))
    }

    @ViewBuilder private var byline: some View {
        HStack(spacing: 4) {
            AvatarView(initial: String(props.author.prefix(1)), media: props.avatar, size: 22, send: send)
            Text(props.author)
        }
        Text(props.updated)
        if let change = props.change { Text(change).foregroundStyle(Palette.info) }
    }

    @ViewBuilder private var moves: some View {
        Button(props.up.label) { send(props.up.event) }.disabled(!props.up.enabled)
        Button(props.down.label) { send(props.down.event) }.disabled(!props.down.enabled)
    }
}
