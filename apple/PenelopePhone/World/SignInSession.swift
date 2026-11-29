import AuthenticationServices
import CryptoKit
import Foundation
import PenelopeCore
import Security
import UIKit

@MainActor
final class SignInSession: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var current: (id: UUID, session: ASWebAuthenticationSession)?
    private var anchor: ASPresentationAnchor?

    func authorize(at origin: URL) async throws -> Grant {
        let verifier = try Self.verifier()
        let challenge = Self.base64url(Data(SHA256.hash(data: Data(verifier.utf8))))
        let callback = try await present(AppLogin.startURL(origin: origin, challenge: challenge))
        switch AppLogin.callback(from: callback) {
        case .code(let code): return Grant(code: code, verifier: verifier)
        case .refused(let reason): throw Failure.refused(reason)
        case nil: throw Failure.unavailable
        }
    }

    struct Grant {
        let code: String
        let verifier: String
    }

    enum Failure: Error {
        case refused(String)
        case unavailable
    }

    private func present(_ url: URL) async throws -> URL {
        guard current == nil,
            let window = UIApplication.shared.connectedScenes
                .compactMap({ $0 as? UIWindowScene })
                .filter({ $0.activationState == .foregroundActive })
                .flatMap(\.windows).first(where: \.isKeyWindow)
        else { throw Failure.unavailable }
        let id = UUID()
        anchor = window
        defer { current = nil; anchor = nil }

        return try await withCheckedThrowingContinuation { continuation in
            let auth = ASWebAuthenticationSession(url: url, callback: .customScheme(AppLogin.callbackScheme)) {
                callback, error in
                Task { @MainActor in
                    guard self.current?.id == id else { return }
                    self.current = nil
                    if let callback {
                        continuation.resume(returning: callback)
                    } else {
                        continuation.resume(throwing: error ?? Failure.unavailable)
                    }
                }
            }
            auth.presentationContextProvider = self
            current = (id, auth)
            if !auth.start() {
                current = nil
                continuation.resume(throwing: Failure.unavailable)
            }
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        anchor!
    }

    private static func verifier() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            throw Failure.unavailable
        }
        return base64url(Data(bytes))
    }

    private static func base64url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
