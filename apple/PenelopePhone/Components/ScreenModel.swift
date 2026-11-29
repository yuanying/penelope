import Observation
import PenelopeCore

@MainActor
@Observable
final class ScreenModel {
    var props: RootProps
    var sinks = ScreenSinks()

    init(props: RootProps) {
        self.props = props
    }
}

struct ScreenSinks {
    var floorHeader: EventSink = .ignored
    var loginHeader: EventSink = .ignored
    var loginForm: EventSink = .ignored
    var settingsNavigation: EventSink = .ignored
    var settingsForm: EventSink = .ignored
    var alert: EventSink = .ignored
}
