import Observation
import PenelopeCore

@MainActor
@Observable
final class ScreenModel {
    var props = AppProps.root(AppState())
    var sinks = ScreenSinks()
}

struct ScreenSinks {
    var floorHeader: EventSink = .ignored
    var loginHeader: EventSink = .ignored
    var loginForm: EventSink = .ignored
    var settingsNavigation: EventSink = .ignored
    var settingsForm: EventSink = .ignored
    var alert: EventSink = .ignored
}
