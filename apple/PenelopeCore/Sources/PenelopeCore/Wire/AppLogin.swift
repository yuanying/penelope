import Foundation

public enum AppLogin {
    public static let callbackScheme = "penelope"

    public enum Callback: Equatable, Sendable {
        case code(String)
        case refused(String)
    }

    public static func startURL(origin: URL, challenge: String) -> URL {
        var components = URLComponents(url: origin, resolvingAgainstBaseURL: false)!
        components.path = "/auth/app/start"
        components.queryItems = [
            URLQueryItem(name: "code_challenge", value: challenge),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
        ]
        return components.url!
    }

    public static func callback(from url: URL) -> Callback? {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
            parts.scheme == callbackScheme, parts.host == "auth", parts.path.isEmpty,
            parts.user == nil, parts.password == nil, parts.port == nil, parts.fragment == nil,
            let items = parts.queryItems, items.count == 1,
            let item = items.first, let value = item.value, !value.isEmpty
        else { return nil }
        switch item.name {
        case "code": return .code(value)
        case "error": return .refused(value)
        default: return nil
        }
    }

    public static func tokenRequest(code: String, verifier: String, deviceName: String) -> Data {
        let scalars = deviceName.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) }
        let trimmed = String(String.UnicodeScalarView(scalars)).trimmingCharacters(in: .whitespacesAndNewlines)
        let name = trimmed.isEmpty ? "iPhone" : String(trimmed.unicodeScalars.prefix(100))
        let body = ["code": code, "code_verifier": verifier, "device_name": name]
        return try! JSONSerialization.data(withJSONObject: body)
    }

    public static func token(from data: Data) -> String? {
        struct Wire: Decodable { var token: String }
        guard let token = (try? JSONDecoder().decode(Wire.self, from: data))?.token,
            token.utf8.count == 43,
            token.utf8.allSatisfy({ byte in
                switch byte {
                case 45, 48...57, 65...90, 95, 97...122: true
                default: false
                }
            })
        else { return nil }
        return token
    }

    public static func errorCode(from data: Data) -> String? {
        struct Wire: Decodable { var error: String }
        return (try? JSONDecoder().decode(Wire.self, from: data))?.error
    }
}

public enum HouseAddress {
    public static func parse(_ typed: String) -> Result<URL, Failure> {
        let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return .failure(.invalid) }
        let url = text.contains("://") ? text : "https://" + text
        guard let parsed = URLComponents(string: url),
            let host = parsed.host, !host.isEmpty, !host.contains(where: { $0.isWhitespace }),
            parsed.user == nil, parsed.password == nil,
            parsed.port.map({ (1...65535).contains($0) }) ?? true
        else { return .failure(.invalid) }
        if parsed.scheme?.lowercased() == "http" { return .failure(.requiresHTTPS) }
        guard parsed.scheme?.lowercased() == "https" else { return .failure(.invalid) }
        var origin = URLComponents()
        origin.scheme = "https"
        origin.host = host.lowercased()
        origin.port = parsed.port == 443 ? nil : parsed.port
        guard let result = origin.url else { return .failure(.invalid) }
        return .success(result)
    }

    public enum Failure: Error, Equatable, Sendable {
        case invalid
        case requiresHTTPS
    }
}

public enum HouseProbe {
    public enum Result: Equatable, Sendable {
        case available
        case notHouse
        case unreachable
        case requiresHTTPS
        case loginNotConfigured
    }

    public static func isHealthy(status: Int, body: Data) -> Bool {
        struct Health: Decodable { var ok: Bool }
        return status == 200 && (try? JSONDecoder().decode(Health.self, from: body))?.ok == true
    }

    // Both the house and a deployment answer /healthz with ok: true. Without a challenge,
    // the house's app-login endpoint answers before starting a GitHub login.
    public static func loginAvailability(status: Int, body: Data) -> Result {
        switch (status, AppLogin.errorCode(from: body)) {
        case (400, "invalid-code-challenge"): .available
        case (503, "app-login-requires-https"): .requiresHTTPS
        case (503, "login-not-configured"): .loginNotConfigured
        default: .notHouse
        }
    }
}
