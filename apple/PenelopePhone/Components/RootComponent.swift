import Foundation
import PenelopeCore
import UIKit

@MainActor
final class RootComponent: Component {
    let model: ScreenModel

    private var state: AppState
    private let world: any AppWorld
    private let script: [AppEvent]
    private var readyScript: [AppEvent]
    private let floor = FloorComponent()
    private let tabs = Component(name: "tabs")
    private let dmList = DMListComponent()
    private let talk = TalkComponent()
    private let approvals = ApprovalComponent()
    private let profile = ProfileComponent()
    private var clockRefresh: (date: Date, task: Task<Void, Never>)?
    private var residenceTimer: Task<Void, Never>?
    private let camera = CameraComponent()
    private let clock = ContinuousClock()
    private let clockStart = ContinuousClock.now
    private var cameraViewUpdate: Task<Void, Never>?
    private var cameraStart: Task<Void, Never>?
    private var cameraTick: Task<Void, Never>?
    private let login = LoginComponent()
    private let settings = SettingsComponent()
    private let alert = Component(name: "alert")
    private var connection: Task<Void, Never>?
    private var viewUpdate: Task<Void, Never>?
    private var viewRefresh: Task<Void, Never>?
    private var pushUpload: Task<Void, Never>?
    private var pushAvatarRefresh: Task<Void, Never>?
    private var senderChange: Task<Void, Never>?
    private var locationWork: Task<Void, Never>?
    private var locationTicket: Int?
    private var locationBackgroundTask = UIBackgroundTaskIdentifier.invalid
    private var presentPush = false
    private var imageSources: [UUID: ComposerImageSources] = [:]
    private var pending: [AppEvent] = []
    private var draining = false

    init(world: any AppWorld, script: [AppEvent] = [], readyScript: [AppEvent] = []) {
        self.world = world
        self.script = script
        self.readyScript = readyScript
        let initial = AppState()
        state = initial
        model = ScreenModel(props: AppProps.root(initial, calendar: .autoupdatingCurrent),
            cameraSession: world.cameraSession, cameraViewfinder: world.cameraViewfinder)
        super.init(name: "root")
        [floor, tabs, dmList, talk, profile, approvals, camera, login, settings, alert].forEach(adopt)
        model.sinks = ScreenSinks(
            floorHeader: floor.header.sink,
            floorRooms: floor.rooms.sink,
            floorAway: floor.away.sink,
            floorDock: floor.dock.sink,
            tabs: tabs.sink,
            dmListRows: dmList.rows.sink,
            residence: talk.residence.sink,
            talkHeader: talk.header.sink,
            talkCompanion: talk.companion.sink,
            talkTimeline: talk.timeline.sink,
            talkFooter: talk.footer.sink,
            talkComposer: talk.composer.sink,
            talkComposerInput: { [weak self] input in self?.composerInput(input) },
            talkRoster: talk.roster.sink,
            talkImage: talk.image.sink,
            talkReactions: talk.reactions.sink,
            talkWidgets: talk.widgets.sink,
            widgetFrames: talk.frames.sink,
            cameraControls: camera.controls.sink,
            cameraFilm: camera.film.sink,
            cameraPoses: camera.poses.sink,
            approvalBanner: approvals.banner.sink,
            approvalHeader: approvals.header.sink,
            approvalList: approvals.list.sink,
            approvalDetail: approvals.detail.sink,
            profile: profile.sink,
            profileStatus: profile.status.sink,
            profileOwner: profile.owner.sink,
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
        deliver(.movedToBackground)
        deliver(.launched)
        script.forEach(deliver)
    }

    func sceneActive(_ active: Bool) { deliver(.sceneActive(active)) }
    func becameActive() { deliver(.becameActive) }
    func movedToBackground() { deliver(.movedToBackground) }

    func significantTimeChanged() {
        clockRefresh?.task.cancel()
        clockRefresh = nil
        deliver(.clockChanged)
    }

    func openResidentWidget(_ id: String) { deliver(.residentWidgetOpened(id)) }

    func pushDeviceToken(_ token: Data?) { deliver(.pushDeviceToken(token)) }

    func tappedPush(_ payload: HousePushPayload?) {
        deliver(.pushReceived(payload, .tap))
    }

    func shouldPresentPush(_ payload: HousePushPayload?) -> Bool {
        deliver(.pushReceived(payload, .foreground))
        return presentPush
    }

    private func composerInput(_ input: ComposerInput) {
        switch input {
        case .event(let event): talk.composer.dispatch(event)
        case .images(let sources, let event):
            let ticket = UUID()
            imageSources[ticket] = sources
            talk.composer.dispatch(event(ticket, sources.count))
            // A rejected selection has no effect to consume its providers.
            imageSources.removeValue(forKey: ticket)
        }
    }

    private func deliver(_ event: AppEvent) {
        pending.append(event)
        guard !draining else { return }
        draining = true
        defer { draining = false }
        while !pending.isEmpty {
            let event = pending.removeFirst()
            let viewID: UUID?
            if case .camera(.open) = event { viewID = UUID() } else { viewID = nil }
            let (next, effects) = AppMediator.reduce(state, event, monotonicNow: cameraTime, cameraViewID: viewID, wallNow: .now)
            state = next
            effects.forEach(perform)
            #if DEBUG
                if let demo = world as? DemoWorld { pending.append(contentsOf: demo.events(after: event)) }
            #endif
        }
        let now = Date.now
        let calendar = Calendar.autoupdatingCurrent
        let monotonicNow = cameraTime
        let props = AppProps.root(state, calendar: calendar, now: now, monotonicNow: monotonicNow)
        if props != model.props { model.props = props }
        #if DEBUG
            (world as? DemoWorld)?.approvals.followProfile(props.profileSheet?.approval, send: profile.sink)
        #endif
        refreshClock([AppProps.nextPersonStatusRefresh(state, after: now, calendar: calendar),
            AppProps.nextSleepRefresh(state, after: now),
            AppProps.nextApprovalRefresh(state, after: now, monotonicNow: monotonicNow)].compactMap { $0 }.min())
    }

    private func refreshClock(_ next: Date?) {
        guard next != clockRefresh?.date else { return }
        clockRefresh?.task.cancel()
        clockRefresh = next.map { date in
            (date, Task { [weak self] in
                let delay = max(0, min(86_400, date.timeIntervalSinceNow))
                guard (try? await Task.sleep(for: .seconds(delay))) != nil else { return }
                self?.clockRefresh = nil
                self?.deliver(.clockChanged)
            })
        }
    }

    private var cameraTime: TimeInterval {
        let duration = clockStart.duration(to: clock.now).components
        return Double(duration.seconds) + Double(duration.attoseconds) / 1e18
    }

    private func perform(_ effect: AppEffect) {
        switch effect {
        case .loadHouse:
            let saved = world.loadHouse()
            deliver(.camera(.restore(world.restoreCameraShots())))
            deliver(.camera(.restorePreferences(world.restoreCameraPreferences())))
            deliver(.houseLoaded(saved.origin, hasCredential: saved.hasCredential, imageSize: world.loadComposerImageSize(),
                reactionUsage: world.loadReactionUsage()))
        case .saveHouse(let origin):
            world.saveHouse(origin)
        case .checkHouse(let origin):
            Task { deliver(.houseChecked(origin, await world.checkHouse(origin))) }
        case .signIn(let origin):
            Task { deliver(.signInFinished(origin, await world.signIn(to: origin))) }
        case .connect(let origin, let generation, let delay):
            viewRefresh?.cancel()
            viewUpdate?.cancel()
            viewUpdate = nil
            cameraViewUpdate?.cancel()
            cameraViewUpdate = nil
            connection?.cancel()
            connection = Task {
                if delay > 0 {
                    guard (try? await Task.sleep(for: .seconds(delay))) != nil else { return }
                }
                guard !Task.isCancelled else { return }
                let end = await world.connect(to: origin) { snapshot in
                    if !Task.isCancelled { self.deliver(.houseFetched(generation, snapshot)) }
                } message: { update in
                    guard !Task.isCancelled else { return }
                    self.deliver(.streamMessage(generation, update))
                    if case .ready = update, !self.readyScript.isEmpty {
                        let script = self.readyScript
                        self.readyScript.removeAll()
                        script.forEach(self.deliver)
                    }
                }
                if !Task.isCancelled { deliver(.connectionEnded(generation, end)) }
            }
        case .closeConnection:
            viewRefresh?.cancel()
            cameraViewUpdate?.cancel()
            cameraViewUpdate = nil
            connection?.cancel()
            connection = nil
            viewUpdate = nil
        case .houseRequest(let origin, let generation, let operation):
            if case .view = operation {
                viewRefresh?.cancel()
                let previous = viewUpdate
                viewUpdate = Task {
                    await previous?.value
                    guard !Task.isCancelled else { return }
                    let result = await world.request(operation, at: origin)
                    if !Task.isCancelled { deliver(.requestFinished(generation, operation, result)) }
                }
            } else {
                Task { deliver(.requestFinished(generation, operation, await world.request(operation, at: origin))) }
            }
        case .cameraHardware(let view, let facing, let depth):
            cameraStart?.cancel()
            if let view {
                cameraStart = Task {
                    let result = await world.startCamera(facing: facing, depth: depth)
                    if !Task.isCancelled { deliver(.camera(.hardware(view, result.status, result.depthSupport))) }
                }
            } else {
                world.stopCamera()
                cameraStart = nil
            }
        case .updateCameraView(let origin, let generation, let key, let view):
            let previous = cameraViewUpdate
            cameraViewUpdate = Task {
                await withTaskCancellationHandler {
                    await previous?.value
                } onCancel: {
                    previous?.cancel()
                }
                guard !Task.isCancelled else { return }
                let sentAt = cameraTime
                let result = await world.request(.cameraView(view, connection: key), at: origin)
                if view.conversation != nil && !Task.isCancelled {
                    deliver(.camera(.viewReply(generation, key, view.viewID, sentAt: sentAt, result)))
                }
            }
        case .fetchCameraImage(let origin, let view, let generation, let id):
            Task {
                let result = await world.request(.cameraImage(id), at: origin)
                let bytes: Data?
                if case .media(let data) = result, UIImage(data: data) != nil { bytes = data } else { bytes = nil }
                deliver(.camera(.image(view, generation, id, bytes)))
            }
        case .takeCameraPhoto(let capture):
            Task {
                let task = UIApplication.shared.beginBackgroundTask(withName: "Save house photo")
                defer { if task != .invalid { UIApplication.shared.endBackgroundTask(task) } }
                let (attachment, saved) = await world.takePhoto(capture)
                deliver(.camera(.saved(capture.id, image: attachment, photos: saved)))
            }
        case .measureCameraDepth(let view, let number, let point):
            Task { deliver(.camera(.measured(view, number, await world.measureCameraDepth(at: point)))) }
        case .storeCameraPreferences(let preferences):
            world.storeCameraPreferences(preferences)
        case .storeCameraShots(let notices):
            world.storeCameraShots(notices)
        case .submitCameraShot(let shot, let generation):
            Task {
                guard state.permitsCameraShot(shot, generation: generation) else { return }
                deliver(.camera(.shotReply(generation, shot.id, await world.request(.cameraShot(shot), at: shot.origin))))
            }
        case .cameraTick(let seconds):
            cameraTick?.cancel()
            cameraTick = Task {
                guard (try? await Task.sleep(for: .seconds(seconds))) != nil, !Task.isCancelled else { return }
                deliver(.camera(.tick))
            }
        case .waitForResidence(let deadline):
            residenceTimer?.cancel()
            residenceTimer = Task { [weak self] in
                let delay = max(0, deadline.timeIntervalSinceNow)
                guard (try? await Task.sleep(for: .seconds(delay))) != nil, !Task.isCancelled else { return }
                self?.deliver(.residenceTick)
            }
        case .waitForWake(let attempt, let deadline):
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(max(0, deadline.timeIntervalSinceNow)))
                self?.deliver(.wakeExpired(attempt))
            }
        case .readComposerImages(let ref, let ticket, let limit):
            guard let sources = imageSources.removeValue(forKey: ticket) else {
                deliver(.imagesImported(ref, ticket, [.rejected(.unreadable)]))
                return
            }
            Task { deliver(.imagesImported(ref, ticket, await sources.read(limit: limit))) }
        case .prepareComposerImages(let ref, let generation, let id, let encodings):
            Task {
                let prepared = await Task.detached(priority: .userInitiated) { ComposerImageEncoder.prepare(encodings) }.value
                deliver(.composerImagesPrepared(ref, generation: generation, sendID: id, prepared))
            }
        case .saveComposerImageSize(let size):
            world.saveComposerImageSize(size)
        case .refreshView(let generation):
            viewRefresh?.cancel()
            viewRefresh = Task {
                guard (try? await Task.sleep(for: .seconds(15))) != nil, !Task.isCancelled else { return }
                deliver(.viewTick(generation))
            }
        case .copyText(let text, let announcement):
            world.copyText(text, announcement: announcement)
        case .waitForReactionEcho(let ref, let id, let emoji, let ticket):
            Task {
                try await Task.sleep(for: .seconds(2))
                deliver(.reactionEchoExpired(ref, id, emoji, ticket: ticket))
            }
        case .saveReactionUsage(let names):
            world.saveReactionUsage(names)
        case .openWebLink(let url):
            world.openWebLink(url)
        case .restoreLocation(let origin):
            deliver(.locationRestored(origin, world.restoreLocation(at: origin)))
            world.observeLocation(sink)
        case .saveLocation(let origin, let checkpoint):
            world.saveLocation(checkpoint, at: origin)
        case .authorizeLocation:
            world.authorizeLocation()
        case .openLocationSettings:
            world.openLocationSettings()
        case .monitorLocation(let enabled):
            world.monitorLocation(enabled)
        case .measureLocation:
            world.measureLocation()
        case .checkLocationPresence(let origin, let ticket):
            runLocationWork(ticket: ticket) { world in
                .locationPresenceChecked(ticket, await world.request(.locationPresence, at: origin))
            }
        case .resolveLocation(let ticket, let fix):
            runLocationWork(ticket: ticket) { world in
                .locationResolved(ticket, await world.resolveLocation(fix))
            }
        case .changeLocationSender(let origin, let ticket, let enabled):
            senderChange = Task {
                deliver(.locationSenderChanged(ticket, await world.request(.locationSender(enabled: enabled), at: origin)))
            }
        case .locationUpload(let origin, let ticket, let upload):
            runLocationWork(ticket: ticket) { world in
                guard !Task.isCancelled else { return .locationUploaded(ticket, .failed(status: nil, reason: nil)) }
                return .locationUploaded(ticket, await world.request(.locationUpload(upload), at: origin))
            }
        case .cancelLocationWork:
            stopLocationWork()
        case .checkPushScope(let scope):
            world.checkPushScope(scope)
        case .refreshPushAvatars(let scope, let sources, let names):
            pushAvatarRefresh?.cancel()
            pushAvatarRefresh = Task { await world.refreshPushAvatars(scope, sources: sources, residentNames: names) }
        case .invalidatePush:
            pushAvatarRefresh?.cancel()
            pushAvatarRefresh = nil
            world.invalidatePush()
        case .authorizePush(let generation):
            Task { deliver(.pushAuthorization(generation, allowed: await world.authorizePush())) }
        case .requestPushDeviceToken:
            world.requestPushDeviceToken()
        case .uploadPush(let scope, let generation, let token):
            let previous = pushUpload
            pushUpload = Task {
                await previous?.value
                guard state.permitsPushUpload(scope, generation: generation, token: token) else { return }
                deliver(.pushUploaded(generation, token, await world.uploadPush(scope, token: token)))
            }
        case .inspectPush(let payload, let action):
            deliver(.pushInspected(payload.flatMap(world.pushDestination), action))
        case .presentPush(let present):
            presentPush = present
        case .setPushBadge(let count):
            world.setPushBadge(count)
        case .forgetHouse(let origin):
            Task {
                await pushUpload?.value
                await senderChange?.value
                deliver(.houseForgotten(await world.forgetHouse(origin)))
            }
        }
    }

    private func runLocationWork(ticket: Int, operation: @escaping @MainActor (any AppWorld) async -> AppEvent) {
        locationTicket = ticket
        if locationBackgroundTask == .invalid {
            locationBackgroundTask = UIApplication.shared.beginBackgroundTask(withName: "House location update") { [weak self] in
                guard let self, let expired = self.locationTicket else { return }
                self.stopLocationWork()
                self.deliver(.locationWorkExpired(expired))
            }
        }
        locationWork = Task {
            let result = await operation(world)
            guard !Task.isCancelled else { return }
            locationWork = nil
            deliver(result)
            if locationWork == nil { finishLocationWork() }
        }
    }

    private func stopLocationWork() {
        locationWork?.cancel()
        world.cancelLocationResolution()
        finishLocationWork()
    }

    private func finishLocationWork() {
        locationWork = nil
        locationTicket = nil
        if locationBackgroundTask != .invalid {
            UIApplication.shared.endBackgroundTask(locationBackgroundTask)
            locationBackgroundTask = .invalid
        }
    }
}
