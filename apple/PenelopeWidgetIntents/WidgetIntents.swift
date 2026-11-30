import AppIntents

enum ResidentWidgetKind {
    static let name = "io.github.yuanying.penelope.phone.resident"
}

struct OpenHouseIntent: AppIntent {
    static let title: LocalizedStringResource = "家を開く"
    static let supportedModes: IntentModes = .foreground
    static let allowedExecutionTargets: ExecutionTargets = .main

    func perform() async throws -> some IntentResult { .result() }
}

struct OpenResidentWidgetAction: Sendable {
    let send: @MainActor @Sendable (String) -> Void
}

struct OpenResidentIntent: AppIntent {
    static let title: LocalizedStringResource = "住人のいる場所を開く"
    static let supportedModes: IntentModes = .foreground
    static let allowedExecutionTargets: ExecutionTargets = .main
    static let isDiscoverable = false

    @Parameter(title: "住人の ID") var residentID: String
    @Dependency private var action: OpenResidentWidgetAction

    init() {}

    init(residentID: String) {
        self.residentID = residentID
    }

    @MainActor func perform() async throws -> some IntentResult {
        action.send(residentID)
        return .result()
    }
}
