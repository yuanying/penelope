#if DEBUG
    import Foundation
    import PenelopeCore
    import UIKit

    @MainActor
    final class DemoCamera {
        enum Stage: String {
            case entry, open, one, group, knee, bust, poses, waiting, unavailable, review, profile, outfit
            case depth
            case depthGroup = "depth-group"
            case depthKnee = "depth-knee"
            case depthProbe = "depth-probe"
            case depthBeyond = "depth-beyond"
            case depthFront = "depth-front"
            case depthOff = "depth-off"
            case depthReview = "depth-review"
            case depthLight = "depth-light"
            case depthLightReview = "depth-light-review"

            var usesLiDAR: Bool { rawValue.hasPrefix("depth") }
            var reviewsPhoto: Bool { self == .review || self == .depthReview || self == .depthLightReview }
            var lightScene: Bool { self == .depthLight || self == .depthLightReview }
        }

        let stage = Stage(rawValue: UserDefaults.standard.string(forKey: "PenelopeCameraStage") ?? "") ?? .entry
        private var generation = 0
        private var materialsReady = false
        private var hardwareReady = false
        private var arranged = false
        private var probed = false
        private var used: Set<String> = []
        private var discarded: Set<String> = []

        func events(after event: AppEvent) -> [AppEvent] {
            switch event {
            case .camera(.viewReply(_, _, _, _, .materials)): materialsReady = true
            case .camera(.hardware(_, .demo, _)): hardwareReady = true
            case .camera(.image(_, _, "sora-1-full", .some)):
                if stage.reviewsPhoto && used.isEmpty { return [.camera(.shutter)] }
                guard !probed else { return [] }
                let point: CameraPoint? = switch stage {
                case .depthProbe: .init(x: 0.74, y: 0.785)
                case .depthBeyond: .init(x: 0.68, y: 0.24)
                default: nil
                }
                guard let point else { return [] }
                probed = true
                return [.camera(.measure(point))]
            case .camera(.saved) where stage.reviewsPhoto:
                return [.camera(.review(true))]
            default: return []
            }
            guard materialsReady, hardwareReady, !arranged else { return [] }
            arranged = true
            return arrangement.map(AppEvent.camera)
        }

        private var arrangement: [CameraEvent] {
            let sora = CameraEvent.select("sora")
            let yuki = CameraEvent.select("yuki")
            let full = CameraEvent.place("sora", .init(x: 0.45, bottom: 0.82, height: 0.62))
            let depths: [CameraEvent] = [sora, full, yuki, .place("yuki", .init(x: 0.56, bottom: 0.79, height: 0.57)),
                .distance("sora", .init(meters: 1.1)), .distance("yuki", .init(meters: 2.4))]
            return switch stage {
            case .group: [sora, yuki]
            case .knee: [sora, .frame(.knee)]
            case .bust: [sora, .frame(.bust)]
            case .poses: [sora, .showPoses(true)]
            case .one, .waiting, .unavailable, .review: [sora]
            case .depth, .depthProbe, .depthBeyond, .depthReview: [sora, full]
            case .depthLight, .depthLightReview: [sora, .place("sora", .init(x: 0.36, bottom: 0.82, height: 0.62))]
            case .depthGroup: depths
            case .depthOff: depths + [.depth(false)]
            case .depthKnee: [sora, .frame(.knee), .place("sora", .init(x: 0.39, bottom: 0.76, height: 0.55))]
            case .depthFront: [sora, full, .flip]
            default: []
            }
        }

        func notice(_ shot: CameraShotNotice) { used.formUnion(shot.pictures.map(\.pictureId)) }
        func discard(_ id: String) { discarded.insert(id) }

        func materials(_ request: CameraViewRequest) -> HouseRequestResult {
            guard let conversation = request.conversation else { return .done }
            generation += 1
            let now = Date.now
            func resident(_ id: String, _ name: String, _ outfit: String) -> [String: Any] {
                let pose: [String: Any] = ["id": "wave", "name": "手を振る"]
                let pictures = ["1", "2"].compactMap { picture(id, slot: $0, pose: pose, fullOnly: false) }
                let drawing: [String: Any] = switch stage {
                case .waiting: ["state": "drawing", "eta_seconds": 18]
                case .unavailable: ["state": "unavailable"]
                default: ["state": "idle"]
                }
                let ready: [String: Any] = ["id": "peace", "name": "ピースサイン"]
                let rows: [[String: Any]] = [
                    ["pose": ready, "full_only": false, "sample": "\(id)-sample", "drawing": ["state": "idle"],
                        "picture": picture(id, slot: "3", pose: ready, fullOnly: false) as Any? ?? NSNull()],
                    ["pose": ["id": "wave-wide", "name": "大きく手を振る"], "full_only": true,
                        "sample": "\(id)-sample", "picture": NSNull(), "drawing": ["state": "drawing", "eta_seconds": 24]],
                    ["pose": ["id": "cheek", "name": "頬に手を添える"], "full_only": false,
                        "picture": NSNull(), "drawing": ["state": "queued"]],
                    ["pose": ["id": "bow", "name": "おじぎ"], "full_only": true,
                        "picture": NSNull(), "drawing": ["state": "failed"]]
                ]
                return ["id": id, "name": name, "kind": "agent", "status_valid_until": now.addingTimeInterval(15).ISO8601Format(),
                    "stand": ["outfit": ["id": id, "name": outfit, "changed_at": now.ISO8601Format(), "sample": "\(id)-sample"],
                        "face": "happy", "pictures": stage == .waiting ? [] : pictures, "named_poses": rows, "drawing": drawing]]
            }
            guard let ref = try? JSONSerialization.jsonObject(with: JSONEncoder().encode(conversation)) else { return .failed(status: 400, reason: nil) }
            let json: [String: Any] = ["conversation": ref, "view_id": request.viewID.uuidString.lowercased(),
                "generation": generation, "checked_at": now.ISO8601Format(), "valid_until": now.addingTimeInterval(30).ISO8601Format(),
                "residents": [resident("sora", "そら", "青いジャケット"), resident("yuki", "ゆき", "赤いカーディガン")]]
            guard let data = try? JSONSerialization.data(withJSONObject: json), let camera = try? HouseCamera.decode(data) else {
                return .failed(status: 500, reason: nil)
            }
            return .materials(camera)
        }

        private func picture(_ agent: String, slot: String, pose: [String: Any], fullOnly: Bool) -> [String: Any]? {
            let id = "\(agent)-\(slot)"
            guard !discarded.contains(id) else { return nil }
            let frames: [CameraFraming] = fullOnly ? [.full] : CameraFraming.allCases
            let images = Dictionary(uniqueKeysWithValues: frames.map { framing in
                (framing.rawValue, ["id": "\(id)-\(framing.rawValue)", "width": 256, "height": Self.height(framing)] as [String: Any])
            })
            return ["id": id, "pose": pose, "face": "happy", "full_only": fullOnly, "used": used.contains(id), "images": images]
        }

        func image(_ id: String) -> Data {
            let framing = id.split(separator: "-").last.map(String.init).flatMap(CameraFraming.init(rawValue:)) ?? .full
            let height = Self.height(framing)
            let yuki = id.hasPrefix("yuki")
            let alternate = id.contains("-2-")
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            return UIGraphicsImageRenderer(size: CGSize(width: 256, height: height), format: format).pngData { _ in
                let hair = UIColor(red: 0.16, green: 0.12, blue: 0.17, alpha: 1)
                let skin = UIColor(red: 0.96, green: 0.78, blue: 0.62, alpha: 1)
                let cloth: UIColor = yuki ? .systemPink : alternate ? .systemTeal : .systemBlue
                func oval(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ color: UIColor) {
                    color.setFill()
                    UIBezierPath(ovalIn: CGRect(x: x, y: y, width: w, height: h)).fill()
                }
                func round(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ radius: CGFloat, _ color: UIColor) {
                    color.setFill()
                    UIBezierPath(roundedRect: CGRect(x: x, y: y, width: w, height: h), cornerRadius: radius).fill()
                }
                round(93, 231, 32, 161, 15, .darkGray)
                round(133, 231, 32, 161, 15, .darkGray)
                round(83, 375, 43, 20, 8, hair)
                round(132, 375, 44, 20, 8, hair)
                round(86, 105, 86, 156, 27, cloth)
                round(63, 116, 29, 108, 14, cloth)
                round(166, 113, 32, 72, 15, cloth)
                round(184, 96, 43, 29, 14, cloth)
                oval(206, 84, 27, 28, skin)
                oval(64, 212, 24, 30, skin)
                round(115, 82, 24, 40, 9, skin)
                oval(80, 16, 96, 103, hair)
                oval(89, 35, 78, 71, skin)
                oval(86, 25, 72, 32, hair)
                oval(105, 64, 7, 9, hair)
                oval(143, 64, 7, 9, hair)
                oval(116, 82, 24, 8, UIColor(red: 0.65, green: 0.28, blue: 0.32, alpha: 1))
                round(126, 122, 4, 134, 2, .white.withAlphaComponent(0.63))
            }
        }

        private static func height(_ framing: CameraFraming) -> Int {
            switch framing { case .full: 410; case .knee: 294; case .bust: 171 }
        }
    }
#endif
