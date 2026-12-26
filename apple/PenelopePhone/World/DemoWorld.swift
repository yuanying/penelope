#if DEBUG
    import AVFoundation
    import CoreImage
    import Foundation
    import PenelopeCore
    import PenelopePush
    import UIKit
    import UserNotifications
    import WidgetKit

    @MainActor
    final class DemoWorld: AppWorld {
        enum Scene: String {
            case setup, login, floor, room, peek, recipients, undelivered, direct, media, offline, push, widgets, profiles, camera
            case reactions
            case roomWords = "room-words", roomWordsError = "room-words-error"
            case widgetInputs = "widget-inputs", widgetOptions = "widget-options", widgetRewrite = "widget-rewrite"
            case widgetImages = "widget-images", widgetInputPeek = "widget-input-peek"
            case widgetRoom = "widget-room"
            case widgetRead = "widget-read"
            case widgetOne = "widget-one"
            case widgetEight = "widget-eight"
            case widgetLong = "widget-long"
            case widgetPeek = "widget-peek"
            case widgetErrors = "widget-errors"
            case widgetButtons = "widget-buttons"
            case widgetFailure = "widget-failure"
            case widgetChanged = "widget-changed"
            case widgetVerbose = "widget-verbose"
            case approvalList = "approval-list"
            case approvalAccess = "approval-access"
            case approvalStale = "approval-stale"
            case approvalDetail = "approval-detail"
            case approvalAlways = "approval-always"
            case approvalReceipt = "approval-receipt"
            case approvalBanner = "approval-banner"
            case approvalChat = "approval-chat"
            case approvalDM = "approval-dm"
            case approvalProfile = "approval-profile"
            case approvalPush = "approval-push"
            case dmFloor = "dm-floor"
            case dmList = "dm-list"
            case dmRoom = "dm-room"
            case dmDetached = "dm-detached"
            case dmLeave = "dm-leave"
            case dmJoin = "dm-join"
            case dmStop = "dm-stop"
            case dmStopping = "dm-stopping"
            case dmStopped = "dm-stopped"
            case dmResume = "dm-resume"
            case dmResuming = "dm-resuming"
            case dmTimeout = "dm-timeout"
            case dmStale = "dm-stale"
            case personStatusFloor = "person-status-floor"
            case personStatusProfile = "person-status-profile"
            case personStatusAsleep = "person-status-asleep"
            case personStatusWakePlan = "person-status-wake-plan"
            case personStatusNote = "person-status-note"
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
            case outingFloor = "outing-floor"
            case outingChat = "outing-chat"
            case outingDirect = "outing-direct"
            case outingOffer = "outing-offer"
            case outingOwnerInRoom = "outing-owner-in-room"
            case outingAgentInRoom = "outing-agent-in-room"
            case outingUnsupported = "outing-unsupported"
            case outingReturn = "outing-return"
            case outingClosed = "outing-closed"
            case outingPush = "outing-push"
            case ownerProfile = "owner-profile"
            case ownerRooms = "owner-rooms"
            case ownerMove = "owner-move"
            case ownerSleep = "owner-sleep"
            case ownerRange = "owner-range"
            case ownerPending = "owner-pending"
            case ownerFalling = "owner-falling"
            case ownerTimeout = "owner-timeout"
            case ownerDetached = "owner-detached"
            case wakeAsleep = "wake-asleep"
            case wakeOrganizing = "wake-organizing"
            case wakeConfirmation = "wake-confirmation"
            case wakeWaiting = "wake-waiting"
            case wakeTimeout = "wake-timeout"

            var demoPush: Bool { self == .push || self == .outingPush || self == .approvalPush }
        }

        static var requested: Scene? {
            guard let name = UserDefaults.standard.string(forKey: "PenelopeDemo") else { return nil }
            return Scene(rawValue: name)
        }

        private let scene: Scene
        private lazy var roomWidgets = DemoRoomWidgets(scene: scene)
        private(set) lazy var approvals = DemoApprovals(scene: scene)
        private let origin = URL(string: "https://house.example.com")!
        private var home = floor
        private var stream: AsyncStream<HouseStreamMessage>.Continuation?
        private var connections = 0
        private var sent: [ConversationRef: [String]] = [:]
        private var sentImages: [String: Data] = [:]
        private var nextSeq = 100
        @MainActor
        private struct DemoReactions {
            var version = 0
            var actors: [String: [String]] = [:]

            var fields: String {
                let groups = actors.keys.sorted().compactMap { emoji -> String? in
                    guard let users = actors[emoji], !users.isEmpty else { return nil }
                    return """
                        {"emoji":"\(emoji)","count":\(users.count),"mine":\(users.contains(DemoWorld.selfActor)),"actors":[\(users.joined(separator: ","))]}
                        """
                }
                return "\"reaction_version\":\(version),\"reactions\":[\(groups.joined(separator: ","))]"
            }
        }
        private var reactions: [String: DemoReactions] = [
            "tea": .init(actors: ["joy": [selfActor, yukiActor], "coffee": [soraActor]]),
            "thanks": .init(actors: ["wave": [soraActor]]),
        ]
        private var locationSink = EventSink.ignored
        private let systemLocation: PhoneLocation?
        private let camera: DemoCamera?
        private let cameraDepthScene: DemoDepthScene?
        private var demoUsesDepth = false
        private let demoSender = HouseLocationSender(id: "demo-phone", name: "あおいの iPhone")

        init(scene: Scene) {
            self.scene = scene
            systemLocation = scene == .locationSimulator ? PhoneLocation() : nil
            let camera = scene == .camera ? DemoCamera() : nil
            self.camera = camera
            cameraDepthScene = camera.flatMap { $0.stage.usesLiDAR ? DemoDepthScene.make(light: $0.stage.lightScene) : nil }
            if scene.rawValue.hasPrefix("dm-") {
                home = Self.profileFloor
                home.rooms[1].occupants = []
                home.direct.append(contentsOf: Self.detached)
                home.unread.dms["mugi"] = 1
                home.unread.badge += 1
                if scene == .dmStale { home.direct[3].connected = false }
                setOwnPersonStatus(.init(sleep: nil, note: nil))
            }
            if scene == .approvalChat {
                home.you.avatarUrl = "https://images.example.com/happy.png"
                home.rooms[0].occupants[0].avatarUrl = home.you.avatarUrl
                setOwnPersonStatus(.init(sleep: nil, note: .init(text: "お茶をいれています", writtenAt: Date.now.ISO8601Format())))
                home.locationSharing = Self.emptyLocationSharing()
            }
            if scene == .roomWords || scene == .roomWordsError {
                home.rooms[0].description = "こたつを出しました。みかんはかごの中です。"
                home.rooms[0].descriptionEdit = .init(author: home.rooms[0].occupants[1], writtenAt: Date.now.ISO8601Format())
                home.rooms[0].canResetDescription = true
            }
            if scene == .camera { setUpCameraScene() }
            if scene.rawValue.hasPrefix("location-") { setUpLocationScene() }
            if scene.rawValue.hasPrefix("outing-") { setUpOutingScene() }
            if scene == .sleepingDirect { home.direct[2].sleeping = true }
            if scene == .profiles || scene.rawValue.hasPrefix("wake-") { home = Self.profileFloor }
            if scene.rawValue.hasPrefix("person-status-") { setUpPersonStatusScene() }
            if scene == .wakeOrganizing { home.rooms[0].occupants[2].status?.sleep.state = .fallingAsleep }
            if scene.rawValue.hasPrefix("owner-") {
                home = Self.profileFloor
                home.locationSharing = Self.emptyLocationSharing()
                home.rooms[1].occupants.removeFirst()
                home.rooms[1].capacity = 1
                var room = home.rooms[1]
                room.occupants = []
                room.id = "terrace"
                room.name = "テラス"
                room.description = "外の風が通るところ。"
                home.rooms.append(room)
                home.direct.append(contentsOf: Self.detached)
            }
            let residents = home.rooms.flatMap(\.occupants) + home.away
            for index in home.direct.indices where home.direct[index].connected {
                let peer = home.direct[index]
                let agent = residents.first { $0.kind == .agent && $0.id == peer.agentId }
                home.direct[index].sleep = agent?.status?.sleep ?? .init(state: peer.sleeping ? .asleep : .awake)
            }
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
            if scene.rawValue.hasPrefix("owner-") { return ownerScript }
            let yuki = home.rooms[0].occupants.first { $0.id == "yuki" }
            return switch scene {
            case .camera:
                cameraScript(living)
            case .roomWords, .roomWordsError: [.conversationOpened(living), .roomResidents(true)]
            case .widgetInputs, .widgetOptions, .widgetRewrite, .widgetImages,
                .widgetRoom, .widgetRead, .widgetOne, .widgetEight, .widgetLong, .widgetErrors,
                .widgetButtons, .widgetFailure, .widgetChanged, .widgetVerbose: [.conversationOpened(living)]
            case .room, .media, .followEnd, .reactions, .approvalChat: [.conversationOpened(living)]
            case .approvalProfile:
                home.rooms[0].occupants.first { $0.id == "sora" }.map { [.profileOpened($0.ref)] } ?? []
            case .peek, .widgetPeek, .widgetInputPeek: [.conversationOpened(.room("den"))]
            case .recipients: [.conversationOpened(living), .toggleRecipient(living, "sora")]
            case .undelivered: [.conversationOpened(living), .toggleRecipient(living, "yuki"),
                .messageChanged(living, "写真、よかったらあとで見てね。"), .sendMessage(living)]
            case .dmList, .approvalDM: [.tabSelected(.dm)]
            case .dmRoom: [.conversationOpened(living), .conversationOpened(.dm("sora"))]
            case .dmLeave: [.conversationOpened(.dm("sora")), .residenceRequested("sora", .leave)]
            case .dmJoin: [.conversationOpened(.dm("mugi")), .residenceRequested("mugi", .join)]
            case .dmDetached, .dmStale: [.conversationOpened(.dm("mugi"))]
            case .dmStop, .dmStopping, .dmTimeout:
                [.conversationOpened(.dm("mugi")), .residenceRequested("mugi", .stop)]
                    + (scene == .dmStop ? [] : [.residenceConfirmed(1)])
            case .dmStopped: [.conversationOpened(.dm("rin"))]
            case .dmResume, .dmResuming:
                [.conversationOpened(.dm("rin")), .residenceRequested("rin", .resume)]
                    + (scene == .dmResume ? [] : [.residenceConfirmed(1)])
            case .direct, .sleepingDirect: [.conversationOpened(.dm("nagi"))]
            case .offline: [.conversationOpened(living)]
            case .locationOn, .locationOff, .locationMoved: [.settingsOpened]
            case .locationPermission: [.settingsOpened, .locationSharingChanged(true)]
            case .locationPlace, .locationMissing, .locationNoSender, .locationInRoom, .locationSimulator: [.tabSelected(.me)]
            case .personStatusProfile: [.tabSelected(.me), .personStatusSleepOpened, .personStatusWakePlanChanged(true)]
            case .personStatusAsleep: [.tabSelected(.me)]
            case .personStatusWakePlan: [.tabSelected(.me), .personStatusWakePlanOpened]
            case .personStatusNote: [.tabSelected(.me), .personStatusNoteOpened]
            case .outingChat, .outingClosed: [.conversationOpened(.outing)]
            case .outingDirect: [.conversationOpened(.dm("nagi"))]
            case .outingOffer, .outingOwnerInRoom:
                home.away.first(where: { $0.id == "nagi" }).map { [.profileOpened($0.ref)] } ?? []
            case .outingUnsupported:
                home.away.first(where: { $0.id == "nagi" }).map { [.profileOpened($0.ref), .companionChanged("nagi", together: true)] } ?? []
            case .outingAgentInRoom:
                home.rooms.flatMap(\.occupants).first(where: { $0.id == "sora" }).map { [.profileOpened($0.ref)] } ?? []
            case .outingReturn: [.enterRoom("den")]
            case .wakeAsleep, .wakeOrganizing: yuki.map { [.profileOpened($0.ref)] } ?? []
            case .wakeConfirmation, .wakeWaiting, .wakeTimeout:
                yuki.map {
                    [.profileOpened($0.ref), .wakeRequested($0.ref, wakeAt: $0.status?.sleep.wakeAt)]
                        + (scene == .wakeConfirmation ? [] : [.wakeConfirmed(1)])
                } ?? []
            default: []
            }
        }

        private var ownerScript: [AppEvent] {
            if scene == .ownerDetached, let agent = home.direct.first(where: { $0.agentId == "mugi" })?.agent {
                return [.conversationOpened(.dm(agent.id)), .profileOpened(agent.ref)]
            }
            let agent = home.rooms[0].occupants[1]
            let open: [AppEvent] = [.profileOpened(agent.ref)]
            let sleep = open + [.sleepRequested(agent.id)]
            switch scene {
            case .ownerRooms: return open + [.moveOpened(agent.id)]
            case .ownerMove: return open + [.moveOpened(agent.id), .moveSelected(1, room: "terrace")]
            case .ownerSleep: return sleep
            case .ownerRange: return sleep + [.sleepTimeChanged(1, Date.now.addingTimeInterval(13 * 3600))]
            case .ownerPending, .ownerFalling, .ownerTimeout: return sleep + [.sleepConfirmed(1)]
            default: return open
            }
        }

        private func cameraScript(_ room: ConversationRef) -> [AppEvent] {
            switch camera?.stage {
            case .profile:
                return home.rooms[0].occupants.first { $0.id == "sora" }.map { [.profileOpened($0.ref)] } ?? []
            case .entry, .outfit, nil:
                return [.conversationOpened(room)]
            default:
                return [.conversationOpened(room), .camera(.open(room, resident: nil))]
            }
        }

        private func setUpPersonStatusScene() {
            let now = Date.now
            let since = now.addingTimeInterval(-8 * 3600).ISO8601Format()
            let ownerAwake = scene == .personStatusProfile || scene == .personStatusNote
            let sleep = HousePersonStatus.Sleep(state: ownerAwake ? .awake : .asleep, since: since,
                wakeAt: ownerAwake ? nil : now.addingTimeInterval(7 * 3600).ISO8601Format())
            setOwnPersonStatus(.init(sleep: sleep, note: .init(text: "朝に戻ります", writtenAt: now.ISO8601Format())))
            if scene == .personStatusFloor {
                var guest = try! JSONDecoder().decode(HouseSnapshot.Resident.self,
                    from: Data(#"{"id":"hinata","name":"ひなた","kind":"person","connected":false}"#.utf8))
                guest.personStatus = .init(sleep: .init(state: .asleep, since: since,
                    wakeAt: now.addingTimeInterval(-3600).ISO8601Format()),
                    note: .init(text: "旅先から、おやすみなさい", writtenAt: since))
                home.away.insert(guest, at: 0)
            }
        }

        private func setUpCameraScene() {
            let decoder = JSONDecoder()
            decoder.keyDecodingStrategy = .convertFromSnakeCase
            if let index = home.rooms[0].occupants.firstIndex(where: { $0.id == "sora" }) {
                home.rooms[0].occupants[index].outfit = try? decoder.decode(HouseSnapshot.Outfit.self, from: Data(
                    #"{"id":"jacket","name":"青いジャケット","sample":"sora-sample","changed_at":"2030-01-01T08:44:00Z"}"#.utf8))
                home.rooms[0].occupants[index].status?.mood = "窓辺でひと休み。"
                home.rooms[0].occupants[index].status?.moodFace = "happy"
                home.rooms[0].occupants[index].status?.sleepiness = 24
                home.rooms[0].occupants[index].expression = "neutral"
            }
            if let index = home.rooms[0].occupants.firstIndex(where: { $0.id == "yuki" }) {
                home.rooms[0].occupants[index].status?.sleep.state = .awake
                home.rooms[0].occupants[index].status?.sleep.wakeAt = nil
                home.rooms[0].occupants[index].avatarUrl = "https://images.example.com/neutral.png"
            }
        }

        func events(after event: AppEvent) -> [AppEvent] {
            if roomWidgets.openOnLoad, case .requestFinished(_, .widgets, .widgets) = event {
                roomWidgets.openOnLoad = false
                return [.widgets(.open)]
            }
            return camera?.events(after: event) ?? approvals.events(after: event)
        }

        var cameraSession: AVCaptureSession? { nil }
        let cameraViewfinder = CameraViewfinder(queue: DispatchQueue(label: "app.penelope.demo-camera", qos: .userInitiated))
        func startCamera(facing: CameraFacing, depth: Bool) async -> (status: CameraHardwareStatus, depthSupport: CameraDepthSupport) {
            let lidar = camera?.stage.usesLiDAR == true
            demoUsesDepth = facing == .back && depth && cameraDepthScene != nil
            if let scene = cameraDepthScene {
                cameraViewfinder.setDemo(video: scene.video, orientation: .right,
                    depth: demoUsesDepth ? scene.depth : nil, gravity: scene.gravity)
            } else if let image = CIImage(data: Self.landscape) {
                cameraViewfinder.setDemo(video: image, orientation: .up, depth: nil, gravity: nil)
            }
            let status: CameraHardwareStatus = camera == nil ? .unavailable : .demo(cameraDepthScene?.photo ?? Self.landscape)
            return (status, .init(lidar: lidar, live: demoUsesDepth))
        }
        func stopCamera() {
            demoUsesDepth = false
            cameraViewfinder.stopDemo()
        }
        func measureCameraDepth(at point: CameraPoint) async -> CameraDepthReading { await cameraViewfinder.measure(at: point) }
        func restoreCameraShots() -> [CameraShotNotice] { [] }
        func storeCameraShots(_ notices: [CameraShotNotice]) {}
        func restoreCameraPreferences() -> CameraPreferences { CameraPreferences() }
        func storeCameraPreferences(_ preferences: CameraPreferences) {}

        func takePhoto(_ capture: CameraCapture) async -> (ComposerImageImport?, Bool) {
            let photo = cameraDepthScene?.photo ?? Self.landscape
            let depth = demoUsesDepth && capture.layers.contains { $0.distance != nil } ? cameraDepthScene?.depth : nil
            let gravity = cameraDepthScene?.gravity
            return await Task.detached(priority: .userInitiated) {
                guard let data = CameraPhotoRenderer.render(photo, capture: capture, depth: depth, gravity: gravity) else { return (nil, false) }
                return (CameraPhotoRenderer.attachment(data), true)
            }.value
        }

        func loadHouse() -> (origin: URL?, hasCredential: Bool) {
            switch scene {
            case .setup, .wrongAddress: (nil, false)
            case .login: (origin, false)
            default: (origin, true)
            }
        }

        func saveHouse(_ origin: URL?) {}
        func loadComposerImageSize() -> ComposerImageSize { .standard }
        func saveComposerImageSize(_ size: ComposerImageSize) {}
        func loadReactionUsage() -> [String] {
            scene == .reactions ? ["heart", "pray", "coffee", "+1", "joy"] : []
        }
        func saveReactionUsage(_ names: [String]) {}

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
                let rows = before == nil ? (history(ref) + (sent[ref] ?? [])).reversed().map(withReactions) : [
                    withReactions(row(ref, id: "older", seq: 1, actor: Self.selfActor, text: "また明日。", time: "2029-12-31T15:48:00Z"))
                ]
                let hasEarlier = ref == .room("living") || (ref == .outing && rows.count > 1)
                let cursor = hasEarlier && before == nil ? ",\"before\":\"earliest\"" : ""
                if scene == .offline { stream?.finish() }
                return .history(try! HouseHistory.decode(Data("{\"events\":[\(rows.joined(separator: ","))]\(cursor)}".utf8)))
            case .enter(let id, _):
                if let index = home.rooms.firstIndex(where: { $0.id == id }) {
                    let companions = (home.locationSharing?.outing?.companions ?? []).sorted()
                    let owner = home.you
                    removeSelf()
                    home.away.removeAll { $0.ref == owner.ref }
                    home.rooms[index].occupants.append(owner)
                    for companion in companions {
                        if let peer = home.direct.firstIndex(where: { $0.agentId == companion }) { home.direct[peer].outing = nil }
                        guard home.rooms[index].capacity.map({ home.rooms[index].occupants.count < $0 }) != false,
                            let agent = home.away.firstIndex(where: { $0.kind == .agent && $0.id == companion }) else { continue }
                        let resident = home.away.remove(at: agent)
                        home.rooms[index].occupants.append(resident)
                    }
                    if home.outingChat?.open == true { appendOutingMove("return", actor: Self.selfActor) }
                    home.outingChat?.open = false
                    home.locationSharing?.outing = nil
                    stream?.yield(.house(home))
                }
                return .entered(home)
            case .leave:
                removeSelf()
                if home.locationSharing != nil {
                    home.locationSharing?.outing = Self.emptyOuting()
                    if !home.away.contains(where: { $0.id == home.you.id && $0.kind == .person }) { home.away.insert(home.you, at: 0) }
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
                if home.you.personStatus?.sleep?.state == .asleep { _ = changePersonStatus(.awake) }
                let kind: String
                switch ref {
                case .room: kind = "room"
                case .dm: kind = "dm"
                case .outing: kind = "outing"
                }
                if let update = HouseStreamMessage.decode(.init(event: kind, data: withReactions(payload))) { stream?.yield(update) }
                let missed = to.contains("yuki") ? Self.yukiActor : ""
                return .sent(try! HouseSpeechResult.decode(Data("{\"id\":\"\(id)\",\"not_delivered\":[\(missed)]}".utf8)))
            case .reaction(let ref, let id, let emoji, let adding):
                guard scene == .reactions, let seq = (history(ref) + (sent[ref] ?? [])).lazy.compactMap({ payload -> Int? in
                    guard let row = try? JSONSerialization.jsonObject(with: Data(payload.utf8)) as? [String: Any],
                        row["id"] as? String == id, row["kind"] as? String == "speech" else { return nil }
                    return row["seq"] as? Int
                }).first else { return .failed(status: 404, reason: "speech-not-found") }
                var entry = reactions[id, default: DemoReactions()]
                var users = entry.actors[emoji] ?? []
                guard users.contains(Self.selfActor) != adding else { return .done }
                if adding {
                    guard entry.actors.values.filter({ $0.contains(Self.selfActor) }).count < 10 else {
                        return .failed(status: 409, reason: "reaction-limit")
                    }
                    users.append(Self.selfActor)
                } else {
                    users.removeAll { $0 == Self.selfActor }
                }
                entry.actors[emoji] = users
                entry.version += 1
                reactions[id] = entry
                let data = """
                    {"kind":"reaction","id":\(json(id)),"seq":\(seq),"conversation":\(json(ref)),\(entry.fields)}
                    """
                if let update = HouseStreamMessage.decode(.init(event: "reaction", data: data)) { stream?.yield(update) }
                return .done
            case .read(let ref, _):
                switch ref {
                case .room(let id): home.unread.rooms[id] = 0
                case .dm(let id): home.unread.dms[id] = 0
                case .outing:
                    home.unread.badge -= home.unread.outing ?? 0
                    home.unread.outing = 0
                }
                stream?.yield(.house(home))
                return .done
            case .companion(let id, let together):
                if scene == .outingUnsupported { return .failed(status: 409, reason: "deployment-unsupported") }
                guard let peer = home.direct.firstIndex(where: { $0.agentId == id }),
                    let agent = home.away.first(where: { $0.id == id && $0.kind == .agent }),
                    var outing = home.locationSharing?.outing else { return .failed(status: 409, reason: "not-away") }
                var companions = outing.companions ?? []
                if together == companions.contains(id) { return .done }
                if together { companions.append(id) } else { companions.removeAll { $0 == id } }
                outing.companions = companions
                home.locationSharing?.outing = outing
                home.direct[peer].outing = together ? true : nil
                setOutingChat(open: !companions.isEmpty)
                stream?.yield(.house(home))
                let actor = ["id": id, "kind": "agent", "name": agent.name]
                appendOutingMove(together ? "join" : "leave", actor: json(actor))
                return .done
            case .residence(let id, let action, _):
                return changeResidence(id, action)
            case .personStatus(let change, _): return changePersonStatus(change)
            case .move(let id, let room, _):
                return moveAgent(id, to: room)
            case .sleep(let id, let wakeAt, _):
                if scene != .ownerTimeout {
                    Task {
                        if scene != .ownerFalling { try? await Task.sleep(for: .seconds(8)) }
                        let actual = scene == .ownerFalling ? Date.now.addingTimeInterval(6 * 3600).ISO8601Format() : wakeAt
                        setSleep(id, .init(state: .fallingAsleep, wakeAt: actual))
                        try? await Task.sleep(for: .seconds(12))
                        setSleep(id, .init(state: .asleep, wakeAt: actual))
                    }
                }
                return .sleepAccepted(expiresAt: .now.addingTimeInterval(scene == .ownerTimeout ? 3 : 30))
            case .wake(let id, let wakeAt, _):
                guard home.direct.contains(where: { $0.agentId == id && $0.sleep?.wakeAt == wakeAt }) else {
                    return .failed(status: 409, reason: "wake-sleep-changed")
                }
                if scene != .wakeTimeout {
                    Task {
                        try? await Task.sleep(for: .seconds(8))
                        guard home.direct.contains(where: { $0.agentId == id && $0.sleep?.wakeAt == wakeAt }) else { return }
                        setSleep(id, .init(state: .awake))
                    }
                }
                return .wakeAccepted(expiresAt: .now.addingTimeInterval(scene == .wakeTimeout ? 3 : 30))
            case .cameraView(let request, _): return camera?.materials(request) ?? .failed(status: 404, reason: "not found")
            case .cameraShot(let shot): camera?.notice(shot); return .done
            case .cameraDiscard(let id, _): camera?.discard(id); return .done
            case .cameraRetry: return .done
            case .cameraImage(let id):
                return camera.map { .media($0.image(id)) } ?? .failed(status: 404, reason: nil)
            case .view: return .done
            case .locationPresence: return .locationPresence(home)
            case .locationSender(let enabled):
                home.locationSharing?.isSender = enabled
                home.locationSharing?.sender = enabled ? demoSender : nil
                if !enabled { home.locationSharing?.outing?.location = nil }
                stream?.yield(.house(home))
                return enabled ? .locationSender(demoSender) : .done
            case .locationUpload(let upload):
                if home.locationSharing?.outing == nil { return .locationUpload(.accepted(.inRoom)) }
                home.locationSharing?.outing?.location = .init(place: upload.place, measuredAt: upload.fix.measuredAt.ISO8601Format())
                stream?.yield(.house(home))
                return .locationUpload(.accepted(.stored))
            case .resetDescription:
                if scene == .roomWordsError { return .failed(status: 403, reason: nil) }
                home.rooms[0].description = Self.floor.rooms[0].description
                home.rooms[0].descriptionEdit = nil
                home.rooms[0].canResetDescription = nil
                stream?.yield(.house(home))
                return .done
            case .widgetAction:
                try? await Task.sleep(for: .seconds(2))
                return roomWidgets.request(operation)
            case .widgets, .widgetOrder, .widgetSeen, .removeWidget: return roomWidgets.request(operation)
            case .approvals, .approval, .answerApproval: return approvals.request(operation)
            case .registerPush, .removePush: return .done
            case .locationReads:
                let ages: [(String, TimeInterval)] = [(Self.soraActor, 1_680), (Self.yukiActor, 93_600),
                    (Self.nagiActor, 172_800), (Self.soraActor, 200_000), (Self.nagiActor, 250_000)]
                let rows = scene == .locationPlace || scene == .locationSimulator ? ages.map { agent, age in
                    #"{"agent":\#(agent),"requested_at":"\#(Date.now.addingTimeInterval(-age).ISO8601Format())"}"#
                } : []
                return .locationReads(try! HouseLocationReads.decode(Data("{\"reads\":[\(rows.joined(separator: ","))]}".utf8)))
            case .media(.widgetImage(let id)):
                switch id {
                case "landscape": return .media(Self.landscape)
                case "stamp": return .media(Self.landscapeDetail(width: 128, height: 88))
                case "portrait": return .media(Self.landscapeDetail(width: 330, height: 660))
                default: return .failed(status: 404, reason: nil)
                }
            case .media(.attachment(let id)):
                if id == "landscape" { return .media(Self.landscape) }
                if let data = sentImages[id] { return .media(data) }
                return .failed(status: 404, reason: nil)
            case .media(.sample(_, let id)):
                return camera.map { .media($0.image(id)) } ?? .failed(status: 404, reason: nil)
            case .media(.avatar(let url)):
                let name = url.lastPathComponent
                return .media(Self.face(smiling: name == "happy.png", sleeping: name == "sleepy.png"))
            }
        }

        private func moveAgent(_ id: String, to room: String) -> HouseRequestResult {
            let matches: (HouseSnapshot.Resident) -> Bool = { $0.kind == .agent && $0.id == id }
            guard let agent = (home.rooms.flatMap(\.occupants) + home.away).first(where: matches),
                let destination = home.rooms.firstIndex(where: { $0.id == room }) else { return .failed(status: 404, reason: nil) }
            if let limit = home.rooms[destination].capacity, home.rooms[destination].occupants.count >= limit {
                return .failed(status: 409, reason: HouseErrors.roomFull)
            }
            for index in home.rooms.indices { home.rooms[index].occupants.removeAll(where: matches) }
            home.away.removeAll(where: matches)
            home.rooms[destination].occupants.append(agent)
            if let peer = home.direct.firstIndex(where: { $0.agentId == id }) { home.direct[peer].outing = nil }
            home.locationSharing?.outing?.companions?.removeAll { $0 == id }
            if home.locationSharing?.outing?.companions?.isEmpty == true { home.outingChat?.open = false }
            stream?.yield(.house(home))
            return .done
        }

        private func setSleep(_ id: String, _ sleep: HouseSnapshot.Sleep) {
            guard let peer = home.direct.firstIndex(where: { $0.agentId == id }) else { return }
            home.direct[peer].sleep = sleep
            home.direct[peer].sleeping = sleep.state != .awake
            func update(_ residents: inout [HouseSnapshot.Resident]) {
                guard let index = residents.firstIndex(where: { $0.kind == .agent && $0.id == id }) else { return }
                residents[index].status?.sleep = sleep
                if sleep.state == .awake { residents[index].status?.sleepiness = 0 }
            }
            for index in home.rooms.indices { update(&home.rooms[index].occupants) }
            update(&home.away)
            stream?.yield(.house(home))
        }

        private func changeResidence(_ id: String, _ action: ResidenceAction) -> HouseRequestResult {
            guard let index = home.direct.firstIndex(where: { $0.agentId == id }) else { return .failed(status: 404, reason: nil) }
            switch action {
            case .leave:
                let matches: (HouseSnapshot.Resident) -> Bool = { $0.kind == .agent && $0.id == id }
                home.direct[index].agent = (home.rooms.flatMap(\.occupants) + home.away).first(where: matches)
                home.direct[index].resident = false
                home.direct[index].outing = nil
                home.locationSharing?.outing?.companions?.removeAll { $0 == id }
                if home.locationSharing?.outing?.companions?.isEmpty == true { home.outingChat?.open = false }
                home.away.removeAll(where: matches)
                for room in home.rooms.indices { home.rooms[room].occupants.removeAll(where: matches) }
            case .join:
                if let agent = home.direct[index].agent { home.away.append(agent) }
                home.direct[index].agent = nil
                home.direct[index].resident = true
            case .stop, .resume:
                if scene != .dmTimeout {
                    Task {
                        try? await Task.sleep(for: .seconds(6))
                        home.direct[index].paused = action == .stop
                        stream?.yield(.house(home))
                    }
                }
                return .pauseAccepted(expiresAt: .now.addingTimeInterval(scene == .dmTimeout ? 2 : 20))
            }
            stream?.yield(.house(home))
            return .done
        }

        private func changePersonStatus(_ change: HousePersonStatusChange) -> HouseRequestResult {
            guard var status = home.you.personStatus else { return .failed(status: 404, reason: nil) }
            let now = Date.now
            let stamp = now.ISO8601Format()
            switch change {
            case .awake:
                if status.sleep?.state != .awake { status.sleep = .init(state: .awake, since: stamp) }
            case .asleep(let wakeAt):
                if let wakeAt, wakeAt <= now { return .failed(status: 400, reason: nil) }
                let since = status.sleep.flatMap { $0.state == .asleep ? $0.since : nil } ?? stamp
                status.sleep = .init(state: .asleep, since: since, wakeAt: wakeAt?.ISO8601Format())
            case .note(let text):
                if text != status.note?.text { status.note = text.map { .init(text: $0, writtenAt: stamp) } }
            }
            setOwnPersonStatus(status)
            stream?.yield(.house(home))
            return .personStatus(status)
        }

        private func setOwnPersonStatus(_ status: HousePersonStatus) {
            home.you.personStatus = status
            for room in home.rooms.indices {
                if let index = home.rooms[room].occupants.firstIndex(where: { $0.ref == home.you.ref }) {
                    home.rooms[room].occupants[index].personStatus = status
                }
            }
            if let index = home.away.firstIndex(where: { $0.ref == home.you.ref }) {
                home.away[index].personStatus = status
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

        private func setUpLocationScene() {
            let inside = scene == .locationInRoom
            let selected = [.locationOn, .locationPlace, .locationMissing, .locationInRoom, .locationSimulator].contains(scene)
            home.locationSharing = Self.emptyLocationSharing()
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

        private func setUpOutingScene() {
            home = Self.profileFloor
            home.rooms[1].occupants = []
            home.locationSharing = Self.emptyLocationSharing()
            if scene == .outingOwnerInRoom { return }
            if scene == .outingPush {
                setOutingChat(open: false)
                home.unread.outing = 2
                home.unread.badge += 2
                return
            }

            removeSelf()
            home.away.insert(home.you, at: 0)
            home.locationSharing?.outing = Self.emptyOuting()
            home.locationSharing?.outing?.location = .init(place: "鎌倉・長谷のあたり",
                measuredAt: Date.now.addingTimeInterval(-780).ISO8601Format())
            if scene == .outingClosed { setOutingChat(open: false) }

            if [.outingFloor, .outingChat, .outingDirect, .outingReturn].contains(scene),
                let sora = home.rooms[0].occupants.firstIndex(where: { $0.id == "sora" }) {
                let resident = home.rooms[0].occupants.remove(at: sora)
                home.away.append(resident)
                for index in home.direct.indices where ["sora", "nagi"].contains(home.direct[index].agentId) {
                    home.direct[index].send = .ready
                    home.direct[index].outing = true
                }
                home.locationSharing?.outing?.companions = ["sora", "nagi"]
                setOutingChat(open: true)
                home.unread.outing = 2
                home.unread.badge += 2
            }
        }

        private func setOutingChat(open: Bool) {
            home.outingChat = .init(ownerId: home.you.id, open: open)
            if home.unread.outing == nil { home.unread.outing = 0 }
        }

        private func appendOutingMove(_ kind: String, actor: String) {
            nextSeq += 1
            let payload = outingMove(kind, id: "outing-\(nextSeq)", seq: nextSeq, actor: actor)
            sent[.outing, default: []].append(payload)
            if let event = HouseStreamMessage.decode(.init(event: "outing", data: payload)) { stream?.yield(event) }
        }

        private static func emptyLocationSharing() -> HouseLocationSharing {
            try! JSONDecoder().decode(HouseLocationSharing.self, from: Data("{}".utf8))
        }

        private static func emptyOuting() -> HouseLocationSharing.Outing {
            try! JSONDecoder().decode(HouseLocationSharing.Outing.self, from: Data("{}".utf8))
        }

        func checkPushScope(_ scope: HousePushScope) {
            #if targetEnvironment(simulator)
                guard scene.demoPush, let raw = UserDefaults.standard.string(forKey: "PenelopePushDemoKey"),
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
                if scene.demoPush {
                    return (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) == true
                }
            #endif
            return false
        }

        func requestPushDeviceToken() {}
        func uploadPush(_ scope: HousePushScope, token: Data) async -> HouseRequestResult { .done }

        func pushDestination(_ payload: HousePushPayload) -> HousePushDestination? {
            #if targetEnvironment(simulator)
                if scene.demoPush { return PushKeychain()?.preview(payload)?.destination }
            #endif
            return nil
        }

        func setPushBadge(_ count: Int) {
            if scene.demoPush { UNUserNotificationCenter.current().setBadgeCount(count, withCompletionHandler: nil) }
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

        private func withReactions(_ payload: String) -> String {
            guard scene == .reactions,
                let row = try? JSONSerialization.jsonObject(with: Data(payload.utf8)) as? [String: Any],
                row["kind"] as? String == "speech", let id = row["id"] as? String else { return payload }
            return "\(payload.dropLast()),\((reactions[id] ?? DemoReactions()).fields)}"
        }

        private func history(_ ref: ConversationRef) -> [String] {
            switch ref {
            case .room("living"):
                var rows = [
                    row(ref, id: "tea", seq: 8, actor: Self.soraActor,
                        text: scene == .reactions
                            ? "お茶、淹れました。 :coffee:<br><s>紅茶</s>じゃなくて、<b>ほうじ茶</b>。<br/><u>窓辺</u>で <i>Tea time</i> にしよう。"
                            : "お茶、淹れました。**ほうじ茶**にしたよ。"),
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
                if scene == .camera {
                    rows.append(#"{"room":{"id":"living"},"kind":"outfit","id":"jacket","seq":11,"actor":\#(Self.soraActor),"outfit":{"id":"jacket","name":"青いジャケット"},"occurred_at":"2030-01-01T08:44:00Z"}"#)
                }
                if scene == .media {
                    rows.append(row(ref, id: "picture", seq: 11, actor: Self.soraActor, text: "窓の外、きれいだったよ。",
                        expression: "happy", attachments: [["id": "landscape", "name": "窓の外.png"]], time: "2030-01-01T08:44:00Z"))
                }
                return rows
            case .room("den"):
                return [row(ref, id: "book", seq: 7, actor: Self.yukiActor, text: "読み終えた本、棚に戻したよ。")]
            case .outing:
                let original = [Scene.outingFloor, .outingChat, .outingDirect, .outingReturn, .outingClosed, .outingPush].contains(scene)
                guard original else { return [] }
                let rows = [
                    outingMove("join", id: "join-sora", seq: 30, actor: Self.soraActor),
                    outingMove("join", id: "join-nagi", seq: 31, actor: Self.nagiActor),
                    row(ref, id: "shore", seq: 32, actor: Self.soraActor, text: "海まで歩いてみようか。夕方なら、きっと空がきれいだよ。"),
                    row(ref, id: "lights", seq: 33, actor: Self.selfActor, text: "海の向こうの灯り、何だろう？", to: ["nagi"], time: "2030-01-01T08:42:00Z"),
                    row(ref, id: "lighthouse", seq: 34, actor: Self.nagiActor, text: "あれは灯台だと思う。光がゆっくり回ってるね。",
                        to: ["you"], expression: "happy", time: "2030-01-01T08:43:00Z")
                ]
                if scene == .outingClosed || scene == .outingPush {
                    return rows + [outingMove("return", id: "returned", seq: 35, actor: Self.selfActor)]
                }
                return rows
            case .dm("nagi"):
                return [
                    row(ref, id: "walk", seq: 5, actor: Self.nagiActor, text: "川沿いを散歩してきます。"),
                    row(ref, id: "wait", seq: 6, actor: Self.selfActor, text: "帰ったら、散歩のお話を聞かせて。", delivery: "expired",
                        time: "2030-01-01T08:43:00Z")
                ]
            case .dm(let id):
                guard let agent = (home.rooms.flatMap(\.occupants) + home.away + home.direct.compactMap(\.agent))
                    .first(where: { $0.kind == .agent && $0.id == id }) else { return [] }
                let actor = json(["kind": "agent", "id": id, "name": agent.name])
                return [
                    row(ref, id: "picnic", seq: 7, actor: Self.selfActor, text: "明日のおやつ、何にしようか。", delivery: "delivered"),
                    row(ref, id: "cookies", seq: 8, actor: actor, text: "くるみのクッキーはどう？　みんなにはまだ内緒ね。")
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
            case .outing: destination = "\"outing\":{\"owner_id\":\"you\"},\"to\":\(json(to))"
            }
            let status = delivery.map { ",\"delivery_status\":\(json($0))" } ?? ""
            let face = expression.map { ",\"expression\":\(json($0))" } ?? ""
            let images = attachments.isEmpty ? "" : ",\"images\":\(json(attachments))"
            return "{\(destination),\"kind\":\"speech\",\"id\":\"\(id)\",\"seq\":\(seq),\"actor\":\(actor),\"text\":\(json(text)),\"occurred_at\":\"\(time)\"\(status)\(face)\(images)}"
        }

        private func outingMove(_ kind: String, id: String, seq: Int, actor: String) -> String {
            let time = kind == "join" ? "08:40" : "08:50"
            return "{\"outing\":{\"owner_id\":\"you\"},\"kind\":\"\(kind)\",\"id\":\"\(id)\",\"seq\":\(seq),\"actor\":\(actor),\"occurred_at\":\"2030-01-01T\(time):00Z\"}"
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

        private static func landscapeDetail(width: CGFloat, height: CGFloat) -> Data {
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            return UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format).pngData { _ in
                let fullWidth = height * 320 / 220
                UIImage(data: landscape)?.draw(in: CGRect(x: (width - fullWidth) * 0.85, y: 0, width: fullWidth, height: height))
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

        private static let detached = try! JSONDecoder().decode([HouseSnapshot.Direct].self, from: Data("""
            [{"agentId":"mugi","send":"ready","connected":true,"sleeping":false,"resident":false,"paused":false,
              "agent":{"id":"mugi","name":"むぎ","kind":"agent","personalUrl":"https://mugi.example.com/"}},
             {"agentId":"rin","send":"ready","connected":true,"sleeping":true,"resident":false,"paused":true,
              "agent":{"id":"rin","name":"りん","kind":"agent"}}]
            """.utf8))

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
                {"agent_id":"sora","resident":true,"paused":false,"send":"ready","connected":true,"sleeping":false},
                {"agent_id":"yuki","resident":true,"paused":false,"send":"ready","connected":true,"sleeping":true},
                {"agent_id":"nagi","resident":true,"paused":false,"send":"ready","connected":true,"sleeping":false,"activity":"thinking"}
              ],
              "unread":{"rooms":{"living":3,"den":0},"dms":{"sora":0,"yuki":0,"nagi":2},"badge":2}
            }
            """.utf8))
    }
#endif
