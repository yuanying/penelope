import Foundation

extension AppReduction {
    private var now: TimeInterval { monotonicNow }

    mutating func reduceCamera() {
        let scope = state.pushScope
        if let scope, scope != state.camera.localScope {
            state.camera.localScope = scope
            state.camera.used = []
            state.camera.discarded = []
        }
        let ready: Bool
        if case .streamMessage(state.generation, .ready) = event { ready = !state.inBackground } else { ready = false }
        if previous.connection != state.connection || previous.generation != state.generation || ready {
            state.camera.session?.resetConnection()
            state.camera.sending = nil
            state.camera.nextShotAt = 0
        }
        if scope == nil || state.inBackground || navigationDecision.camera == .closeBeforeAction || scope != previous.pushScope {
            close()
        }

        switch event {
        case .camera(.open(let ref, let resident)):
            guard let viewID = cameraViewID, scope != nil, state.camera.session == nil, state.camera.shutter == nil,
                !state.inBackground, let home = state.snapshot, home.contains(ref) else { break }
            if let resident {
                let profile = ResidentRef(kind: .agent, id: resident)
                guard state.navigation.profile == profile, home.cameraConversation(for: profile) == ref else { break }
            } else {
                guard state.navigation.selected == ref, home.permitsSpeech(in: ref) else { break }
            }
            state.camera.session = CameraSession(id: viewID, conversation: ref, profileResident: resident)
            effects.append(.cameraHardware(viewID, depth: state.camera.preferences.depth))
        case .camera(.close): close()
        case .camera(.restore(let notices)):
            state.camera.notices = notices
        case .camera(.restorePreferences(let preferences)):
            state.camera.preferences = preferences
        case .camera(.shotReply(let generation, let id, let result)):
            guard generation == state.generation, let sending = state.camera.sending, sending.id == id else { break }
            state.camera.sending = nil
            let retry = switch result {
            case .failed(404, HouseErrors.notFound): true
            case .done, .failed(400, _), .failed(404, _): false
            default: true
            }
            if retry {
                state.camera.nextShotAt = now + 5
            } else {
                state.camera.notices.removeAll { $0.id == id }
                effects.append(.storeCameraShots(state.camera.notices))
            }
        case .camera(.tick):
            if let probe = state.camera.session?.probe, now >= probe.expiresAt {
                state.camera.session?.probe = nil
            }
        case .camera(.shutter): shutter()
        case .camera(.saved(let id, let image, let photos)): saved(id, image: image, photos: photos)
        case .streamMessage(state.generation, .camera(let materials)) where state.connection != nil:
            if var session = state.camera.session {
                apply(materials, to: &session)
                state.camera.session = session
            }
        case .camera(let action):
            if var session = state.camera.session {
                interact(action, with: &session)
                state.camera.session = session
            }
        case .requestFinished(state.generation, .cameraDiscard(let id, let framing), .failed):
            if state.camera.session != nil {
                state.camera.session?.retryDiscard = .init(id: id, framing: framing)
                state.camera.session?.note = .discardFailed
            }
        case .requestFinished(state.generation, .cameraRetry, .failed):
            state.camera.session?.note = .redrawFailed
        default: break
        }

        if var session = state.camera.session {
            if navigationDecision.camera == .closeAfterAction {
                close()
            } else {
                session.used = state.camera.used.union(state.camera.notices.lazy.filter {
                    $0.origin == scope?.origin && $0.owner == scope?.recipientID
                }.flatMap(\.pictures))
                session.discarded = state.camera.discarded
                session.reconcile(at: now)
                let layers = session.layers(at: now, preferences: state.camera.preferences)
                if session.mode == .light, !session.canAdjustLight(in: layers, takingPhoto: state.camera.shutter != nil) {
                    session.mode = .normal
                }
                if let probe = session.probe,
                    !session.usesDepth(state.camera.preferences) || !session.figures.contains(where: { $0.id == probe.figureID }) {
                    session.probe = nil
                }
                if let scope, let connection = state.connection {
                    let advertisement = session.advertisement
                    if !session.advertising && (now >= session.nextViewAt || session.lastAdvertisement != advertisement) {
                        effects.append(.updateCameraView(scope.origin, state.generation, connection, advertisement))
                        session.advertising = true
                        session.lastAdvertisement = advertisement
                        session.nextViewAt = now + 5
                        session.images = session.images.filter { $0.value != .failed }
                    }
                    loadImages(&session, layers: layers, at: scope.origin)
                }
                state.camera.session = session
            }
        }
        if let scope, state.connection != nil, state.camera.sending == nil, now >= state.camera.nextShotAt,
            let notice = state.camera.notices.first(where: { $0.origin == scope.origin && $0.owner == scope.recipientID }) {
            state.camera.sending = notice
            effects.append(.submitCameraShot(notice, generation: state.generation))
        }
        if state.camera.session != nil {
            if previous.camera.session == nil || event == .camera(.tick) { effects.append(.cameraTick(after: 0.5)) }
        } else if state.camera.sending == nil, state.connection != nil, let scope,
            state.camera.notices.contains(where: { $0.origin == scope.origin && $0.owner == scope.recipientID }), now < state.camera.nextShotAt {
            effects.append(.cameraTick(after: state.camera.nextShotAt - now))
        }
    }

    private mutating func close() {
        guard let session = state.camera.session else { return }
        if let scope = state.pushScope, let connection = state.connection, session.lastAdvertisement != nil {
            effects.append(.updateCameraView(scope.origin, state.generation, connection,
                .init(conversation: nil, viewID: session.id, waiting: [])))
        }
        state.camera.session = nil
        effects.append(.cameraHardware(nil, depth: false))
    }

    private func apply(_ materials: HouseCamera, to session: inout CameraSession) {
        guard materials.viewId == session.id, materials.conversation == session.conversation,
            session.materials.map({ $0.generation < materials.generation }) ?? true else { return }
        if let old = session.materials {
            let selected = Set(session.figures.map(\.id))
            let gone = old.residents.filter { resident in
                selected.contains(resident.id) && !materials.residents.contains { $0.id == resident.id }
            }
            let changed = materials.residents.filter { resident in
                selected.contains(resident.id) && old.residents.contains {
                    $0.id == resident.id && ($0.stand?.face != resident.stand?.face || $0.stand?.outfit.id != resident.stand?.outfit.id)
                }
            }
            if !gone.isEmpty {
                session.note = .residentsGone(gone.map(\.name))
                let ids = Set(gone.map(\.id))
                session.figures.removeAll { ids.contains($0.id) }
            } else if !changed.isEmpty {
                session.note = .residentsChanged(changed.map(\.name))
            }
        }
        session.materials = materials
    }

    private mutating func loadImages(_ session: inout CameraSession, layers: [CameraSession.Layer], at origin: URL) {
        let validIDs = Set(layers.flatMap { $0.picture?.images.values.map(\.id) ?? [] })
        session.images = session.images.filter { validIDs.contains($0.key) }
        for layer in layers {
            guard let id = layer.asset?.id, session.images[id] == nil else { continue }
            session.images[id] = .loading
            effects.append(.fetchCameraImage(origin, session.id, state.generation, id))
        }
    }

    private mutating func interact(_ event: CameraEvent, with session: inout CameraSession) {
        let preferences = state.camera.preferences
        let depth = session.usesDepth(preferences)
        switch event {
        case .hardware(let view, let hardware, let support) where view == session.id:
            session.hardware = hardware
            session.depthSupport = support
            if session.canToggleDepth && preferences.depth && !support.live {
                session.note = .depthUnavailable
            } else if session.note == .depthUnavailable {
                session.note = nil
            }
        case .flip where session.hardware.canShoot && state.camera.shutter == nil:
            session.facing = session.facing == .back ? .front : .back
            restartCamera(&session)
        case .depth(let on) where session.canToggleDepth && state.camera.shutter == nil:
            guard on != preferences.depth || (on && !session.depthSupport.live) else { break }
            if on != preferences.depth {
                state.camera.preferences.depth = on
                effects.append(.storeCameraPreferences(state.camera.preferences))
            }
            restartCamera(&session)
        case .matchLight(let on):
            guard on != preferences.matchLight else { break }
            state.camera.preferences.matchLight = on
            effects.append(.storeCameraPreferences(state.camera.preferences))
        case .groundShadow(let on) where depth:
            guard on != preferences.groundShadow else { break }
            state.camera.preferences.groundShadow = on
            effects.append(.storeCameraPreferences(state.camera.preferences))
        case .beginLight:
            guard session.mode == .normal, session.canAdjustLight(in: session.layers(at: now, preferences: preferences),
                takingPhoto: state.camera.shutter != nil) else { break }
            session.mode = .light
            session.probe = nil
        case .adjustLight(let azimuth, let elevation):
            guard session.mode == .light, azimuth.isFinite, elevation.isFinite,
                session.canAdjustLight(in: session.layers(at: now, preferences: preferences),
                    takingPhoto: state.camera.shutter != nil) else { break }
            session.light = CameraLight(a: session.light.a + azimuth, h: session.light.h + elevation)
        case .endLight:
            session.mode = .normal
        case .measured(let view, let number, let reading) where view == session.id:
            guard var probe = session.probe, probe.number == number,
                let index = session.figures.firstIndex(where: { $0.id == probe.figureID }) else { break }
            switch reading {
            case .meters(let meters): session.figures[index].distance = .init(meters: meters)
            case .beyond: session.figures[index].distance = .init(meters: CameraDistance.farthest)
            case .none: break
            }
            probe.reading = reading
            probe.expiresAt = now + 1.5
            session.probe = probe
        case .viewReply(let generation, let connection, let view, let sentAt, let result)
            where generation == state.generation && connection == state.connection && view == session.id:
            session.advertising = false
            if case .materials(let materials) = result,
                materials.viewId == view, materials.conversation == session.conversation {
                session.clock = .init(checkedAt: materials.checkedAt, sentAt: sentAt)
                apply(materials, to: &session)
            }
        case .image(let view, let generation, let id, let data)
            where view == session.id && generation == state.generation && session.images[id] == .loading:
            session.images[id] = data.map(CameraSession.Asset.ready) ?? .failed
        case _ where session.mode == .light: break
        case .distance(let id, let distance) where depth:
            guard let index = session.figures.firstIndex(where: { $0.id == id }) else { break }
            session.figures[index].distance = distance
        case .measure(let point) where depth:
            guard let id = session.focus else { break }
            session.probeNumber += 1
            session.probe = .init(number: session.probeNumber, point: point, figureID: id, expiresAt: now + 2)
            effects.append(.measureCameraDepth(session.id, session.probeNumber, point))
        case .clear:
            session.figures = []
            session.focus = nil
            session.poses = false
            session.note = nil
        case .select(let id) where session.residents(at: now).contains(where: { $0.id == id }):
            if let index = session.figures.firstIndex(where: { $0.id == id }) {
                session.figures.remove(at: index)
                if session.focus == id { session.focus = session.figures.last?.id }
            } else { session.add(id) }
            session.note = nil
        case .focus(let id) where session.figures.contains(where: { $0.id == id }):
            session.focus = id
            session.note = nil
        case .place(let id, let placement):
            guard let index = session.figures.firstIndex(where: { $0.id == id }) else { break }
            session.figures[index].placement = placement
            session.focus = id
        case .showPoses(let show): session.poses = show && session.focus != nil
        case .review(let show): session.reviewing = show && session.lastPhoto != nil
        case .retryDrawing(let id):
            guard session.residents(at: now).contains(where: { $0.id == id }) else { break }
            send(.cameraRetry(id))
            session.note = .redrawRequested
        case .discardAgain:
            if let discard = session.retryDiscard, state.connection != nil {
                send(.cameraDiscard(discard.id, discard.framing))
                session.retryDiscard = nil
                session.note = .resendingDiscard
            }
        default:
            adjustFigure(event, in: &session)
        }
    }

    private mutating func restartCamera(_ session: inout CameraSession) {
        session.hardware = .starting
        if session.note == .depthUnavailable { session.note = nil }
        effects.append(.cameraHardware(session.id, facing: session.facing,
            depth: session.facing == .back && state.camera.preferences.depth))
    }

    private mutating func adjustFigure(_ event: CameraEvent, in session: inout CameraSession) {
        let preferences = state.camera.preferences
        guard let focus = session.focus, let index = session.figures.firstIndex(where: { $0.id == focus }),
            let layer = session.layers(at: now, preferences: preferences).first(where: { $0.figure.id == focus }) else { return }
        let manualOrder = !session.usesDepth(preferences)
        switch event {
        case .moveForward where manualOrder && index < session.figures.count - 1:
            session.figures.swapAt(index, index + 1)
        case .moveBackward where manualOrder && index > 0:
            session.figures.swapAt(index, index - 1)
        case .frame(let framing):
            let fullOnly = layer.picture?.fullOnly == true
                || layer.resident.stand?.namedPoses.first { $0.pose.id == layer.figure.pose }?.fullOnly == true
            guard framing != layer.framing, !fullOnly || framing == .full else { return }
            let placement = layer.placement
            session.figures[index].framing = framing
            session.figures[index].placement = .init(x: placement.x, bottom: framing == .full ? 0.96 : 1,
                height: framing == .full ? 0.68 : framing == .knee ? 0.72 : 0.64)
        case .nextPicture:
            let figures = session.candidates(layer.resident, pose: nil)
            let unused = figures.filter { !session.wasUsed($0, by: focus) }
            let choices = unused.isEmpty ? figures : unused
            guard !choices.isEmpty else { return }
            let next = choices.firstIndex { $0.id == layer.picture?.id }.map { ($0 + 1) % choices.count } ?? 0
            session.figures[index].preferredPicture = choices[next].id
            session.figures[index].pose = nil
            session.figures[index].waiting = nil
        case .pose(let id):
            if let id, session.candidates(layer.resident, pose: id).isEmpty { return }
            session.figures[index].pose = id
            session.figures[index].waiting = nil
            session.figures[index].preferredPicture = nil
            session.poses = false
        case .waitForPose(let id):
            guard session.advertisement.waiting.count < ContractLimits.wardrobeNamedPosesMax || session.figures[index].waiting != nil,
                let pose = layer.resident.stand?.namedPoses.first(where: { $0.pose.id == id }) else { return }
            session.figures[index].waiting = id
            session.note = .waitingForPose(pose.pose.name)
            session.poses = false
            return
        case .discard:
            guard let picture = layer.picture, state.connection != nil else { return }
            state.camera.discarded.insert(picture.id)
            send(.cameraDiscard(picture.id, layer.framing))
            session.note = .discarded
            return
        default: return
        }
        session.note = nil
    }

    private mutating func send(_ request: HouseRequest) {
        guard let scope = state.pushScope, state.connection != nil else { return }
        effects.append(.houseRequest(scope.origin, generation: state.generation, request))
    }

    private mutating func shutter() {
        guard var session = state.camera.session, let scope = state.pushScope, session.hardware.canShoot,
            state.camera.shutter == nil, !session.reviewing, session.mode == .normal else { return }
        session.shotNumber += 1
        let layers = session.layers(at: now, preferences: state.camera.preferences).compactMap { layer -> CameraCaptureLayer? in
            guard let picture = layer.picture, let bytes = layer.bytes,
                layer.rect.isInFrame else { return nil }
            return CameraCaptureLayer(picture: .init(agentId: layer.figure.id, pictureId: picture.id),
                used: session.wasUsed(picture, by: layer.figure.id), bytes: bytes, rect: layer.rect,
                distance: layer.distance, shadow: layer.shadow)
        }
        let capture = CameraCapture(id: "\(session.id.uuidString)-\(session.shotNumber)", layers: layers,
            matchLight: state.camera.preferences.matchLight, light: session.light)
        state.camera.shutter = .init(view: session.id, conversation: session.conversation, owner: scope, capture: capture)
        state.camera.session = session
        effects.append(.takeCameraPhoto(capture))
    }

    private mutating func saved(_ id: String, image: ComposerImageImport?, photos: Bool) {
        guard let shutter = state.camera.shutter, shutter.capture.id == id else { return }
        state.camera.shutter = nil
        let ref = shutter.conversation
        let canAttach = state.pushScope == shutter.owner && state.snapshot?.permitsSpeech(in: ref) == true
        let result = state.talk.appendImage(canAttach ? image : nil, to: ref, id: id)
        let draft = if case .added = result { true } else { false }
        let draftFull = if case .full = result { true } else { false }
        if photos || draft {
            let pictures = shutter.capture.layers.filter { !$0.used }.map(\.picture)
            if !pictures.isEmpty {
                if state.camera.localScope == shutter.owner { state.camera.used.formUnion(pictures) }
                state.camera.notices.append(.init(id: id, origin: shutter.owner.origin, owner: shutter.owner.recipientID, pictures: pictures))
                effects.append(.storeCameraShots(state.camera.notices))
            }
        }
        guard state.camera.session?.id == shutter.view else { return }
        if photos || draft, case .image(_, let bytes, _, _) = image {
            state.camera.session?.lastPhoto = bytes
        }
        state.camera.session?.note = .photoSaved(photos: photos, draft: draft, draftFull: draftFull)
    }
}
