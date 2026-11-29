#if DEBUG
    import Foundation
    import PenelopeCore

    @MainActor
    final class DemoWorld: AppWorld {
        enum Scene: String {
            case setup, login, floor
            case wrongAddress = "wrong-address"
        }

        static var requested: Scene? {
            guard let name = UserDefaults.standard.string(forKey: "PenelopeDemo") else { return nil }
            return Scene(rawValue: name)
        }

        private let scene: Scene
        private let origin = URL(string: "https://house.example.com")!

        init(scene: Scene) {
            self.scene = scene
        }

        var script: [AppEvent] {
            switch scene {
            case .wrongAddress: [.addressChanged("https://example.com"), .addressSubmitted]
            default: []
            }
        }

        func loadHouse() -> (origin: URL?, hasCredential: Bool) {
            switch scene {
            case .setup, .wrongAddress: (nil, false)
            case .login: (origin, false)
            case .floor: (origin, true)
            }
        }

        func saveHouse(_ origin: URL?) {}

        func checkHouse(_ origin: URL) async -> HouseProbe.Result {
            origin == self.origin ? .available : .notHouse
        }

        func signIn(to origin: URL) async -> SignInResult { .success }

        func connect(
            to origin: URL,
            house: @MainActor (HouseSnapshot) -> Void,
            message: @MainActor (HouseStreamMessage) -> Void
        ) async -> ConnectionEnd {
            house(Self.floor)
            message(.ready(connection: "demo", house: Self.floor))
            let (stream, continuation) = AsyncStream<Void>.makeStream()
            defer { continuation.finish() }
            for await _ in stream {}
            return .failed
        }

        func forgetHouse(_ origin: URL) async -> ForgetResult { .revoked }

        private static let floor = try! HouseSnapshot.decode(Data("""
            {
              "name": "ひだまりの家",
              "you": {"id":"you","name":"あおい","kind":"person"},
              "rooms": [
                {"id":"living","name":"居間","description":"お茶を飲んだり、おしゃべりしたり。","capacity":4,
                 "occupants":[
                   {"id":"you","name":"あおい","kind":"person","connected":true},
                   {"id":"sora","name":"そら","kind":"agent","connected":true,
                    "status":{"sleep":{"state":"awake"},"activity":"thinking"}}],
                 "last_speech":{"actor":{"id":"sora","name":"そら","kind":"agent"},"text":"お茶、淹れました。"}},
                {"id":"den","name":"小さな書斎","description":"静かに本を読む部屋。","capacity":2,
                 "occupants":[
                   {"id":"yuki","name":"ゆき","kind":"agent","connected":true,
                    "status":{"sleep":{"state":"asleep","wake_at":"2030-01-01T22:30:00.000Z"}}}],
                 "last_speech":null}
              ],
              "away":[{"id":"nagi","name":"なぎ","kind":"agent"}],
              "direct":[
                {"agent_id":"sora","sleeping":false},
                {"agent_id":"yuki","sleeping":false},
                {"agent_id":"nagi","sleeping":false}
              ],
              "unread":{"rooms":{"living":3,"den":0},"dms":{"sora":0,"yuki":0,"nagi":2},"badge":2}
            }
            """.utf8))
    }
#endif
