import AuthenticationServices
import Foundation
import PenelopeCore
import UIKit

@MainActor
final class LiveWorld: AppWorld {
    private let defaults = UserDefaults.standard
    private let keychain = TokenKeychain()
    private let session: URLSession
    private let signInSession = SignInSession()
    private static let houseKey = "houseOrigin"

    init() {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: configuration, delegate: NoRedirect(), delegateQueue: nil)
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
                guard let event = reader.feed(line: text), event.event == "ready" || event.event == "house" else {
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

    func forgetHouse(_ origin: URL) async -> ForgetResult {
        let confirmed: Bool
        do {
            if let token = try keychain.read(origin) {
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

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
