#if DEBUG
    import Foundation
    import PenelopeCore
    import PenelopePush
    import UIKit
    import UserNotifications
    import WidgetKit

    @MainActor
    final class DemoWorld: AppWorld {
        enum Scene: String {
            case setup, login, floor, room, peek, recipients, undelivered, direct, media, offline, push, widgets, profiles
            case wrongAddress = "wrong-address"
            case sleepingDirect = "sleeping-direct"
            case followEnd = "follow-end"
            case locationOn = "location-on"
            case locationOff = "location-off"
            case locationMoved = "location-moved"
            case locationPermission = "location-permission"
            case locationPlace = "location-place"
            case locationMissing = "location-missing"
            case locationNoSender = "location-no-sender"
            case locationInRoom = "location-in-room"
            case locationSimulator = "location-simulator"
        }

        static var requested: Scene? {
            guard let name = UserDefaults.standard.string(forKey: "PenelopeDemo") else { return nil }
            return Scene(rawValue: name)
        }

        private let scene: Scene
        private let origin = URL(string: "https://house.example.com")!
        private var home = floor
        private var stream: AsyncStream<HouseStreamMessage>.Continuation?
        private var connections = 0
        private var sent: [ConversationRef: [String]] = [:]
        private var sentImages: [String: Data] = [:]
        private var nextSeq = 100
        private var locationSink = EventSink.ignored
        private let systemLocation: PhoneLocation?
        private let demoSender = HouseLocationSender(id: "demo-phone", name: "あおいの iPhone")

        init(scene: Scene) {
            self.scene = scene
            systemLocation = scene == .locationSimulator ? PhoneLocation() : nil
            if scene.rawValue.hasPrefix("location-") { setUpLocationScene() }
            if scene == .sleepingDirect { home.direct[2].sleeping = true }
            if scene == .profiles { home = Self.profileFloor }
            if scene == .followEnd { home.rooms[0].occupants[1].status?.activity = nil }
            if scene == .widgets {
                removeSelf()
                let owner = home.you
                home.rooms[1].occupants.append(owner)
            }
        }

        var script: [AppEvent] {
            switch scene {
            case .wrongAddress: [.addressChanged("https://example.com"), .addressSubmitted]
            default: []
            }
        }

        var readyScript: [AppEvent] {
            let living = ConversationRef.room("living")
            return switch scene {
            case .room, .media, .followEnd: [.conversationOpened(living)]
            case .peek: [.conversationOpened(.room("den"))]
            case .recipients: [.conversationOpened(living), .toggleRecipient(living, "sora")]
            case .undelivered: [.conversationOpened(living), .toggleRecipient(living, "yuki"),
                .messageChanged(living, "写真、よかったらあとで見てね。"), .sendMessage(living)]
            case .direct, .sleepingDirect: [.conversationOpened(.dm("nagi"))]
            case .offline: [.conversationOpened(living)]
            case .locationOn, .locationOff, .locationMoved: [.settingsOpened]
            case .locationPermission: [.settingsOpened, .locationSharingChanged(true)]
            case .locationPlace, .locationMissing, .locationNoSender, .locationInRoom, .locationSimulator: [.ownProfileOpened]
            default: []
            }
        }

        func loadHouse() -> (origin: URL?, hasCredential: Bool) {
            switch scene {
            case .setup, .wrongAddress: (nil, false)
            case .login: (origin, false)
            default: (origin, true)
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
            connections += 1
            let (events, continuation) = AsyncStream<HouseStreamMessage>.makeStream()
            stream = continuation
            defer { continuation.finish() }
            house(home)
            if scene != .offline || connections == 1 {
                message(.ready(connection: "demo-\(connections)", house: home))
            }
            let reply = scene == .followEnd ? Task { await demoReply(on: continuation) } : nil
            defer { reply?.cancel() }
            for await event in events { message(event) }
            return .failed
        }

        func request(_ operation: HouseRequest, at origin: URL) async -> HouseRequestResult {
            switch operation {
            case .history(let ref, let before):
                let rows = before == nil ? Array((history(ref) + (sent[ref] ?? [])).reversed()) : [
                    row(ref, id: "older", seq: 1, actor: Self.selfActor, text: "また明日。", time: "2029-12-31T15:48:00Z")
                ]
                let cursor = ref == .room("living") && before == nil ? ",\"before\":\"earliest\"" : ""
                if scene == .offline { stream?.finish() }
                return .history(try! HouseHistory.decode(Data("{\"events\":[\(rows.joined(separator: ","))]\(cursor)}".utf8)))
            case .enter(let id, _):
                if let index = home.rooms.firstIndex(where: { $0.id == id }) {
                    removeSelf()
                    let owner = home.you
                    home.rooms[index].occupants.append(owner)
                    home.locationSharing?.outing = nil
                    stream?.yield(.house(home))
                }
                return .entered(home)
            case .leave:
                removeSelf()
                if home.locationSharing != nil {
                    home.locationSharing?.outing = Self.emptyOuting()
                }
                stream?.yield(.house(home))
                return .done
            case .say(let ref, _, let text, let to, let images):
                if !images.isEmpty { try? await Task.sleep(for: .seconds(4)) }
                nextSeq += 1
                let id = "sent-\(nextSeq)"
                let status = ref == .dm("nagi") ? "pending" : nil
                let attachments = images.enumerated().map { index, image in
                    let key = "\(id)-\(index)"
                    sentImages[key] = image.data
                    return ["id": key, "name": image.name]
                }
                let payload = row(ref, id: id, seq: nextSeq, actor: Self.selfActor, text: text, to: to, delivery: status,
                    attachments: attachments, time: "2030-01-01T08:46:00Z")
                sent[ref, default: []].append(payload)
                let kind: String
                if case .room = ref { kind = "room" } else { kind = "dm" }
                if let update = HouseStreamMessage.decode(.init(event: kind, data: payload)) { stream?.yield(update) }
                let missed = to.contains("yuki") ? Self.yukiActor : ""
                return .sent(try! HouseSpeechResult.decode(Data("{\"id\":\"\(id)\",\"not_delivered\":[\(missed)]}".utf8)))
            case .read(let ref, _):
                switch ref {
                case .room(let id): home.unread.rooms[id] = 0
                case .dm(let id): home.unread.dms[id] = 0
                }
                stream?.yield(.house(home))
                return .done
            case .view: return .done
            case .locationPresence: return .locationPresence(home)
            case .locationReads:
                let ages: [(String, TimeInterval)] = [(Self.soraActor, 1_680), (Self.yukiActor, 93_600),
                    (Self.nagiActor, 172_800), (Self.soraActor, 200_000), (Self.nagiActor, 250_000)]
                let rows = scene == .locationPlace || scene == .locationSimulator ? ages.map { agent, age in
                    #"{"agent":\#(agent),"requested_at":"\#(Date.now.addingTimeInterval(-age).ISO8601Format())"}"#
                } : []
                return .locationReads(try! HouseLocationReads.decode(Data("{\"reads\":[\(rows.joined(separator: ","))]}".utf8)))
            case .media(.attachment(let id)):
                if id == "landscape" { return .media(Self.landscape) }
                if let data = sentImages[id] { return .media(data) }
                return .failed(status: 404, reason: nil)
            case .media(.avatar(let url)):
                let name = url.lastPathComponent
                return .media(Self.face(smiling: name == "happy.png", sleeping: name == "sleepy.png"))
            }
        }

        func restoreLocation(at origin: URL) -> LocationCheckpoint? { nil }
        func saveLocation(_ checkpoint: LocationCheckpoint?, at origin: URL) {}
        func observeLocation(_ sink: EventSink) {
            locationSink = sink
            if let systemLocation { systemLocation.observe(sink) }
            else { sink(.locationAuthorization(scene == .locationPermission ? .whenInUse : .always)) }
        }
        func authorizeLocation() {
            if let systemLocation { systemLocation.authorize() }
            else { locationSink(.locationAuthorization(.always)) }
        }
        func monitorLocation(_ enabled: Bool) { systemLocation?.setMonitoring(enabled) }
        func measureLocation() { systemLocation?.measure() }
        func resolveLocation(_ fix: LocationFix) async -> String? { await systemLocation?.place(for: fix) }
        func cancelLocationResolution() { systemLocation?.cancelResolution() }
        func openLocationSettings() {}

        func changeLocationSender(at origin: URL, enabled: Bool) async -> LocationSenderResult {
            home.locationSharing?.isSender = enabled
            home.locationSharing?.sender = enabled ? demoSender : nil
            if !enabled { home.locationSharing?.outing?.location = nil }
            stream?.yield(.house(home))
            return enabled ? .selected(demoSender) : .removed
        }

        func uploadLocation(_ upload: HouseLocationUpload, at origin: URL) async -> HouseLocationUploadResult {
            if home.locationSharing?.outing == nil { return .accepted(.inRoom) }
            home.locationSharing?.outing?.location = .init(place: upload.place, measuredAt: upload.fix.measuredAt.ISO8601Format())
            stream?.yield(.house(home))
            return .accepted(.stored)
        }

        private func setUpLocationScene() {
            let inside = scene == .locationInRoom
            let selected = [.locationOn, .locationPlace, .locationMissing, .locationInRoom, .locationSimulator].contains(scene)
            let decoder = JSONDecoder()
            decoder.keyDecodingStrategy = .convertFromSnakeCase
            home.locationSharing = try! decoder.decode(HouseLocationSharing.self, from: Data("{}".utf8))
            home.locationSharing?.isSender = selected
            home.locationSharing?.sender = selected ? demoSender : scene == .locationMoved ? .init(id: "other", name: "予備の iPhone") : nil
            if !inside {
                removeSelf()
                home.locationSharing?.outing = Self.emptyOuting()
            }
            if scene == .locationPlace {
                home.locationSharing?.outing?.location = .init(place: "鎌倉・長谷のあたり",
                    measuredAt: Date.now.addingTimeInterval(-780).ISO8601Format())
            }
        }

        private static func emptyOuting() -> HouseLocationSharing.Outing {
            try! JSONDecoder().decode(HouseLocationSharing.Outing.self, from: Data("{}".utf8))
        }

        func checkPushScope(_ scope: HousePushScope) {
            #if targetEnvironment(simulator)
                guard scene == .push, let raw = UserDefaults.standard.string(forKey: "PenelopePushDemoKey"),
                    let key = Data(base64Encoded: raw) else { return }
                try? PushKeychain()?.seedSimulatorDemo(key, for: scope)
            #endif
        }

        func refreshPushAvatars(_ scope: HousePushScope, sources: [HousePushAvatar: URL], residentNames: [String: String]) async {
            #if targetEnvironment(simulator)
                guard scene == .widgets, !Task.isCancelled, let cache = PushAvatarCache(),
                    let missing = try? cache.prepare(scope, sources: sources, residentNames: residentNames) else { return }
                for source in missing {
                    try? cache.store(Self.face(smiling: source.lastPathComponent == "happy.png"), from: source)
                }
                WidgetCenter.shared.reloadTimelines(ofKind: ResidentWidgetKind.name)
            #endif
        }
        func invalidatePush() {}

        func authorizePush() async -> Bool {
            #if targetEnvironment(simulator)
                if scene == .push {
                    return (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) == true
                }
            #endif
            return false
        }

        func requestPushDeviceToken() {}
        func uploadPush(_ scope: HousePushScope, token: Data) async -> PushUploadResult { .completed }

        func pushDestination(_ payload: HousePushPayload) -> HousePushDestination? {
            #if targetEnvironment(simulator)
                if scene == .push { return PushKeychain()?.preview(payload)?.destination }
            #endif
            return nil
        }

        func setPushBadge(_ count: Int) {
            if scene == .push { UNUserNotificationCenter.current().setBadgeCount(count, withCompletionHandler: nil) }
        }

        func openWebLink(_ url: URL) {}

        func forgetHouse(_ origin: URL) async -> ForgetResult { .revoked }

        private func removeSelf() {
            let ownerID = home.you.id
            for index in home.rooms.indices {
                home.rooms[index].occupants.removeAll { $0.kind == .person && $0.id == ownerID }
            }
        }

        private func demoReply(on stream: AsyncStream<HouseStreamMessage>.Continuation) async {
            guard (try? await Task.sleep(for: .seconds(8))) != nil else { return }
            nextSeq += 1
            let ref = ConversationRef.room("living")
            let text = """
                ## 庭の便り

                今朝は庭を一周しました。**朝露**がまだ草に残っていて、足もとがきらきらしていたよ。

                - 木の下で小さな鳥が鳴いていました。
                - ベンチの隣では花が咲き始めました。
                - 窓辺からも見えるので、あとで一緒に見ようね。

                帰り道で撮った写真です。
                """
            let payload = row(ref, id: "garden-reply", seq: nextSeq, actor: Self.soraActor, text: text,
                expression: "happy", attachments: [["id": "landscape", "name": "庭の写真.png"]], time: "2030-01-01T08:45:00Z")
            if let update = HouseStreamMessage.decode(.init(event: "room", data: payload)) { stream.yield(update) }
            guard (try? await Task.sleep(for: .seconds(2))) != nil else { return }
            home.rooms[0].occupants[1].status?.activity = "thinking"
            stream.yield(.house(home))
        }

        private func history(_ ref: ConversationRef) -> [String] {
            switch ref {
            case .room("living"):
                var rows = [
                    row(ref, id: "tea", seq: 8, actor: Self.soraActor, text: "お茶、淹れました。**ほうじ茶**にしたよ。"),
                    row(ref, id: "thanks", seq: 9, actor: Self.selfActor, text: "ありがとう。窓辺にいるね。", to: ["sora"], time: "2030-01-01T08:42:00Z"),
                    row(ref, id: "window", seq: 10, actor: Self.soraActor, text: "窓から日が差してきたね。",
                        time: "2030-01-01T08:43:00Z")
                ]
                if scene == .followEnd {
                    let earlier = (2..<8).map { seq in
                        row(ref, id: "garden-\(seq)", seq: seq, actor: Self.soraActor,
                            text: "庭の話 \(seq)。今日は小道を歩いて、花の様子を見てきたよ。", time: "2030-01-01T08:3\(seq):00Z")
                    }
                    rows.insert(contentsOf: earlier, at: 0)
                }
                if scene == .media {
                    rows.append(row(ref, id: "picture", seq: 11, actor: Self.soraActor, text: "窓の外、きれいだったよ。",
                        expression: "happy", attachments: [["id": "landscape", "name": "窓の外.png"]], time: "2030-01-01T08:44:00Z"))
                }
                return rows
            case .room("den"):
                return [row(ref, id: "book", seq: 7, actor: Self.yukiActor, text: "読み終えた本、棚に戻したよ。")]
            case .dm("nagi"):
                return [
                    row(ref, id: "walk", seq: 5, actor: Self.nagiActor, text: "川沿いを散歩してきます。"),
                    row(ref, id: "wait", seq: 6, actor: Self.selfActor, text: "帰ったら、散歩のお話を聞かせて。", delivery: "expired",
                        time: "2030-01-01T08:43:00Z")
                ]
            default: return []
            }
        }

        private func row(_ ref: ConversationRef, id: String, seq: Int, actor: String, text: String, to: [String] = [],
            delivery: String? = nil, expression: String? = nil, attachments: [[String: String]] = [],
            time: String = "2030-01-01T08:40:00Z"
        ) -> String {
            let destination: String
            switch ref {
            case .room(let id): destination = "\"room\":{\"id\":\"\(id)\"},\"to\":\(json(to))"
            case .dm(let id): destination = "\"dm\":{\"agent_id\":\"\(id)\",\"owner_id\":\"you\"}"
            }
            let status = delivery.map { ",\"delivery_status\":\(json($0))" } ?? ""
            let face = expression.map { ",\"expression\":\(json($0))" } ?? ""
            let images = attachments.isEmpty ? "" : ",\"images\":\(json(attachments))"
            return "{\(destination),\"kind\":\"speech\",\"id\":\"\(id)\",\"seq\":\(seq),\"actor\":\(actor),\"text\":\(json(text)),\"occurred_at\":\"\(time)\"\(status)\(face)\(images)}"
        }

        private func json(_ value: some Encodable) -> String {
            String(decoding: try! JSONEncoder().encode(value), as: UTF8.self)
        }

        private static let selfActor = #"{"id":"you","name":"あおい","kind":"person"}"#
        private static let soraActor = #"{"id":"sora","name":"そら","kind":"agent"}"#
        private static let yukiActor = #"{"id":"yuki","name":"ゆき","kind":"agent"}"#
        private static let nagiActor = #"{"id":"nagi","name":"なぎ","kind":"agent"}"#

        private static func face(smiling: Bool, sleeping: Bool = false) -> Data {
            UIGraphicsImageRenderer(size: CGSize(width: 64, height: 64)).pngData { context in
                let ctx = context.cgContext
                ctx.setFillColor(UIColor(red: 0.87, green: 0.93, blue: 0.99, alpha: 1).cgColor)
                ctx.fill(CGRect(x: 0, y: 0, width: 64, height: 64))
                ctx.setFillColor(UIColor(red: 0.99, green: 0.79, blue: 0.44, alpha: 1).cgColor)
                ctx.fillEllipse(in: CGRect(x: 9, y: 9, width: 46, height: 46))
                ctx.setFillColor(UIColor.darkGray.cgColor)
                if sleeping {
                    ctx.fill(CGRect(x: 21, y: 27, width: 7, height: 2))
                    ctx.fill(CGRect(x: 37, y: 27, width: 7, height: 2))
                } else {
                    ctx.fillEllipse(in: CGRect(x: 22, y: 24, width: 4, height: 5))
                    ctx.fillEllipse(in: CGRect(x: 38, y: 24, width: 4, height: 5))
                }
                ctx.setStrokeColor(UIColor.darkGray.cgColor)
                ctx.setLineWidth(2)
                ctx.move(to: CGPoint(x: 25, y: 37))
                ctx.addQuadCurve(to: CGPoint(x: 39, y: 37), control: CGPoint(x: 32, y: smiling ? 50 : 37))
                ctx.strokePath()
            }
        }

        private static let landscape = UIGraphicsImageRenderer(size: CGSize(width: 320, height: 220)).pngData { context in
            let ctx = context.cgContext
            ctx.setFillColor(UIColor(red: 0.90, green: 0.93, blue: 0.86, alpha: 1).cgColor)
            ctx.fill(CGRect(x: 0, y: 0, width: 320, height: 220))
            ctx.setFillColor(UIColor(red: 1, green: 0.73, blue: 0.39, alpha: 1).cgColor)
            ctx.fillEllipse(in: CGRect(x: 202, y: 25, width: 66, height: 66))
            ctx.setFillColor(UIColor(red: 0.41, green: 0.59, blue: 0.57, alpha: 1).cgColor)
            ctx.fillEllipse(in: CGRect(x: -50, y: 89, width: 285, height: 274))
            ctx.setFillColor(UIColor(red: 0.30, green: 0.46, blue: 0.43, alpha: 1).cgColor)
            ctx.fillEllipse(in: CGRect(x: 83, y: 132, width: 300, height: 270))
        }

        private static let profileFloor: HouseSnapshot = {
            var home = floor
            home.rooms[0].occupants[1].expression = "happy"
            home.rooms[0].occupants[1].status?.mood = "窓辺でひと休み。"
            home.rooms[0].occupants[1].status?.sleepiness = 24
            home.rooms[0].occupants[2].avatarUrls = ["sleepy": "https://images.example.com/sleepy.png"]
            home.rooms[0].occupants[2].status?.sleepiness = 94
            home.away[0].status = home.rooms[0].occupants[1].status
            home.away[0].status?.mood = "川沿いを散歩しています。"
            home.away[0].status?.activity = nil
            home.away[0].avatarUrl = "https://images.example.com/neutral.png"
            let guests = """
                [{"id":"mugi","name":"むぎ","kind":"agent","connected":false,"status":null},
                 {"id":"hinata","name":"ひなた","kind":"person","connected":true}]
                """
            home.rooms[1].occupants = try! JSONDecoder().decode([HouseSnapshot.Resident].self, from: Data(guests.utf8))
            return home
        }()

        private static let floor = try! HouseSnapshot.decode(Data("""
            {
              "name": "ひだまりの家",
              "you": {"id":"you","name":"あおい","kind":"person"},
              "rooms": [
                {"id":"living","name":"居間","description":"お茶を飲んだり、おしゃべりしたり。","capacity":4,
                 "occupants":[
                   {"id":"you","name":"あおい","kind":"person","connected":true},
                   {"id":"sora","name":"そら","kind":"agent","connected":true,
                    "avatar_urls":{"neutral":"https://images.example.com/neutral.png","happy":"https://images.example.com/happy.png"},
                    "personal_url":"https://sora.example.com/",
                    "status":{"sleep":{"state":"awake"},"activity":"thinking"}},
                   {"id":"yuki","name":"ゆき","kind":"agent","connected":true,
                    "status":{"sleep":{"state":"asleep","wake_at":"2030-01-01T11:30:00.000Z"}}}],
                 "last_speech":{"actor":{"id":"sora","name":"そら","kind":"agent"},"text":"お茶、淹れました。"}},
                {"id":"den","name":"小さな書斎","description":"静かに本を読む部屋。","capacity":2,
                 "occupants":[],"last_speech":null}
              ],
              "away":[{"id":"nagi","name":"なぎ","kind":"agent","personal_url":"https://nagi.example.com/"}],
              "direct":[
                {"agent_id":"sora","send":"in-room","connected":true,"sleeping":false},
                {"agent_id":"yuki","send":"in-room","connected":true,"sleeping":false},
                {"agent_id":"nagi","send":"ready","connected":true,"sleeping":false,"activity":"thinking"}
              ],
              "unread":{"rooms":{"living":3,"den":0},"dms":{"sora":0,"yuki":0,"nagi":2},"badge":2}
            }
            """.utf8))
    }
#endif
