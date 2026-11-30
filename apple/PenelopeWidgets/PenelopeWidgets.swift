import AppIntents
import SwiftUI
import WidgetKit

@main
struct PenelopeWidgets: WidgetBundle {
    var body: some Widget {
        OpenHouseControl()
        ResidentWidget()
    }
}

private struct OpenHouseControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "io.github.yuanying.penelope.phone.open-house") {
            ControlWidgetButton(action: OpenHouseIntent()) {
                Label("家を開く", systemImage: "house.fill")
            }
        }
        .displayName("家を開く")
        .description("Penelope で前に見ていた画面を開きます。")
    }
}
