import Foundation

public enum CameraEvent: Equatable, Sendable {
    case open(ConversationRef, resident: String?)
    case close, clear, shutter, tick, discardAgain, flip
    case select(String), focus(String), place(String, CameraPlacement), frame(CameraFraming)
    case moveForward, moveBackward, nextPicture, showPoses(Bool), pose(String?), waitForPose(String), discard, retryDrawing(String)
    case review(Bool)
    case hardware(UUID, CameraHardwareStatus, CameraDepthSupport)
    case restorePreferences(CameraPreferences), depth(Bool), groundShadow(Bool), matchLight(Bool)
    case beginLight, adjustLight(azimuth: Double, elevation: Double), endLight
    case distance(String, CameraDistance), measure(CameraPoint), measured(UUID, Int, CameraDepthReading)
    case viewReply(Int, String, UUID, sentAt: TimeInterval, HouseRequestResult)
    case image(UUID, Int, String, Data?)
    case saved(String, image: ComposerImageImport?, photos: Bool)
    case restore([CameraShotNotice])
    case shotReply(Int, String, HouseRequestResult)
}

public enum CameraFacing: Equatable, Sendable { case back, front }

public enum CameraHardwareStatus: Equatable, Sendable {
    case starting, ready, denied, unavailable
    case demo(Data)

    var canShoot: Bool {
        switch self {
        case .ready, .demo: true
        default: false
        }
    }
}

public struct CameraPlacement: Equatable, Sendable {
    public static let filmAspect = 0.75
    public let x: Double
    public let bottom: Double
    public let height: Double

    public init(x: Double, bottom: Double, height: Double) {
        let minimumVisibleHeight = 0.16
        self.x = min(0.95, max(0.05, x))
        self.height = min(1.4, max(minimumVisibleHeight, height))
        self.bottom = min(1 - minimumVisibleHeight + self.height, max(minimumVisibleHeight, bottom))
    }

    func rect(aspect: Double) -> CameraRect {
        let width = height * aspect / Self.filmAspect
        return CameraRect(x: x - width / 2, y: bottom - height, width: width, height: height)
    }
}

public struct CameraRect: Equatable, Sendable {
    public let x: Double
    public let y: Double
    public let width: Double
    public let height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    var isInFrame: Bool { x < 1 && x + width > 0 && y < 1 && y + height > 0 }
}

public struct CameraCaptureLayer: Equatable, Sendable {
    let picture: CameraPictureRef
    let used: Bool
    public let bytes: Data
    public let rect: CameraRect
    public let distance: CameraDistance?
    public let shadow: CameraShadow?
}

public struct CameraLight: Equatable, Sendable {
    public let a: Double
    public let h: Double

    public init(a: Double = -35, h: Double = 45) {
        self.a = min(75, max(-75, a))
        self.h = min(75, max(15, h))
    }
}

public struct CameraCapture: Equatable, Sendable {
    public let id: String
    public let layers: [CameraCaptureLayer]
    public let matchLight: Bool
    public let light: CameraLight
}

struct CameraState: Equatable, Sendable {
    struct Shutter: Equatable, Sendable {
        let view: UUID
        let conversation: ConversationRef
        let owner: HousePushScope
        let capture: CameraCapture
    }

    var preferences = CameraPreferences()
    var session: CameraSession?
    var shutter: Shutter?
    var notices: [CameraShotNotice] = []
    var sending: CameraShotNotice?
    var nextShotAt: TimeInterval = 0
    var localScope: HousePushScope?
    var used: Set<CameraPictureRef> = []
    var discarded: Set<String> = []
}

enum CameraNote: Equatable, Sendable {
    case residentsGone([String]), residentsChanged([String])
    case waitingForPose(String), poseReady(resident: String, pose: String)
    case redrawRequested, redrawFailed, depthUnavailable
    case discarded, resendingDiscard, discardFailed
    case photoSaved(photos: Bool, draft: Bool, draftFull: Bool)
}

struct CameraSession: Equatable, Sendable {
    struct Clock: Equatable, Sendable {
        let checkedAt: Date
        let sentAt: TimeInterval

        func upperBound(at now: TimeInterval) -> Date { checkedAt.addingTimeInterval(max(0, now - sentAt)) }
    }

    struct Figure: Equatable, Sendable {
        let id: String
        var placement: CameraPlacement
        var framing: CameraFraming = .full
        var distance = CameraDistance(meters: CameraDistance.standard)
        var pose: String?
        var waiting: String?
        var preferredPicture: String?
    }

    struct Layer: Equatable, Sendable {
        let figure: Figure
        let resident: HouseCamera.Resident
        let picture: HouseCamera.Picture?
        let framing: CameraFraming
        let asset: HouseCamera.Image?
        let bytes: Data?
        let rect: CameraRect
        let distance: CameraDistance?
        let shadow: CameraShadow?

        var placement: CameraPlacement { figure.placement }
    }

    struct Probe: Equatable, Sendable {
        let number: Int
        let point: CameraPoint
        let figureID: String
        var reading: CameraDepthReading?
        var expiresAt: TimeInterval
    }

    enum Asset: Equatable, Sendable { case loading, ready(Data), failed }
    enum Mode: Equatable, Sendable { case normal, light }

    let id: UUID
    let conversation: ConversationRef
    let profileResident: String?
    var seedResident: String?
    var hardware: CameraHardwareStatus = .starting
    var facing: CameraFacing = .back
    var light = CameraLight()
    var mode: Mode = .normal
    var depthSupport = CameraDepthSupport(lidar: false, live: false)
    var materials: HouseCamera?
    var clock: Clock?
    var lastAdvertisement: CameraViewRequest?
    var advertising = false
    var nextViewAt: TimeInterval = 0
    var images: [String: Asset] = [:]
    var figures: [Figure] = []
    var focus: String?
    var poses = false
    var lastPhoto: Data?
    var reviewing = false
    var shotNumber = 0
    var probeNumber = 0
    var probe: Probe?
    var note: CameraNote?
    var retryDiscard: Discard?
    struct Discard: Equatable, Sendable { let id: String; let framing: CameraFraming }
    var used: Set<CameraPictureRef> = []
    var discarded: Set<String> = []

    init(id: UUID, conversation: ConversationRef, profileResident: String?) {
        self.id = id
        self.conversation = conversation
        self.profileResident = profileResident
        seedResident = profileResident
    }

    func fresh(at now: TimeInterval) -> Bool {
        guard let clock, let materials else { return false }
        return clock.upperBound(at: now) < materials.validUntil
    }

    func residents(at now: TimeInterval) -> [HouseCamera.Resident] {
        guard fresh(at: now), let clock, let materials else { return [] }
        let upperBound = clock.upperBound(at: now)
        return materials.residents.filter { upperBound < $0.statusValidUntil }
    }

    func wasUsed(_ picture: HouseCamera.Picture, by agent: String) -> Bool {
        picture.used || used.contains(.init(agentId: agent, pictureId: picture.id))
    }

    func candidates(_ resident: HouseCamera.Resident, pose: String?) -> [HouseCamera.Picture] {
        let pictures: [HouseCamera.Picture]
        if let pose {
            pictures = resident.stand?.namedPoses.first { $0.pose.id == pose }?.picture.map { [$0] } ?? []
        } else {
            pictures = resident.stand?.pictures ?? []
        }
        let available = pictures.filter { !discarded.contains($0.id) }
        return available.filter { !wasUsed($0, by: resident.id) } + available.filter { wasUsed($0, by: resident.id) }
    }

    func usesDepth(_ preferences: CameraPreferences) -> Bool {
        facing == .back && preferences.depth && depthSupport.live && hardware.canShoot
    }

    var canToggleDepth: Bool { depthSupport.lidar && facing == .back && hardware.canShoot }

    func canAdjustLight(in layers: [Layer], takingPhoto: Bool) -> Bool {
        !takingPhoto && !reviewing && !poses && layers.contains { $0.shadow != nil && $0.rect.isInFrame }
    }

    func layers(at now: TimeInterval, preferences: CameraPreferences) -> [Layer] {
        let residents = residents(at: now)
        let depth = usesDepth(preferences)
        let drawOrder = depth ? figures.sorted { $0.distance > $1.distance } : figures
        return drawOrder.compactMap { figure in
            guard let resident = residents.first(where: { $0.id == figure.id }) else { return nil }
            let pictures = candidates(resident, pose: figure.pose)
            let preferred = pictures.first { picture in
                picture.id == figure.preferredPicture && (!wasUsed(picture, by: resident.id)
                    || pictures.first.map { wasUsed($0, by: resident.id) } == true)
            }
            let picture = preferred ?? pictures.first
            let poseFullOnly = resident.stand?.namedPoses.first { $0.pose.id == figure.pose }?.fullOnly == true
            let framing = picture?.fullOnly == true || poseFullOnly ? .full : figure.framing
            let asset = picture?.image(framing)
            let bytes: Data?
            if let asset, case .ready(let data) = images[asset.id] { bytes = data } else { bytes = nil }
            let rect = figure.placement.rect(aspect: asset?.aspect ?? 0.55)
            let distance = depth && bytes != nil ? figure.distance : nil
            let shadow = preferences.groundShadow && framing == .full
                ? distance.map { CameraShadow(figureRect: rect, distance: $0) } : nil
            return Layer(figure: figure, resident: resident, picture: picture, framing: framing, asset: asset, bytes: bytes,
                rect: rect, distance: distance, shadow: shadow)
        }
    }

    var advertisement: CameraViewRequest {
        .init(conversation: conversation, viewID: id, waiting: figures.compactMap { figure in
            figure.waiting.map { CameraPoseRef(agentId: figure.id, poseId: $0) }
        })
    }

    mutating func resetConnection() {
        materials = nil
        clock = nil
        lastAdvertisement = nil
        advertising = false
        nextViewAt = 0
        images = [:]
    }

    mutating func add(_ id: String) {
        guard !figures.contains(where: { $0.id == id }), figures.count < ContractLimits.houseCameraShotMax else { return }
        let x = [0.5, 0.25, 0.75, 0.38, 0.62, 0.12, 0.88][figures.count % 7]
        figures.append(Figure(id: id, placement: CameraPlacement(x: x, bottom: 0.96, height: 0.68)))
        focus = id
    }

    mutating func reconcile(at now: TimeInterval) {
        guard fresh(at: now) else { return }
        let residents = residents(at: now)
        let current = Set(residents.map(\.id))
        let removed = figures.filter { !current.contains($0.id) }
        if !removed.isEmpty {
            let names = removed.map { figure in
                materials?.residents.first { $0.id == figure.id }?.name ?? figure.id
            }
            note = .residentsGone(names)
        }
        figures.removeAll { !current.contains($0.id) }
        if !figures.contains(where: { $0.id == focus }) { focus = figures.last?.id }
        if focus == nil { poses = false }
        if let seedResident {
            if current.contains(seedResident) { add(seedResident) }
            self.seedResident = nil
        }
        for index in figures.indices {
            guard let resident = residents.first(where: { $0.id == figures[index].id }) else { continue }
            let named = resident.stand?.namedPoses ?? []
            if let pose = figures[index].pose, !named.contains(where: { $0.pose.id == pose }) {
                figures[index].pose = nil
                figures[index].preferredPicture = nil
            }
            if let wait = figures[index].waiting {
                if let pose = named.first(where: { $0.pose.id == wait }) {
                    if let picture = pose.picture, !wasUsed(picture, by: resident.id), !discarded.contains(picture.id) {
                        figures[index].pose = wait
                        figures[index].waiting = nil
                        figures[index].preferredPicture = nil
                        note = .poseReady(resident: resident.name, pose: pose.pose.name)
                    }
                } else { figures[index].waiting = nil }
            }
        }
    }
}

extension AppState {
    public func permitsCameraShot(_ shot: CameraShotNotice, generation: Int) -> Bool {
        self.generation == generation && !inBackground && connection != nil
            && pushScope?.origin == shot.origin && pushScope?.recipientID == shot.owner && camera.sending?.id == shot.id
    }
}

extension HouseSnapshot {
    func cameraConversation(for resident: ResidentRef) -> ConversationRef? {
        guard resident.kind == .agent, direct.contains(where: { $0.agentId == resident.id }),
            let (person, room) = profileResident(resident), person.status?.sleep.state == .awake,
            person.connected != false else { return nil }
        if let room { return .room(room.id) }
        if companions.contains(where: { $0.ref == resident }), outingOpen { return .outing }
        return .dm(resident.id)
    }
}
