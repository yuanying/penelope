import Foundation

public struct CameraProps: Equatable, Sendable, Identifiable {
    public struct Face: Equatable, Sendable, Identifiable {
        public let id: String
        public let initial: String
        public let avatar: MediaProps?
        public let selected: Bool
        public let focused: Bool
        public let action: ActionProps
        public let detail: String?
    }

    public struct Layer: Equatable, Sendable, Identifiable {
        public let id: String
        public let name: String
        public let image: Data?
        public let rect: CameraRect
        public let distance: CameraDistance?
        public let shadow: CameraShadow?
        public let focused: Bool
        public let placeholder: String?
        public let used: Bool
        public let focus: AppEvent
        let placement: CameraPlacement

        public func placed(dragX: Double = 0, dragY: Double = 0, scale: Double = 1) -> AppEvent {
            .camera(.place(id, .init(x: placement.x + dragX, bottom: placement.bottom + dragY, height: placement.height * scale)))
        }
    }

    public struct Choice: Equatable, Sendable, Identifiable {
        public var id: String { action.label }
        public let action: ActionProps
        public let selected: Bool
    }

    public struct LightEditor: Equatable, Sendable {
        public let markerX: Double
        public let markerY: Double
        public let display: String
        public let azimuthValue: String
        public let elevationValue: String
        public let guidance: String
        public let done: ActionProps

        public func drag(dx: Double, dy: Double, width: Double) -> AppEvent? {
            guard width.isFinite, width > 0, dx.isFinite, dy.isFinite else { return nil }
            return .camera(.adjustLight(azimuth: 180 * dx / width, elevation: -120 * dy / width))
        }

        public func adjustAzimuth(increase: Bool) -> AppEvent {
            .camera(.adjustLight(azimuth: increase ? 5 : -5, elevation: 0))
        }

        public func adjustElevation(increase: Bool) -> AppEvent {
            .camera(.adjustLight(azimuth: 0, elevation: increase ? 5 : -5))
        }
    }

    public struct Depth: Equatable, Sendable {
        public let action: ActionProps
        public let on: Bool
        public let hint: String?
        public var accessibilityValue: String { on ? "オン" : "オフ" }
    }

    public struct Distance: Equatable, Sendable {
        let figureID: String
        public let name: String
        public let value: CameraDistance
        public let display: String
        public let accessibilityValue: String
        public var accessibilityLabel: String { "\(name)の距離" }

        public func changed(position: Double) -> AppEvent {
            .camera(.distance(figureID, CameraDistance(position: position)))
        }
    }

    public struct Probe: Equatable, Sendable {
        public let number: Int
        public let point: CameraPoint
        public let display: String?
    }

    public struct PoseRow: Equatable, Sendable, Identifiable {
        public let id: String
        public let name: String
        public let sample: MediaProps?
        public let detail: String?
        public let fullOnly: Bool
        public let action: ActionProps?
    }

    public struct Poses: Equatable, Sendable {
        public let name: String
        public let rows: [PoseRow]
        public let close: ActionProps
    }

    public let id: UUID
    public let title: String
    public let inProfile: Bool
    public let background: Data?
    public let showsLivePreview: Bool
    public let mirrorsPreview: Bool
    public let layers: [Layer]
    public let faces: [Face]
    public let noneSelected: Bool
    public let clear: ActionProps
    public let status: String
    public let statusAction: ActionProps?
    public let framing: [Choice]
    public let close: ActionProps
    public let shutter: ActionProps
    public let takingPhoto: Bool
    public let next: ActionProps
    public let poses: ActionProps
    public let poseList: Poses?
    public let depth: Depth?
    public let distance: Distance?
    public let measuresTaps: Bool
    public let probe: Probe?
    public let matchLight: Choice
    public let groundShadow: Choice?
    public let light: CameraLight
    public let beginLight: ActionProps?
    public let lightEditor: LightEditor?
    public let arrangement: [ActionProps]
    public let discard: ActionProps?
    public let flip: ActionProps?
    public let lastPhoto: Data?
    public let review: ActionProps?
    public let doneReviewing: ActionProps?

    public func measure(_ point: CameraPoint) -> AppEvent { .camera(.measure(point)) }
}

extension AppProps {
    private static func cameraNotice(_ note: CameraNote) -> String {
        switch note {
        case .residentsGone(let names): "\(names.joined(separator: "、"))は写らなくなりました。"
        case .residentsChanged(let names): "\(names.joined(separator: "、"))の服や気分が変わりました。"
        case .waitingForPose(let name): "「\(name)」が描けたら呼びます。"
        case .poseReady(let resident, let pose): "\(resident)の「\(pose)」を呼びました。"
        case .redrawRequested: "描き直しを頼みました。"
        case .redrawFailed: "描き直しを頼めませんでした。"
        case .depthUnavailable: "奥行きを使えませんでした。平面で合成します。"
        case .discarded: "立ち絵を捨てました。"
        case .resendingDiscard: "家に破棄を知らせています。"
        case .discardFailed: "家に破棄を知らせられませんでした。"
        case .photoSaved(true, true, _): "写真アプリに保存し、下書きに入れました。"
        case .photoSaved(true, false, true): "写真アプリに保存しました。下書きはいっぱいです。"
        case .photoSaved(true, false, false): "写真アプリにだけ保存しました。"
        case .photoSaved(false, true, _): "写真アプリに保存できず、下書きにだけ入れました。"
        case .photoSaved(false, false, _): "写真を残せませんでした。"
        }
    }

    static func camera(_ state: AppState, at now: TimeInterval) -> CameraProps? {
        guard let session = state.camera.session else { return nil }
        let preferences = state.camera.preferences
        let usesDepth = session.usesDepth(preferences)
        let layers = session.layers(at: now, preferences: preferences)
        let focused = layers.first { $0.figure.id == session.focus }
        let editing = session.mode == .light
        let faces: [CameraProps.Face] = editing ? [] : session.residents(at: now).map { resident in
            let profile = state.snapshot?.residents.first { $0.kind == .agent && $0.id == resident.id }
            let selected = session.figures.contains { $0.id == resident.id }
            let active = session.focus == resident.id
            let detail = session.candidates(resident, pose: nil).isEmpty ? drawing(resident.stand?.drawing) : nil
            return CameraProps.Face(id: resident.id, initial: String(resident.name.prefix(1)),
                avatar: face(profile, expression: resident.stand?.face).map { media(.avatar($0), state: state) },
                selected: selected, focused: active,
                action: .init(label: resident.name, event: .camera(selected && !active ? .focus(resident.id) : .select(resident.id))),
                detail: detail)
        }
        let visible = layers.map { layer in
            let name = layer.resident.name
            let waitingFor = layer.resident.stand?.namedPoses.first { $0.pose.id == layer.figure.pose }?.drawing
            let issue: String?
            if layer.bytes != nil { issue = nil }
            else if let asset = layer.asset, session.images[asset.id] == .failed { issue = "絵を読み込めませんでした" }
            else if layer.asset != nil { issue = "絵を読み込んでいます" }
            else { issue = drawing(waitingFor ?? layer.resident.stand?.drawing) ?? "立ち絵がありません" }
            return CameraProps.Layer(id: layer.figure.id, name: name, image: layer.bytes, rect: layer.rect,
                distance: layer.distance, shadow: layer.shadow, focused: layer.figure.id == session.focus, placeholder: issue,
                used: layer.picture.map { session.wasUsed($0, by: layer.resident.id) } ?? false,
                focus: .camera(.focus(layer.figure.id)), placement: layer.placement)
        }
        let focusedPose = focused.flatMap { layer in
            layer.resident.stand?.namedPoses.first { $0.pose.id == layer.figure.pose }
        }
        let fullOnly = focused?.picture?.fullOnly == true || focusedPose?.fullOnly == true
        let framing: [CameraProps.Choice] = editing ? [] : CameraFraming.allCases.map { framing in
            let label: String = switch framing { case .full: "全身"; case .knee: "膝から上"; case .bust: "バストアップ" }
            return CameraProps.Choice(action: .init(label: label, event: .camera(.frame(framing)),
                enabled: focused != nil && (!fullOnly || framing == .full)), selected: focused?.framing == framing)
        }
        let taking = state.camera.shutter != nil
        let canBeginLight = !editing && session.canAdjustLight(in: layers, takingPhoto: taking)
        let isBack = session.facing == .back
        let depthOn = isBack && preferences.depth && (session.hardware == .starting || session.depthSupport.live)
        let depth = session.depthSupport.lidar ? CameraProps.Depth(
            action: .init(label: "奥行き", event: .camera(.depth(!depthOn)), enabled: session.canToggleDepth && !taking),
            on: depthOn, hint: isBack ? nil : "前面カメラでは使えません") : nil
        let distance = focused.flatMap { layer -> CameraProps.Distance? in
            guard usesDepth, !editing else { return nil }
            let value = layer.figure.distance
            let number = cameraDistanceNumber(value.meters)
            return .init(figureID: layer.figure.id, name: layer.resident.name, value: value,
                display: "\(number) m", accessibilityValue: "\(number) メートル")
        }
        let probe = session.probe.map { probe in
            let display: String? = switch probe.reading {
            case nil: nil
            case .some(.meters(let meters)): "\(cameraDistanceNumber(meters)) m"
            case .some(.beyond): "5 m より奥"
            case .some(.none): "距離を測れませんでした"
            }
            return CameraProps.Probe(number: probe.number, point: probe.point, display: display)
        }
        let matchLight = CameraProps.Choice(
            action: .init(label: "光になじませる", event: .camera(.matchLight(!preferences.matchLight))),
            selected: preferences.matchLight)
        let groundShadow = usesDepth ? CameraProps.Choice(
            action: .init(label: "影", event: .camera(.groundShadow(!preferences.groundShadow))),
            selected: preferences.groundShadow) : nil
        let background: Data?
        if case .demo(let bytes) = session.hardware { background = bytes } else { background = nil }
        let poseList = focused.flatMap { session.poses ? cameraPoses(for: $0, session: session, state: state) : nil }
        let focusIndex = layers.firstIndex { $0.figure.id == session.focus }
        var arrangement: [ActionProps] = []
        if !editing, let focused, let focusIndex {
            if !usesDepth {
                if focusIndex + 1 < layers.count { arrangement.append(.init(label: "一つ手前へ", event: .camera(.moveForward))) }
                if focusIndex > 0 { arrangement.append(.init(label: "一つ奥へ", event: .camera(.moveBackward))) }
            }
            arrangement.append(.init(label: "写真から外す", event: .camera(.select(focused.resident.id))))
        }
        let waitingPose = focused.flatMap { layer in
            layer.resident.stand?.namedPoses.first { $0.pose.id == layer.figure.waiting }
        }
        let currentDrawing = waitingPose?.drawing ?? focusedPose?.drawing ?? focused?.resident.stand?.drawing
        var statusAction: ActionProps?
        if session.retryDiscard != nil, state.connection != nil {
            statusAction = .init(label: "破棄を再送", event: .camera(.discardAgain))
        }

        let status: String
        switch session.hardware {
        case .starting: status = "カメラを準備しています。"
        case .denied: status = "設定でカメラへのアクセスを許可してください。"
        case .unavailable: status = "この端末ではカメラを使えません。"
        default:
            if taking { status = "写真を保存しています…" }
            else if let note = session.note { status = cameraNotice(note) }
            else if let focused, currentDrawing?.state == .failed, let issue = drawing(currentDrawing) {
                status = "\(focused.resident.name) · \(issue)"
                if statusAction == nil {
                    statusAction = .init(label: "もう一度", event: .camera(.retryDrawing(focused.resident.id)))
                }
            } else if !session.fresh(at: now) {
                status = state.connection == nil ? "家に接続できません。背景だけを撮れます。" : "住人を確認しています。背景だけを撮れます。"
            } else if let layer = focused {
                if let issue = drawing(currentDrawing), layer.picture == nil || currentDrawing?.state == .unavailable || currentDrawing?.state == .stockFull {
                    status = "\(layer.resident.name) · \(issue)"
                } else if let stand = layer.resident.stand {
                    let count = session.candidates(layer.resident, pose: nil).filter { !session.wasUsed($0, by: layer.resident.id) }.count
                    status = "\(layer.resident.name) · \(stand.outfit.name) · 新しい絵 \(count)"
                } else { status = "\(layer.resident.name)の立ち絵はありません。" }
            } else { status = faces.isEmpty ? "今ここで一緒に撮れる住人はいません。" : "顔を選ぶと写真に並びます。" }
        }
        return CameraProps(id: session.id, title: editing ? "光の向き" : "カメラ",
            inProfile: session.profileResident != nil, background: background,
            showsLivePreview: session.hardware == .ready, mirrorsPreview: session.facing == .front, layers: visible,
            faces: faces, noneSelected: session.figures.isEmpty,
            clear: .init(label: "なし", event: .camera(.clear), enabled: !editing),
            status: status, statusAction: editing ? nil : statusAction, framing: framing,
            close: .init(label: "カメラを閉じる", event: .camera(.close), enabled: !taking),
            shutter: .init(label: "写真を撮る", event: .camera(.shutter), enabled: session.hardware.canShoot && !taking && !editing),
            takingPhoto: taking,
            next: .init(label: "次の絵", event: .camera(.nextPicture),
                enabled: !editing && focused.map { !session.candidates($0.resident, pose: nil).isEmpty } == true),
            poses: .init(label: "ポーズ", event: .camera(.showPoses(true)), enabled: !editing && focused?.resident.stand != nil),
            poseList: poseList, depth: depth, distance: distance, measuresTaps: distance != nil, probe: probe,
            matchLight: matchLight, groundShadow: groundShadow, light: session.light,
            beginLight: canBeginLight ? .init(label: "光の向き", event: .camera(.beginLight)) : nil,
            lightEditor: editing ? cameraLightEditor(session.light) : nil, arrangement: arrangement,
            discard: editing ? nil : focused?.picture.map { _ in .init(label: "この立ち絵を捨てる", event: .camera(.discard)) },
            flip: session.hardware.canShoot ? .init(label: "カメラを切り替える", event: .camera(.flip), enabled: !taking) : nil,
            lastPhoto: session.lastPhoto,
            review: editing ? nil : session.lastPhoto.map { _ in .init(label: "撮った写真を見る", event: .camera(.review(true))) },
            doneReviewing: session.reviewing ? .init(label: "撮影に戻る", event: .camera(.review(false))) : nil)
    }

    private static func cameraLightEditor(_ light: CameraLight) -> CameraProps.LightEditor {
        let azimuth = light.a * .pi / 180
        let radius = cos(light.h * .pi / 180)
        let a = Int(light.a.rounded())
        let h = Int(light.h.rounded())
        let side = a < 0 ? "左" : "右"
        let direction = a == 0 ? "正面" : "\(side)\(abs(a))°"
        return .init(markerX: sin(azimuth) * radius, markerY: cos(azimuth) * radius,
            display: "\(direction) 高さ\(h)°", azimuthValue: a == 0 ? "正面" : "\(side) \(abs(a)) 度",
            elevationValue: "\(h) 度", guidance: "左右で光の向き、上下で高さ",
            done: .init(label: "完了", event: .camera(.endLight)))
    }

    private static func cameraDistanceNumber(_ meters: Double) -> String {
        String(format: "%.1f", locale: Locale(identifier: "en_US_POSIX"), meters)
    }

    private static func cameraPoses(for layer: CameraSession.Layer, session: CameraSession, state: AppState) -> CameraProps.Poses {
        let resident = layer.resident
        let rows = (resident.stand?.namedPoses ?? []).map { pose in
            let available = !session.candidates(resident, pose: pose.pose.id).isEmpty
            let waiting = layer.figure.waiting == pose.pose.id
            let action: ActionProps?
            if available {
                action = .init(label: "呼ぶ", event: .camera(.pose(pose.pose.id)))
            } else if pose.drawing.state == .failed {
                action = .init(label: "もう一度", event: .camera(.retryDrawing(resident.id)))
            } else if [.queued, .drawing, .idle].contains(pose.drawing.state) {
                action = .init(label: "描けたら呼ぶ", event: .camera(.waitForPose(pose.pose.id)),
                    enabled: !waiting && (session.advertisement.waiting.count < ContractLimits.wardrobeNamedPosesMax || layer.figure.waiting != nil))
            } else { action = nil }
            return CameraProps.PoseRow(id: pose.pose.id, name: pose.pose.name,
                sample: pose.sample.map { media(.sample(agent: resident.id, digest: $0), state: state) },
                detail: available ? "用意できています" : drawing(pose.drawing) ?? (waiting ? "描けたら呼びます" : "順番待ち"),
                fullOnly: pose.fullOnly, action: action)
        }
        let auto = CameraProps.PoseRow(id: "", name: "おまかせ", sample: nil, detail: nil, fullOnly: false,
            action: .init(label: "選ぶ", event: .camera(.pose(nil))))
        return .init(name: resident.name, rows: [auto] + rows, close: .init(label: "ポーズを閉じる", event: .camera(.showPoses(false))))
    }

    private static func drawing(_ drawing: HouseCamera.Drawing?) -> String? {
        guard let drawing else { return nil }
        let remaining = drawing.etaSeconds.map { " あと約 \($0) 秒" } ?? ""
        switch drawing.state {
        case .idle: return nil
        case .queued: return "順番待ち" + remaining
        case .drawing: return "描いています" + remaining
        case .failed: return "描けませんでした"
        case .unavailable: return "いまは描けません"
        case .stockFull: return "在庫の上限に達しました"
        }
    }
}
