import Foundation
import PenelopeCore

@MainActor
final class RootComponent: Component {
    let model: ScreenModel

    private var state: AppState
    private let world: any AppWorld
    private let script: [AppEvent]
    private let floor = FloorComponent()
    private let login = LoginComponent()
    private let settings = SettingsComponent()
    private let alert = Component(name: "alert")
    private var connection: Task<Void, Never>?
    private var pending: [AppEvent] = []
    private var draining = false

    init(world: any AppWorld, script: [AppEvent] = []) {
        self.world = world
        self.script = script
        let initial = AppState()
        state = initial
        model = ScreenModel(props: AppProps.root(initial, calendar: .current))
        super.init(name: "root")
        [floor, login, settings, alert].forEach(adopt)
        model.sinks = ScreenSinks(
            floorHeader: floor.header.sink,
            loginHeader: login.header.sink,
            loginForm: login.form.sink,
            settingsNavigation: settings.navigation.sink,
            settingsForm: settings.form.sink,
            alert: alert.sink)
    }

    override func handle(_ event: AppEvent) -> Bool {
        deliver(event)
        return true
    }

    func launch() {
        deliver(.launched)
        script.forEach(deliver)
    }

    func becameActive() { deliver(.becameActive) }
    func movedToBackground() { deliver(.movedToBackground) }

    private func deliver(_ event: AppEvent) {
        pending.append(event)
        guard !draining else { return }
        draining = true
        defer { draining = false }
        while !pending.isEmpty {
            let (next, effects) = AppMediator.reduce(state, pending.removeFirst())
            state = next
            effects.forEach(perform)
        }
        let props = AppProps.root(state, calendar: .current)
        if props != model.props { model.props = props }
    }

    private func perform(_ effect: AppEffect) {
        switch effect {
        case .loadHouse:
            let saved = world.loadHouse()
            deliver(.houseLoaded(saved.origin, hasCredential: saved.hasCredential))
        case .saveHouse(let origin):
            world.saveHouse(origin)
        case .checkHouse(let origin):
            Task { deliver(.houseChecked(origin, await world.checkHouse(origin))) }
        case .signIn(let origin):
            Task { deliver(.signInFinished(origin, await world.signIn(to: origin))) }
        case .connect(let origin, let generation, let delay):
            connection?.cancel()
            connection = Task {
                if delay > 0 {
                    guard (try? await Task.sleep(for: .seconds(delay))) != nil else { return }
                }
                guard !Task.isCancelled else { return }
                let end = await world.connect(to: origin) { snapshot in
                    if !Task.isCancelled { self.deliver(.houseFetched(generation, snapshot)) }
                } message: { update in
                    if !Task.isCancelled { self.deliver(.streamMessage(generation, update)) }
                }
                if !Task.isCancelled { deliver(.connectionEnded(generation, end)) }
            }
        case .closeConnection:
            connection?.cancel()
            connection = nil
        case .forgetHouse(let origin):
            Task { deliver(.houseForgotten(await world.forgetHouse(origin))) }
        }
    }
}
