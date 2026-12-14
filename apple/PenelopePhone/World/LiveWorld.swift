import AuthenticationServices
import AVFoundation
import Foundation
import PenelopeCore
import PenelopePush
import UIKit
import UserNotifications
import WidgetKit

@MainActor
final class LiveWorld: AppWorld {
    private let defaults = UserDefaults.standard
    private let keychain = TokenKeychain()
    private let pushKeys = PushKeychain()
    private let pushAvatars = PushAvatarCache()
    private let session: URLSession
    private let avatarSession: URLSession
    private let signInSession = SignInSession()
    private let location = PhoneLocation()
    private let camera = PhoneCamera()
    private static let locationKey = "houseLocationSender"
    private static let houseKey = "houseOrigin"
    private static let composerImageSizeKey = "composerImageSize"
    private static let reactionUsageKey = "reactionUsage"
    private static let cameraDepthKey = "cameraDepth"
    private static let cameraGroundShadowKey = "cameraGroundShadow"
    private static let cameraMatchLightKey = "cameraMatchLight"

    init() {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: configuration, delegate: NoRedirect(), delegateQueue: nil)
        avatarSession = URLSession(configuration: configuration, delegate: HTTPSRedirect(), delegateQueue: nil)
    }

    func loadHouse() -> (origin: URL?, hasCredential: Bool) {
        guard let saved = defaults.string(forKey: Self.houseKey),
            case .success(let origin) = HouseAddress.parse(saved)
        else { return (nil, false) }
        return (origin, (try? keychain.read(origin)) != nil)
    }

    func saveHouse(_ origin: URL?) {
        defaults.set(origin?.absoluteString, forKey: Self.houseKey)
    }

    func loadComposerImageSize() -> ComposerImageSize {
        defaults.string(forKey: Self.composerImageSizeKey).flatMap(ComposerImageSize.init(rawValue:)) ?? .standard
    }

    func saveComposerImageSize(_ size: ComposerImageSize) {
        defaults.set(size.rawValue, forKey: Self.composerImageSizeKey)
    }

    func loadReactionUsage() -> [String] { defaults.stringArray(forKey: Self.reactionUsageKey) ?? [] }
    func saveReactionUsage(_ names: [String]) { defaults.set(names, forKey: Self.reactionUsageKey) }

    var cameraSession: AVCaptureSession? { camera.session }
    var cameraViewfinder: CameraViewfinder { camera.viewfinder }

    func startCamera(facing: CameraFacing, depth: Bool) async -> (status: CameraHardwareStatus, depthSupport: CameraDepthSupport) {
        await camera.start(facing: facing, depth: depth)
    }
    func stopCamera() { camera.stop() }
    func measureCameraDepth(at point: CameraPoint) async -> CameraDepthReading { await cameraViewfinder.measure(at: point) }

    func takePhoto(_ capture: CameraCapture) async -> (ComposerImageImport?, Bool) {
        guard let source = await camera.photo(withDepth: capture.layers.contains { $0.distance != nil }),
            let data = await Task.detached(priority: .userInitiated, operation: {
                CameraPhotoRenderer.render(source.data, capture: capture, depth: source.depth, gravity: source.gravity)
            }).value else { return (nil, false) }
        async let attachment = Task.detached(priority: .userInitiated) { CameraPhotoRenderer.attachment(data) }.value
        let saved = await CameraPhotoRenderer.saveToPhotos(data)
        return (await attachment, saved)
    }

    private func cameraShotsFile(createDirectory: Bool = false) throws -> URL {
        try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil,
            create: createDirectory).appending(path: "pending-camera-shots.json")
    }

    func restoreCameraShots() -> [CameraShotNotice] {
        (try? JSONDecoder().decode([CameraShotNotice].self, from: Data(contentsOf: cameraShotsFile()))) ?? []
    }

    func storeCameraShots(_ notices: [CameraShotNotice]) {
        try? JSONEncoder().encode(notices).write(to: cameraShotsFile(createDirectory: true), options: .atomic)
    }

    func restoreCameraPreferences() -> CameraPreferences {
        CameraPreferences(
            depth: defaults.object(forKey: Self.cameraDepthKey) == nil || defaults.bool(forKey: Self.cameraDepthKey),
            groundShadow: defaults.object(forKey: Self.cameraGroundShadowKey) == nil || defaults.bool(forKey: Self.cameraGroundShadowKey),
            matchLight: defaults.object(forKey: Self.cameraMatchLightKey) == nil || defaults.bool(forKey: Self.cameraMatchLightKey))
    }

    func storeCameraPreferences(_ preferences: CameraPreferences) {
        defaults.set(preferences.depth, forKey: Self.cameraDepthKey)
        defaults.set(preferences.groundShadow, forKey: Self.cameraGroundShadowKey)
        defaults.set(preferences.matchLight, forKey: Self.cameraMatchLightKey)
    }

    func restoreLocation(at origin: URL) -> LocationCheckpoint? {
        guard let data = defaults.data(forKey: Self.locationKey),
            let saved = try? JSONDecoder().decode(SavedLocation.self, from: data), saved.origin == origin
        else { return nil }
        return saved.checkpoint
    }

    func saveLocation(_ checkpoint: LocationCheckpoint?, at origin: URL) {
        defaults.set(checkpoint.flatMap { try? JSONEncoder().encode(SavedLocation(origin: origin, checkpoint: $0)) },
            forKey: Self.locationKey)
    }

    private struct SavedLocation: Codable {
        let origin: URL
        let checkpoint: LocationCheckpoint
    }

    func observeLocation(_ sink: EventSink) { location.observe(sink) }
    func authorizeLocation() { location.authorize() }
    func monitorLocation(_ enabled: Bool) { location.setMonitoring(enabled) }
    func measureLocation() { location.measure() }
    func resolveLocation(_ fix: LocationFix) async -> String? { await location.place(for: fix) }
    func cancelLocationResolution() { location.cancelResolution() }
    func openLocationSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
    }

    func checkHouse(_ origin: URL) async -> HouseProbe.Result {
        do {
            let (health, status) = try await send(request(origin, "healthz"))
            guard HouseProbe.isHealthy(status: status, body: health) else {
                return status >= 500 ? .unreachable : .notHouse
            }
            let (start, statusCode) = try await send(request(origin, "auth/app/start"))
            return HouseProbe.loginAvailability(status: statusCode, body: start)
        } catch {
            return .unreachable
        }
    }

    func signIn(to origin: URL) async -> SignInResult {
        guard origin.scheme == "https" else { return .failed(.refused("app-login-requires-https")) }
        do {
            let grant = try await signInSession.authorize(at: origin)
            var request = request(origin, "auth/app/token")
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = AppLogin.tokenRequest(code: grant.code, verifier: grant.verifier, deviceName: UIDevice.current.name)
            let (body, status) = try await send(request)
            guard status == 200, let token = AppLogin.token(from: body) else {
                return .failed(AppLogin.errorCode(from: body).map(SignInProblem.refused) ?? .failed)
            }
            guard keychain.write(token, for: origin) else {
                _ = await revoke(origin, token: token)
                return .failed(.credentialStorage)
            }
            return .success
        } catch ASWebAuthenticationSessionError.canceledLogin {
            return .cancelled
        } catch SignInSession.Failure.refused(let reason) {
            return .failed(.refused(reason))
        } catch {
            return .failed(.failed)
        }
    }

    func connect(
        to origin: URL,
        house: @MainActor (HouseSnapshot) -> Void,
        message: @MainActor (HouseStreamMessage) -> Void
    ) async -> ConnectionEnd {
        do {
            guard let token = try keychain.read(origin) else { return .unauthorized }
            let (body, status) = try await send(request(origin, "api/house", token: token))
            if status == 401 { return .unauthorized }
            guard status == 200 else { return .failed }
            house(try HouseSnapshot.decode(body))
            try Task.checkCancellation()

            var stream = request(origin, "api/stream", token: token)
            stream.timeoutInterval = 60
            stream.setValue("text/event-stream", forHTTPHeaderField: "Accept")
            let (bytes, response) = try await session.bytes(for: stream)
            guard let http = response as? HTTPURLResponse else { return .failed }
            if http.statusCode == 401 { return .unauthorized }
            guard http.statusCode == 200, http.mimeType == "text/event-stream" else { return .failed }

            var reader = ServerSentEventReader()
            var line: [UInt8] = []
            // AsyncBytes.lines skips the blank lines that dispatch SSE events.
            for try await byte in bytes {
                guard byte == UInt8(ascii: "\n") else {
                    line.append(byte)
                    continue
                }
                if line.last == UInt8(ascii: "\r") { line.removeLast() }
                let text = String(decoding: line, as: UTF8.self)
                line.removeAll(keepingCapacity: true)
                guard let event = reader.feed(line: text) else { continue }
                switch HouseStreamMessage.receive(event) {
                case .ignored: continue
                case .malformed: return .failed
                case .message(let update): message(update)
                }
            }
        } catch {
            return .failed
        }
        return .failed
    }

    func request(_ operation: HouseRequest, at origin: URL) async -> HouseRequestResult {
        do {
            let token = operation.usesHouseCredential ? try keychain.read(origin) : nil
            if operation.usesHouseCredential, token == nil { return .failed(status: 401, reason: nil) }
            return try await send(operation, at: origin, token: token)
        } catch {
            return .failed(status: nil, reason: nil)
        }
    }

    private func send(_ operation: HouseRequest, at origin: URL, token: String?) async throws -> HouseRequestResult {
        guard let endpoint = await Self.endpoint(operation, at: origin, token: token) else {
            return .failed(status: nil, reason: nil)
        }
        var request = URLRequest(url: endpoint.url, timeoutInterval: endpoint.timeout)
        request.httpMethod = endpoint.method
        request.allHTTPHeaderFields = endpoint.headers
        request.httpBody = endpoint.body
        let session = operation.usesHouseCredential ? self.session : avatarSession
        let (body, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { return .failed(status: nil, reason: nil) }
        return operation.decode(status: http.statusCode, body: body, mimeType: http.mimeType)
    }

    @concurrent private static func endpoint(_ operation: HouseRequest, at origin: URL, token: String?) async -> HouseRequest.Endpoint? {
        operation.endpoint(at: origin, token: token)
    }

    func checkPushScope(_ scope: HousePushScope) {
        if pushKeys?.discardOtherScope(than: scope) == true {
            UNUserNotificationCenter.current().removeAllDeliveredNotifications()
        }
    }

    func refreshPushAvatars(_ scope: HousePushScope, sources: [HousePushAvatar: URL], residentNames: [String: String]) async {
        guard !Task.isCancelled, let pushAvatars,
            let missing = try? pushAvatars.prepare(scope, sources: sources, residentNames: residentNames) else { return }
        WidgetCenter.shared.reloadTimelines(ofKind: ResidentWidgetKind.name)
        var storedFace = false
        defer {
            if storedFace && !Task.isCancelled { WidgetCenter.shared.reloadTimelines(ofKind: ResidentWidgetKind.name) }
        }
        for source in missing {
            if Task.isCancelled { return }
            guard case .media(let bytes) = await request(.media(.avatar(source)), at: scope.origin),
                !Task.isCancelled, let thumbnail = await Self.makePushThumbnail(bytes)
            else { continue }
            if Task.isCancelled { return }
            if (try? pushAvatars.store(thumbnail, from: source)) != nil { storedFace = true }
        }
    }

    @concurrent private static func makePushThumbnail(_ bytes: Data) async -> Data? {
        PushAvatarThumbnail.png(bytes)
    }

    func invalidatePush() {
        pushKeys?.discard()
        pushAvatars?.discard()
        WidgetCenter.shared.reloadTimelines(ofKind: ResidentWidgetKind.name)
        let center = UNUserNotificationCenter.current()
        center.removeAllDeliveredNotifications()
        center.setBadgeCount(0, withCompletionHandler: nil)
    }

    func authorizePush() async -> Bool {
        (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) == true
    }

    func requestPushDeviceToken() {
        UIApplication.shared.registerForRemoteNotifications()
    }

    func uploadPush(_ scope: HousePushScope, token: Data) async -> HouseRequestResult {
        guard let pushKeys, let value = Bundle.main.object(forInfoDictionaryKey: "PenelopePushEnvironment") as? String,
            let environment = HousePushEnvironment(rawValue: value) else { return .done }
        do {
            guard let credential = try keychain.read(scope.origin) else { return .failed(status: 401, reason: nil) }
            let publicKey = try pushKeys.publicKey(for: scope)
            let registration = HousePushRegistration(deviceToken: token, environment: environment, publicKey: publicKey)
            return try await send(.registerPush(registration), at: scope.origin, token: credential)
        } catch {
            return .failed(status: nil, reason: nil)
        }
    }

    func pushDestination(_ payload: HousePushPayload) -> HousePushDestination? {
        pushKeys?.preview(payload)?.destination
    }

    func setPushBadge(_ count: Int) {
        UNUserNotificationCenter.current().setBadgeCount(count, withCompletionHandler: nil)
    }

    func openWebLink(_ url: URL) {
        UIApplication.shared.open(url)
    }

    func forgetHouse(_ origin: URL) async -> ForgetResult {
        let confirmed: Bool
        do {
            if let token = try keychain.read(origin) {
                _ = try? await send(.removePush, at: origin, token: token)
                confirmed = await revoke(origin, token: token)
            } else {
                confirmed = true
            }
        } catch {
            confirmed = false
        }
        guard keychain.delete(origin) else { return .localDeletionFailed }
        return confirmed ? .revoked : .revocationUnconfirmed
    }

    private func revoke(_ origin: URL, token: String) async -> Bool {
        var request = request(origin, "api/app/devices/current", token: token)
        request.httpMethod = "DELETE"
        guard let (body, status) = try? await send(request) else { return false }
        return status == 204 || (status == 401 && AppLogin.errorCode(from: body) == "unauthorized")
    }

    private func request(_ origin: URL, _ path: String, token: String? = nil) -> URLRequest {
        precondition(origin.scheme == "https")
        var request = URLRequest(url: origin.appending(path: path), timeoutInterval: 15)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        return request
    }

    private func send(_ request: URLRequest) async throws -> (Data, Int) {
        let (body, response) = try await session.data(for: request)
        guard let status = (response as? HTTPURLResponse)?.statusCode else { throw URLError(.badServerResponse) }
        return (body, status)
    }
}

private final class HTTPSRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        guard let url = request.url, url.scheme == "https", WebLink.url(url.absoluteString) != nil else {
            completionHandler(nil)
            return
        }
        completionHandler(request)
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
