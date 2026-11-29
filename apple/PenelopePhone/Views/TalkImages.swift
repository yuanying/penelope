import PenelopeCore
import SwiftUI
import UIKit

struct TalkImageTile: View {
    let props: TalkImageProps
    let send: EventSink

    var body: some View {
        Button { send(props.open) } label: {
            MediaImage(props: props, send: send)
                .frame(width: 144, height: 106)
                .background(Palette.neutral, in: RoundedRectangle(cornerRadius: 8))
                .clipShape(RoundedRectangle(cornerRadius: 8))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(props.name) を開く")
    }
}

struct TalkImageSheet: View {
    let props: TalkImageProps
    let send: EventSink

    var body: some View {
        NavigationStack {
            MediaImage(props: props, send: send)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .padding()
                .background(Palette.background)
                .navigationTitle(props.name)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button("閉じる") { send(props.close) } }
                }
        }
    }
}

private struct MediaImage: View {
    let props: TalkImageProps
    let send: EventSink

    var body: some View {
        Group {
            if let bytes = props.media.data, let image = UIImage(data: bytes) {
                Image(uiImage: image).resizable().scaledToFit().accessibilityLabel(props.name)
            } else if props.media.failure != nil || props.media.data != nil {
                Image(systemName: "photo.badge.exclamationmark").accessibilityLabel(props.media.failure ?? props.name)
            } else {
                ProgressView().accessibilityLabel(props.name)
            }
        }
        .task(id: props.media.load) { if let load = props.media.load { send(load) } }
    }
}
