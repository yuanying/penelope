import AuthenticationServices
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
    private static let locationKey = "houseLocationSender"
    private static let houseKey = "houseOrigin"
    private static let composerImageSizeKey = "composerImageSize"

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

    func changeLocationSender(at origin: URL, enabled: Bool) async -> LocationSenderResult {
        do {
            guard let token = try keychain.read(origin) else { return .unauthorized }
            var request = request(origin, "api/app/location/sender", token: token)
            request.httpMethod = enabled ? "PUT" : "DELETE"
            let (body, status) = try await send(request)
            if status == 401 { return .unauthorized }
            if enabled, status == 200 { return .selected(try JSONDecoder().decode(HouseLocationSender.self, from: body)) }
            if !enabled, status == 204 { return .removed }
        } catch {}
        return .failed
    }

    func uploadLocation(_ upload: HouseLocationUpload, at origin: URL) async -> HouseLocationUploadResult {
        do {
            guard !Task.isCancelled, let token = try keychain.read(origin) else { return Task.isCancelled ? .failed : .unauthorized }
            var request = request(origin, "api/app/location", token: token)
            request.httpMethod = "PUT"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(upload)
            let (body, status) = try await send(request)
            return .decode(status: status, body: body)
        } catch {
            return .failed
        }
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
                guard let event = reader.feed(line: text), ["ready", "house", "room", "dm", "outing"].contains(event.event) else {
                    continue
                }
                guard let update = HouseStreamMessage.decode(event) else { return .failed }
                message(update)
            }
        } catch {
            return .failed
        }
        return .failed
    }

    func request(_ operation: HouseRequest, at origin: URL) async -> HouseRequestResult {
        do {
            if case .media(.avatar(let url)) = operation {
                guard WebLink.url(url.absoluteString) != nil else { return .failed(status: nil, reason: nil) }
                return try await fetchImage(URLRequest(url: url, timeoutInterval: 15), using: avatarSession)
            }
            guard let token = try keychain.read(origin) else { return .failed(status: 401, reason: nil) }
            let path: [String]
            let method: String
            var key: String?
            var cursor: String?
            var timeout: TimeInterval = 10
            switch operation {
            case .history(let ref, let before): (path, method, cursor) = (ref.path + ["history"], "GET", before)
            case .enter(let id, let connection): (path, method, key) = (["api", "rooms", id, "enter"], "POST", connection)
            case .leave(let connection): (path, method, key) = (["api", "room"], "DELETE", connection)
            case .say(let ref, let connection, _, _, let images):
                (path, method, key) = (ref.path + ["say"], "POST", connection)
                if !images.isEmpty { timeout = 120 }
            case .read(let ref, _): (path, method) = (ref.path + ["read"], "POST")
            case .view(_, let connection): (path, method, key) = (["api", "stream", "view"], "PUT", connection)
            case .companion(let id, let together): (path, method) = (["api", "outing", "companions", id], together ? "PUT" : "DELETE")
            case .wake(let id, _, _): (path, method) = (["api", "agents", id, "wake"], "POST")
            case .locationReads: (path, method) = (["api", "location", "reads"], "GET")
            case .locationPresence: (path, method) = (["api", "house"], "GET")
            case .media(.attachment(let id)): (path, method) = (["api", "images", id], "GET")
            case .media(.avatar): return .failed(status: nil, reason: nil)
            }
            guard var url = URLComponents(url: origin, resolvingAgainstBaseURL: false), url.scheme == "https" else {
                return .failed(status: nil, reason: nil)
            }
            let segmentCharacters = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.~")
            guard path.allSatisfy({ $0 != "." && $0 != ".." }) else { return .failed(status: nil, reason: nil) }
            url.percentEncodedPath = "/" + path.compactMap { $0.addingPercentEncoding(withAllowedCharacters: segmentCharacters) }.joined(separator: "/")
            if let cursor { url.queryItems = [URLQueryItem(name: "before", value: cursor)] }
            guard let endpoint = url.url else { return .failed(status: nil, reason: nil) }
            var request = URLRequest(url: endpoint, timeoutInterval: timeout)
            request.httpMethod = method
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            request.setValue(key, forHTTPHeaderField: "X-House-Connection")
            if case .media = operation { return try await fetchImage(request, using: session) }
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            if let body = await Self.encode(operation) {
                request.httpBody = body
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            }
            let (body, status) = try await send(request)
            switch (operation, status) {
            case (.history, 200): return .history(try HouseHistory.decode(body))
            case (.enter, 200): return .entered(try HouseSnapshot.decode(body))
            case (.say, 200): return .sent(try HouseSpeechResult.decode(body))
            case (.locationReads, 200): return .locationReads(try HouseLocationReads.decode(body))
            case (.locationPresence, 200): return .locationPresence(try HouseSnapshot.decode(body))
            case (.wake, 202): return .wakeAccepted(expiresAt: try HouseWakeAccepted.decode(body).expiresAt)
            case (.leave, 204), (.read, 204), (.view, 204), (.companion, 204): return .done
            default: return .failed(status: status, reason: AppLogin.errorCode(from: body))
            }
        } catch {
            return .failed(status: nil, reason: nil)
        }
    }

    private func fetchImage(_ original: URLRequest, using session: URLSession) async throws -> HouseRequestResult {
        var request = original
        request.setValue("image/*", forHTTPHeaderField: "Accept")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let (bytes, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { return .failed(status: nil, reason: nil) }
        guard http.statusCode == 200, http.mimeType?.hasPrefix("image/") == true, bytes.count <= 10 * 1024 * 1024 else {
            return .failed(status: http.statusCode, reason: nil)
        }
        return .media(bytes)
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

    func uploadPush(_ scope: HousePushScope, token: Data) async -> PushUploadResult {
        guard let pushKeys, let value = Bundle.main.object(forInfoDictionaryKey: "PenelopePushEnvironment") as? String,
            let environment = HousePushEnvironment(rawValue: value) else { return .completed }
        do {
            guard let credential = try keychain.read(scope.origin) else { return .unauthorized }
            let publicKey = try pushKeys.publicKey(for: scope)
            let registration = HousePushRegistration(deviceToken: token, environment: environment, publicKey: publicKey)
            var request = request(scope.origin, "api/app/push", token: credential)
            request.httpMethod = "PUT"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try registration.encode()
            let (body, status) = try await send(request)
            if status == 401, AppLogin.errorCode(from: body) == "unauthorized" { return .unauthorized }
            return .completed
        } catch {
            return .completed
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
                var removePush = request(origin, "api/app/push", token: token)
                removePush.httpMethod = "DELETE"
                _ = try? await send(removePush)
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

    @concurrent private static func encode(_ operation: HouseRequest) async -> Data? { operation.json }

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
