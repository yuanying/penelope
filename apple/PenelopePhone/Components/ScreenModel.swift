import AVFoundation
import Foundation
import Observation
import PenelopeCore

@MainActor
@Observable
final class ScreenModel {
    var props: RootProps
    var sinks = ScreenSinks()
    let cameraSession: AVCaptureSession?
    let cameraViewfinder: CameraViewfinder

    init(props: RootProps, cameraSession: AVCaptureSession?, cameraViewfinder: CameraViewfinder) {
        self.props = props
        self.cameraSession = cameraSession
        self.cameraViewfinder = cameraViewfinder
    }
}

enum ComposerInput {
    case event(AppEvent)
    case images(ComposerImageSources, (UUID, Int) -> AppEvent)
}

typealias ComposerSink = @MainActor @Sendable (ComposerInput) -> Void

struct ScreenSinks {
    var floorHeader: EventSink = .ignored
    var floorRooms: EventSink = .ignored
    var floorAway: EventSink = .ignored
    var floorDock: EventSink = .ignored
    var tabs: EventSink = .ignored
    var dmListRows: EventSink = .ignored
    var residence: EventSink = .ignored
    var talkHeader: EventSink = .ignored
    var talkCompanion: EventSink = .ignored
    var talkTimeline: EventSink = .ignored
    var talkFooter: EventSink = .ignored
    var talkComposer: EventSink = .ignored
    var talkComposerInput: ComposerSink = { _ in }
    var talkRoster: EventSink = .ignored
    var talkImage: EventSink = .ignored
    var talkReactions: EventSink = .ignored
    var talkWidgets: EventSink = .ignored
    var widgetFrames: EventSink = .ignored
    var cameraControls: EventSink = .ignored
    var cameraFilm: EventSink = .ignored
    var cameraPoses: EventSink = .ignored
    var approvalBanner: EventSink = .ignored
    var approvalHeader: EventSink = .ignored
    var approvalList: EventSink = .ignored
    var approvalDetail: EventSink = .ignored
    var profile: EventSink = .ignored
    var profileStatus: EventSink = .ignored
    var profileOwner: EventSink = .ignored
    var loginHeader: EventSink = .ignored
    var loginForm: EventSink = .ignored
    var settingsNavigation: EventSink = .ignored
    var settingsForm: EventSink = .ignored
    var alert: EventSink = .ignored
}
