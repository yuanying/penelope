import PenelopeCore
import SwiftUI

struct OutingPlaceLine: View {
    let props: OutingPlaceProps

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Image(systemName: "mappin").accessibilityHidden(true)
            Text(props.name)
            if let time = props.time { Text(time).monospacedDigit().foregroundStyle(Palette.textSecondary) }
        }
        .font(.caption)
        .accessibilityElement(children: .combine)
    }
}

struct AwayPartyView: View {
    let props: AwayPartyProps
    let send: EventSink

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ResidentRow(props: props.owner, send: send)
            VStack(alignment: .leading, spacing: 4) {
                Label(props.title, systemImage: "link")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Palette.textSecondary)
                ForEach(props.companions) { resident in ResidentRow(props: resident, send: send) }
            }
            .padding(.leading, 12)
            .overlay(alignment: .leading) { Rectangle().fill(Palette.border).frame(width: 1) }
            .padding(.leading, 12)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 10))
        .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(Palette.border).allowsHitTesting(false) }
    }
}

struct CompanionBand: View {
    let props: CompanionProps
    let send: EventSink

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let title = props.title {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) {
                        context(title).fixedSize(horizontal: true, vertical: false)
                        Spacer(minLength: 0)
                        TalkButton(action: props.action, send: send)
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        context(title)
                        TalkButton(action: props.action, send: send)
                    }
                }
            } else {
                TalkButton(action: props.action, send: send)
            }
            if let note = props.note {
                Text(note).font(.footnote).foregroundStyle(Palette.textSecondary).accessibilityAddTraits(.updatesFrequently)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .multilineTextAlignment(.leading)
    }

    private func context(_ title: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Label(title, systemImage: "link").font(.subheadline.weight(.semibold))
            if let place = props.place { OutingPlaceLine(props: place) }
        }
    }
}
