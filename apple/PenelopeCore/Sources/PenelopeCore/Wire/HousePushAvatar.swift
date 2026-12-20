import Foundation

public struct HousePushAvatar: Codable, Hashable, Sendable {
    public let speakerID: String
    public let expression: String?

    public init(speakerID: String, expression: String?) {
        self.speakerID = speakerID
        self.expression = expression
    }
}

extension HouseSnapshot {
    var widgetResidentNames: [String: String] {
        var names: [String: String] = [:]
        for resident in residents where resident.kind == .agent { names[resident.id] = resident.name }
        return names
    }

    var pushAvatarSources: [HousePushAvatar: URL] {
        var sources: [HousePushAvatar: URL] = [:]
        for resident in residents + direct.compactMap(\.agent) where resident.id != you.id {
            if let url = Self.pushAvatarURL(resident.avatarUrl) {
                sources[.init(speakerID: resident.id, expression: nil)] = url
            }
            for (expression, value) in resident.avatarUrls ?? [:] {
                if let url = Self.pushAvatarURL(value) {
                    sources[.init(speakerID: resident.id, expression: expression)] = url
                }
            }
        }
        return sources
    }

    private static func pushAvatarURL(_ text: String?) -> URL? {
        guard let url = WebLink.url(text), url.scheme?.lowercased() == "https", url.fragment == nil else { return nil }
        return url
    }
}
