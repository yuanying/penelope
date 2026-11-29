import CryptoKit
import Foundation
import PenelopeCore
import Security

public struct PushKeychain {
    private struct Record: Codable {
        let scope: HousePushScope
        let privateKey: Data
    }

    private let group: String

    public init?() {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "PenelopePushAppGroup") as? String, !group.isEmpty else {
            return nil
        }
        self.group = group
    }

    public func preview(_ payload: HousePushPayload) -> HousePushPreview? {
        guard let record = try? read(),
            let key = try? P256.KeyAgreement.PrivateKey(rawRepresentation: record.privateKey)
        else { return nil }
        return PushCrypto.preview(payload, for: record.scope, using: key)
    }

    public func publicKey(for scope: HousePushScope) throws -> Data {
        if let existing = try read(), existing.scope == scope {
            return try P256.KeyAgreement.PrivateKey(rawRepresentation: existing.privateKey).publicKey.x963Representation
        }
        let key = P256.KeyAgreement.PrivateKey()
        try write(key, for: scope)
        return key.publicKey.x963Representation
    }

    public func discardOtherScope(than scope: HousePushScope) -> Bool {
        guard let record = try? read(), record.scope != scope else { return false }
        return discard()
    }

    @discardableResult
    public func discard() -> Bool {
        let status = SecItemDelete(query as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }

    #if DEBUG && targetEnvironment(simulator)
        public func seedSimulatorDemo(_ rawRepresentation: Data, for scope: HousePushScope) throws {
            try write(P256.KeyAgreement.PrivateKey(rawRepresentation: rawRepresentation), for: scope)
        }
    #endif

    private var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "penelope.house-push",
            kSecAttrAccount as String: "active-house",
            kSecAttrAccessGroup as String: group,
        ]
    }

    private func read() throws -> Record? {
        var query = query
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let bytes = item as? Data else { throw StorageError.unavailable }
        return try JSONDecoder().decode(Record.self, from: bytes)
    }

    private func write(_ key: P256.KeyAgreement.PrivateKey, for scope: HousePushScope) throws {
        let bytes = try JSONEncoder().encode(Record(scope: scope, privateKey: key.rawRepresentation))
        let update = [kSecValueData as String: bytes]
        let status = SecItemUpdate(query as CFDictionary, update as CFDictionary)
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound else { throw StorageError.unavailable }
        var item = query.merging(update) { _, value in value }
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw StorageError.unavailable }
    }

    private enum StorageError: Error { case unavailable }
}
