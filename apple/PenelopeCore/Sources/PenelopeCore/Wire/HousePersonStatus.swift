import Foundation

public struct HousePersonStatus: Decodable, Equatable, Sendable {
    public struct Sleep: Decodable, Equatable, Sendable {
        public enum State: String, Decodable, Sendable { case awake, asleep }

        public let state: State
        public let since: String
        public let wakeAt: String?

        public init(state: State, since: String, wakeAt: String? = nil) {
            self.state = state
            self.since = since
            self.wakeAt = wakeAt
        }
    }

    public struct Note: Decodable, Equatable, Sendable {
        public let text: String
        public let writtenAt: String

        public init(text: String, writtenAt: String) {
            self.text = text
            self.writtenAt = writtenAt
        }
    }

    public var sleep: Sleep?
    public var note: Note?

    public init(sleep: Sleep? = nil, note: Note? = nil) {
        self.sleep = sleep
        self.note = note
    }

    public static func decode(_ data: Data) throws -> Self {
        try HouseSnapshot.decoder().decode(Self.self, from: data)
    }
}

public enum HousePersonStatusChange: Equatable, Sendable, Encodable {
    case awake, asleep(wakeAt: Date?), note(String?)

    private enum CodingKeys: String, CodingKey {
        case state, wakeAt = "wake_at", text
    }

    public func encode(to encoder: Encoder) throws {
        var body = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .awake:
            try body.encode("awake", forKey: .state)
        case .asleep(let wakeAt):
            try body.encode("asleep", forKey: .state)
            try body.encodeIfPresent(wakeAt?.ISO8601Format(Date.ISO8601FormatStyle(includingFractionalSeconds: true)), forKey: .wakeAt)
        case .note(let text):
            try body.encode(text, forKey: .text)
        }
    }
}
