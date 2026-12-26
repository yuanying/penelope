import Foundation

public struct AppState: Equatable, Sendable {
    enum Session: Equatable, Sendable {
        case loading
        case noHouse
        case checking(URL)
        case needsLogin(URL)
        case signingIn(URL)
        case connected(URL)
        case removing(URL)

        var origin: URL? {
            switch self {
            case .loading, .noHouse, .checking: nil
            case .needsLogin(let url), .signingIn(let url), .connected(let url), .removing(let url): url
            }
        }
    }

    enum Link: Equatable, Sendable {
        case opening, reconnecting, online(connection: String)
    }

    enum AddressProblem: Equatable, Sendable {
        case address(HouseAddress.Failure)
        case probe(HouseProbe.Result)
    }

    var session: Session = .loading
    var draft = ""
    var addressProblem: AddressProblem?
    var loginProblem: SignInProblem?
    var snapshot: HouseSnapshot?
    var snapshotGeneration: Int?
    var link: Link = .opening
    var retryStep = 0
    var generation = 0
    var inBackground = false
    var sceneActive = false
    var navigation = Navigation()
    var talk = TalkState()
    var widgets = RoomWidgetState()
    var widgetActions: [String: [String: WidgetActionState]] = [:]
    var widgetForms: [String: [String: WidgetForm]] = [:]
    var widgetTicket = 0
    var media = MediaCache()
    var reactionUsage: [String] = []
    var nextReactionTicket = 0
    var composerImageSize: ComposerImageSize = .standard
    var personStatusEditor = PersonStatusEditor()
    var move: MovePhase = .idle
    var moveAttempt = 0
    var sleep: SleepPhase = .idle
    var sleepAttempt = 0
    var wake: WakeInteraction?
    var wakeAttempt = 0
    var approvals = ApprovalState()
    var residenceAttempt = 0
    var residences: [String: ResidenceChange] = [:]
    var push = PushState()
    var location = LocationState()
    var camera = CameraState()

    public init() {}
}
