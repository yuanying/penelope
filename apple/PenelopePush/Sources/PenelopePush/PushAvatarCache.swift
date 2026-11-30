import CryptoKit
import Foundation
import PenelopeCore

public struct PushAvatarCache {
    private struct Index: Codable {
        let scope: HousePushScope
        let files: [HousePushAvatar: String]
        let residentNames: [String: String]?
    }

    private let directory: URL

    public init?() {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "PenelopePushAppGroup") as? String,
            let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
        else { return nil }
        self.init(directory: container.appending(path: "Library/Caches/NotificationAvatars", directoryHint: .isDirectory))
    }

    public init(directory: URL) {
        self.directory = directory
    }

    public func face(for preview: HousePushPreview) -> Data? {
        guard let communication = preview.communication, let index = readIndex(),
            index.scope == preview.destination.scope
        else { return nil }
        for key in communication.avatarCandidates {
            if let data = face(for: key, in: index) {
                return data
            }
        }
        return nil
    }

    public func widgetResidentNames() -> [String: String] { readIndex()?.residentNames ?? [:] }

    public func widgetResident(id: String) -> (name: String, face: Data?)? {
        guard let index = readIndex(), let name = index.residentNames?[id] else { return nil }
        let face = face(for: .init(speakerID: id, expression: "neutral"), in: index)
            ?? face(for: .init(speakerID: id, expression: nil), in: index)
        return (name, face)
    }

    public func prepare(
        _ scope: HousePushScope, sources: [HousePushAvatar: URL], residentNames: [String: String]
    ) throws -> [URL] {
        guard !sources.isEmpty || !residentNames.isEmpty else {
            discard()
            return []
        }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let index = Index(scope: scope, files: sources.mapValues(Self.filename), residentNames: residentNames)
        try JSONEncoder().encode(index).write(to: indexURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])

        let keep = Set(index.files.values).union([indexURL.lastPathComponent])
        for name in try FileManager.default.contentsOfDirectory(atPath: directory.path) where !keep.contains(name) {
            try? FileManager.default.removeItem(at: directory.appending(path: name))
        }
        let refreshBefore = Date().addingTimeInterval(-24 * 60 * 60)
        return Set(sources.values).filter { source in
            let file = directory.appending(path: Self.filename(source))
            let modified = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
            return modified.map { $0 < refreshBefore } ?? true
        }.sorted { $0.absoluteString < $1.absoluteString }
    }

    public func store(_ thumbnail: Data, from source: URL) throws {
        try thumbnail.write(
            to: directory.appending(path: Self.filename(source)),
            options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    public func discard() {
        try? FileManager.default.removeItem(at: directory)
    }

    private var indexURL: URL { directory.appending(path: "index.json") }

    private func readIndex() -> Index? {
        guard let bytes = try? Data(contentsOf: indexURL) else { return nil }
        return try? JSONDecoder().decode(Index.self, from: bytes)
    }

    private func face(for key: HousePushAvatar, in index: Index) -> Data? {
        guard let name = index.files[key] else { return nil }
        return try? Data(contentsOf: directory.appending(path: name))
    }

    private static func filename(_ url: URL) -> String {
        SHA256.hash(data: Data(url.absoluteString.utf8)).map { String(format: "%02x", $0) }.joined() + ".png"
    }
}
