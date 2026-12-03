import Foundation

struct CameraMediator {
    var state: AppState
    let now: TimeInterval
    var effects: [AppEffect] = []

    mutating func reduce(_ event: AppEvent, from previous: AppState, viewID: UUID?) {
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
        if scope == nil || state.inBackground || state.showingSettings || scope != previous.pushScope {
            close()
        }

        switch event {
        case .camera(.open(let ref, let resident)):
            guard let viewID, scope != nil, state.camera.session == nil, state.camera.shutter == nil,
                !state.inBackground, let home = state.snapshot, home.contains(ref) else { break }
            if let resident {
                let profile = ResidentRef(kind: .agent, id: resident)
                guard state.talk.profile == profile, home.cameraConversation(for: profile) == ref else { break }
            } else {
                guard state.talk.selected == ref, home.permitsSpeech(in: ref) else { break }
            }
            state.camera.session = CameraSession(id: viewID, conversation: ref, profileResident: resident)
            effects.append(.cameraHardware(viewID))
        case .camera(.close): close()
        case .camera(.restore(let notices)):
            state.camera.notices = notices
        case .camera(.shotReply(let generation, let id, let result)):
            guard generation == state.generation, let sending = state.camera.sending, sending.id == id else { break }
            state.camera.sending = nil
            let retry = switch result {
            case .failed(404, "not found"): true
            case .done, .failed(400, _), .failed(404, _): false
            default: true
            }
            if retry {
                state.camera.nextShotAt = now + 5
            } else {
                state.camera.notices.removeAll { $0.id == id }
                effects.append(.storeCameraShots(state.camera.notices))
            }
        case .camera(.tick): break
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
                state.camera.session?.note = "家に破棄を知らせられませんでした。"
            }
        case .requestFinished(state.generation, .cameraRetry, .failed):
            state.camera.session?.note = "描き直しを頼めませんでした。"
        default: break
        }

        if var session = state.camera.session {
            let stillPresented = session.profileResident.map { state.talk.profile?.id == $0 }
                ?? (state.talk.selected == session.conversation)
            if !stillPresented || state.snapshot?.contains(session.conversation) != true {
                close()
            } else {
                session.used = state.camera.used.union(state.camera.notices.lazy.filter {
                    $0.origin == scope?.origin && $0.owner == scope?.recipientID
                }.flatMap(\.pictures))
                session.discarded = state.camera.discarded
                session.reconcile(at: now)
                if let scope, let connection = state.connection, !session.legacy {
                    let advertisement = session.advertisement
                    if !session.advertising && (now >= session.nextViewAt || session.lastAdvertisement != advertisement) {
                        effects.append(.updateCameraView(scope.origin, state.generation, connection, advertisement))
                        session.advertising = true
                        session.lastAdvertisement = advertisement
                        session.nextViewAt = now + 5
                        session.images = session.images.filter { $0.value != .failed }
                    }
                    loadImages(&session, at: scope.origin)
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
        if let scope = state.pushScope, let connection = state.connection, session.lastAdvertisement != nil, !session.legacy {
            effects.append(.updateCameraView(scope.origin, state.generation, connection,
                .init(conversation: nil, viewID: session.id, waiting: [])))
        }
        state.camera.session = nil
        effects.append(.cameraHardware(nil))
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
                session.note = "\(gone.map(\.name).joined(separator: "、"))は写らなくなりました。"
                let ids = Set(gone.map(\.id))
                session.figures.removeAll { ids.contains($0.id) }
            } else if !changed.isEmpty {
                session.note = "\(changed.map(\.name).joined(separator: "、"))の服や気分が変わりました。"
            }
        }
        session.materials = materials
    }

    private mutating func loadImages(_ session: inout CameraSession, at origin: URL) {
        let layers = session.layers(at: now)
        let validIDs = Set(layers.flatMap { $0.picture?.images.values.map(\.id) ?? [] })
        session.images = session.images.filter { validIDs.contains($0.key) }
        for layer in layers {
            guard let id = layer.asset?.id, session.images[id] == nil else { continue }
            session.images[id] = .loading
            effects.append(.fetchCameraImage(origin, session.id, state.generation, id))
        }
    }

    private mutating func interact(_ event: CameraEvent, with session: inout CameraSession) {
        switch event {
        case .hardware(let view, let hardware) where view == session.id:
            session.hardware = hardware
        case .flip where session.hardware == .ready && state.camera.shutter == nil:
            session.hardware = .starting
            session.facing = session.facing == .back ? .front : .back
            effects.append(.cameraHardware(session.id, facing: session.facing))
        case .viewReply(let generation, let connection, let view, let sentAt, let result)
            where generation == state.generation && connection == state.connection && view == session.id:
            session.advertising = false
            switch result {
            case .materials(let materials) where materials.viewId == view && materials.conversation == session.conversation:
                session.clock = .init(checkedAt: materials.checkedAt, sentAt: sentAt)
                apply(materials, to: &session)
            case .failed(404, "not found"), .failed(405, _):
                session.resetConnection()
                session.legacy = true
            default: break
            }
        case .image(let view, let generation, let id, let data)
            where view == session.id && generation == state.generation && session.images[id] == .loading:
            session.images[id] = data.map(CameraSession.Asset.ready) ?? .failed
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
            session.note = "描き直しを頼みました。"
        case .discardAgain:
            if let discard = session.retryDiscard, state.connection != nil {
                send(.cameraDiscard(discard.id, discard.framing))
                session.retryDiscard = nil
                session.note = "家に破棄を知らせています。"
            }
        default:
            adjustFigure(event, in: &session)
        }
    }

    private mutating func adjustFigure(_ event: CameraEvent, in session: inout CameraSession) {
        guard let focus = session.focus, let index = session.figures.firstIndex(where: { $0.id == focus }),
            let layer = session.layers(at: now).first(where: { $0.figure.id == focus }) else { return }
        switch event {
        case .moveForward where index < session.figures.count - 1:
            session.figures.swapAt(index, index + 1)
        case .moveBackward where index > 0:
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
            guard session.advertisement.waiting.count < 8 || session.figures[index].waiting != nil,
                let pose = layer.resident.stand?.namedPoses.first(where: { $0.pose.id == id }) else { return }
            session.figures[index].waiting = id
            session.note = "「\(pose.pose.name)」が描けたら呼びます。"
            session.poses = false
            return
        case .discard:
            guard let picture = layer.picture, state.connection != nil else { return }
            state.camera.discarded.insert(picture.id)
            send(.cameraDiscard(picture.id, layer.framing))
            session.note = "立ち絵を捨てました。"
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
            state.camera.shutter == nil, !session.reviewing else { return }
        session.shotNumber += 1
        let layers = session.layers(at: now).compactMap { layer -> CameraCaptureLayer? in
            guard let picture = layer.picture, let bytes = layer.bytes,
                layer.rect.isInFrame else { return nil }
            return CameraCaptureLayer(picture: .init(agentId: layer.figure.id, pictureId: picture.id),
                used: session.wasUsed(picture, by: layer.figure.id), bytes: bytes, rect: layer.rect)
        }
        let capture = CameraCapture(id: "\(session.id.uuidString)-\(session.shotNumber)", layers: layers)
        state.camera.shutter = .init(view: session.id, conversation: session.conversation, owner: scope, capture: capture)
        state.camera.session = session
        effects.append(.takeCameraPhoto(capture))
    }

    private mutating func saved(_ id: String, image: ComposerImageImport?, photos: Bool) {
        guard let shutter = state.camera.shutter, shutter.capture.id == id else { return }
        state.camera.shutter = nil
        let ref = shutter.conversation
        var log = state.talk.logs[ref] ?? ConversationLog()
        let draftFull = log.draft.images.count >= ComposerImageImport.maximumCount
        var draft = false
        if state.pushScope == shutter.owner, state.snapshot?.permitsSpeech(in: ref) == true, !draftFull,
            let image, case .success(let attachment) = image.attachment(id: id) {
            log.draft.images.append(attachment)
            state.talk.logs[ref] = log
            draft = true
        }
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
        let note: String
        switch (photos, draft) {
        case (true, true): note = "写真アプリに保存し、下書きに入れました。"
        case (true, false): note = draftFull ? "写真アプリに保存しました。下書きはいっぱいです。" : "写真アプリにだけ保存しました。"
        case (false, true): note = "写真アプリに保存できず、下書きにだけ入れました。"
        case (false, false): note = "写真を残せませんでした。"
        }
        state.camera.session?.note = note
    }
}
