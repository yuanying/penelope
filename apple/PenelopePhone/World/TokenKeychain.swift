import Foundation
import Security

struct TokenKeychain {
    private let service = "penelope.house-token"

    private func query(_ origin: URL) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: origin.absoluteString,
        ]
    }

    func read(_ origin: URL) throws -> String? {
        var query = query(origin)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data,
            let token = String(data: data, encoding: .utf8)
        else { throw ReadError.unavailable }
        return token
    }

    func write(_ token: String, for origin: URL) -> Bool {
        let query = query(origin)
        let value = [kSecValueData as String: Data(token.utf8)]
        let status = SecItemUpdate(query as CFDictionary, value as CFDictionary)
        if status != errSecItemNotFound { return status == errSecSuccess }

        var item = query.merging(value) { _, new in new }
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
    }

    func delete(_ origin: URL) -> Bool {
        let status = SecItemDelete(query(origin) as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }

    private enum ReadError: Error {
        case unavailable
    }
}
