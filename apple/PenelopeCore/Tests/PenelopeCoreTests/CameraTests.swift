import Foundation
import Testing

@testable import PenelopeCore

struct CameraTests {
    private let house = URL(string: "https://example.com")!
    private let view = UUID(uuidString: "3733bd85-7ff7-4376-b556-25da1f96d047")!
    private let room = ConversationRef.room("living")
    private let image = Data([0xff, 0xd8, 0xff])

    @Test(arguments: [ConversationRef.room("kitchen"), .room("living")])
    func tappingANotificationClosesTheCameraInTheSameEvent(_ destination: ConversationRef) throws {
        let state = try openCamera()
        try #require(AppProps.camera(state, at: 100)?.id == view)
        let scope = HousePushScope(origin: house, recipientID: "me")
        let (next, _) = step(state, .pushInspected(.init(scope: scope, conversation: destination), .tap), at: 100)
        let cameraIsClosed = AppProps.camera(next, at: 100) == nil
        #expect(cameraIsClosed)
    }

    @Test func aReadyPoseNamesTheResidentAndPoseInTheCameraNotice() throws {
        let state = try readyCamera(material(withNamedPose: true))
        let (next, _) = step(state, .camera(.waitForPose("peace")), at: 102)
        let status = AppProps.camera(next, at: 102)?.status
        #expect(status == "そらの「ピース」を呼びました。")
    }

    @Test func aSavedShotAdvancesToUnusedStockBeforeTheHouseReplies() throws {
        let state = try readyCamera()
        let (shutter, effects) = step(state, .camera(.shutter), at: 102)
        let shot = try #require(capture(in: effects))
        let (saved, sent) = step(shutter, .camera(.saved(shot.id, image: photo, photos: true)), at: 103)
        #expect(shots(in: sent) == [[.init(agentId: "sky", pictureId: "one")]])
        #expect(saved.camera.session?.layers(at: 103, preferences: saved.camera.preferences).first?.picture?.id == "two")
    }

    @Test func aRetrySendsTheSamePictureAfterReconnecting() throws {
        let state = try readyCamera()
        let (shutter, effects) = step(state, .camera(.shutter), at: 102)
        let shot = try #require(capture(in: effects))
        let (saved, sent) = step(shutter, .camera(.saved(shot.id, image: photo, photos: true)), at: 103)
        let first = try #require(shots(in: sent).first)
        let offline = step(saved, .connectionEnded(1, .failed), at: 104).0
        let (_, retry) = step(offline, .streamMessage(2, .ready(connection: "new", house: try snapshot())), at: 107)
        #expect(shots(in: retry) == [first])
    }

    @Test(arguments: [HouseRequestResult.failed(status: 400, reason: "invalid pictures"),
        .failed(status: 404, reason: "direct conversation not found")])
    func aPermanentlyRejectedShotDoesNotBlockTheNextNotice(_ rejection: HouseRequestResult) throws {
        let rejected = CameraShotNotice(id: "first", origin: house, owner: "me", pictures: [.init(agentId: "sky", pictureId: "one")])
        let next = CameraShotNotice(id: "next", origin: house, owner: "me", pictures: [.init(agentId: "sky", pictureId: "two")])
        let (sending, _) = step(try openCamera(), .camera(.restore([rejected, next])), at: 101)
        let (_, effects) = step(sending, .camera(.shotReply(1, rejected.id, rejection)), at: 102)
        #expect(effects.contains(.storeCameraShots([next])))
        #expect(shots(in: effects) == [next.pictures])
    }

    @Test func reusingTheOnlyPictureDoesNotConsumeItAgain() throws {
        var state = try readyCamera()
        state = step(state, .streamMessage(1, .camera(try material(generation: 2, onlyOne: true))), at: 102).0
        let (firstShutter, firstEffects) = step(state, .camera(.shutter), at: 103)
        let first = try #require(capture(in: firstEffects))
        let (saved, sent) = step(firstShutter, .camera(.saved(first.id, image: photo, photos: true)), at: 104)
        #expect(shots(in: sent).count == 1)
        let (secondShutter, secondEffects) = step(saved, .camera(.shutter), at: 105)
        let second = try #require(capture(in: secondEffects))
        #expect(second.layers.map(\.picture) == first.layers.map(\.picture))
        let (_, secondSaveEffects) = step(secondShutter, .camera(.saved(second.id, image: photo, photos: true)), at: 106)
        #expect(!secondSaveEffects.contains { if case .storeCameraShots = $0 { true } else { false } })
    }

    @Test func aShotThatCannotBeSavedDoesNotConsumeItsPicture() throws {
        let state = try readyCamera()
        let (shutter, effects) = step(state, .camera(.shutter), at: 102)
        let shot = try #require(capture(in: effects))
        let (_, sent) = step(shutter, .camera(.saved(shot.id, image: nil, photos: false)), at: 103)
        #expect(shots(in: sent).isEmpty)
    }

    @Test func aFullDraftDoesNotPreventSavingToPhotos() throws {
        var state = try readyCamera()
        for i in 0..<ComposerImageImport.maximumCount {
            state.talk.logs[room, default: ConversationLog()].draft.images.append(try photo.attachment(id: "old-\(i)").get())
        }
        let (shutter, effects) = step(state, .camera(.shutter), at: 102)
        let shot = try #require(capture(in: effects))
        let (saved, sent) = step(shutter, .camera(.saved(shot.id, image: photo, photos: true)), at: 103)
        #expect(shots(in: sent).count == 1)
        #expect(saved.talk.logs[room]?.draft.images.map(\.id) == ["old-0", "old-1", "old-2", "old-3"])
        #expect(AppProps.camera(saved, at: 103)?.status == "写真アプリに保存しました。下書きはいっぱいです。")
    }

    @Test func aFailedDrawingDoesNotHideThatThePhotoWasSavedOnlyInTheDraft() throws {
        let state = try readyCamera(material(drawing: "failed"))
        let (shutter, effects) = step(state, .camera(.shutter), at: 102)
        let shot = try #require(capture(in: effects))
        let (saved, _) = step(shutter, .camera(.saved(shot.id, image: photo, photos: false)), at: 103)
        let props = try #require(AppProps.camera(saved, at: 103))
        #expect(props.status == "写真アプリに保存できず、下書きにだけ入れました。")
        #expect(props.statusAction == nil)
    }

    @Test func openingAgainFromTheConversationDoesNotRestoreTheResidents() throws {
        let selected = try readyCamera()
        let closed = step(selected, .camera(.close), at: 102).0
        let opened = step(closed, .camera(.open(room, resident: nil)), at: 103,
            id: UUID(uuidString: "33a0c123-95ec-49c8-a3d8-d6e3a5716f80")!).0
        #expect(AppProps.camera(opened, at: 103)?.layers.isEmpty == true)
    }

    @Test func aZoomedFigureKeepsItsDragPositionWithItsBottomPastTheFrame() throws {
        let state = try readyCamera()
        let initial = try #require(AppProps.camera(state, at: 101)?.layers.first)
        let zoomedState = step(state, initial.placed(scale: 2), at: 102).0
        let zoomed = try #require(AppProps.camera(zoomedState, at: 102)?.layers.first)
        let dragY = 0.5
        let movedState = step(zoomedState, zoomed.placed(dragY: dragY), at: 103).0
        let moved = try #require(AppProps.camera(movedState, at: 103)?.layers.first)
        let expectedY = zoomed.rect.y + dragY
        #expect(abs(moved.rect.y - expectedY) < 0.000_001)
    }

    @Test func replacingTheOutfitKeepsTheResidentsPositionAndSize() throws {
        var state = try readyCamera()
        let placement = CameraPlacement(x: 0.7, bottom: 0.81, height: 0.43)
        state = step(state, .camera(.place("sky", placement)), at: 102).0
        let (updated, _) = step(state, .streamMessage(1, .camera(try material(generation: 2, first: "three"))), at: 103)
        let layer = try #require(updated.camera.session?.layers(at: 103, preferences: updated.camera.preferences).first)
        #expect(layer.picture?.id == "three")
        #expect(layer.placement == placement)
    }

    @Test func aDisappearingNamedPoseFallsBackToTheCurrentAutomaticPicture() throws {
        var state = try readyCamera(material(withNamedPose: true))
        state = step(state, .camera(.pose("peace")), at: 102).0
        state = step(state, .camera(.image(view, 1, "image-peace", image)), at: 102).0
        let (_, before) = step(state, .camera(.shutter), at: 102)
        try #require(capture(in: before)?.layers.map(\.picture.pictureId) == ["peace"])

        state = step(state, .streamMessage(1, .camera(try material(generation: 2, first: "three"))), at: 103).0
        state = step(state, .camera(.image(view, 1, "image-three", image)), at: 103).0
        let (_, after) = step(state, .camera(.shutter), at: 104)
        #expect(try #require(capture(in: after)).layers.map(\.picture.pictureId) == ["three"])
    }

    @Test func theViewReplyConfirmsTheClockWithoutReplacingNewerStreamMaterials() throws {
        var state = try openCamera()
        state = step(state, .streamMessage(1, .camera(try material(generation: 2, first: "three"))), at: 101).0
        state = step(state, .camera(.viewReply(1, "connection", view, sentAt: 100, .materials(try material()))), at: 102).0
        state = step(state, .camera(.select("sky")), at: 102).0
        state = step(state, .camera(.image(view, 1, "image-three", image)), at: 102).0
        let (_, effects) = step(state, .camera(.shutter), at: 103)
        #expect(try #require(capture(in: effects)).layers.map(\.picture.pictureId) == ["three"])
    }

    @Test func anExpiredResidentDoesNotAppearInTheShutterSnapshot() throws {
        let state = try readyCamera()
        let (_, effects) = step(state, .camera(.shutter), at: 115)
        let shot = try #require(capture(in: effects))
        #expect(shot.layers.isEmpty)
    }

    @Test func openingFirstRequestsDepth() throws {
        let (_, effects) = step(try connectedRoom(), .camera(.open(room, resident: nil)), at: 100, id: view)
        #expect(effects.contains(.cameraHardware(view, depth: true)))
    }

    @Test func openingUsesRestoredPreferencesWithoutStoringThemAgain() throws {
        let preferences = CameraPreferences(depth: false, groundShadow: false)
        let (restored, effects) = step(try connectedRoom(), .camera(.restorePreferences(preferences)), at: 100)
        #expect(!effects.contains(.storeCameraPreferences(preferences)))
        let (_, opened) = step(restored, .camera(.open(room, resident: nil)), at: 101, id: view)
        #expect(opened.contains(.cameraHardware(view, depth: false)))
    }

    @Test func turningOffDepthStoresTheSettingAndReopensWithoutDepth() throws {
        let state = try readyCamera(support: liveDepth)
        let toggle = try #require(AppProps.camera(state, at: 101)?.depth)
        let (off, effects) = step(state, toggle.action.event, at: 102)
        #expect(effects.contains(.storeCameraPreferences(.init(depth: false))))
        #expect(effects.contains(.cameraHardware(view, depth: false)))
        #expect(AppProps.camera(off, at: 102)?.depth?.action.enabled == false)
        let closed = step(off, .camera(.close), at: 103).0
        let newView = UUID()
        let (_, reopened) = step(closed, .camera(.open(room, resident: nil)), at: 104, id: newView)
        #expect(reopened.contains(.cameraHardware(newView, depth: false)))
    }

    @Test func aCameraWithoutLiDARUsesFlatComposition() throws {
        let state = try readyCamera()
        let props = try #require(AppProps.camera(state, at: 101))
        #expect(props.depth == nil)
        #expect(props.distance == nil)
        #expect(props.groundShadow == nil)
        let (_, effects) = step(state, props.shutter.event, at: 102)
        let layer = try #require(capture(in: effects)?.layers.first)
        #expect(layer.distance == nil)
        #expect(layer.shadow == nil)
    }

    @Test(arguments: [CameraHardwareStatus.ready, .demo(Data())])
    func flippingToFrontPreservesTheBackCameraDepthSetting(_ hardware: CameraHardwareStatus) throws {
        var state = try readyCamera(support: liveDepth)
        state = step(state, .camera(.hardware(view, hardware, liveDepth)), at: 101).0
        let flip = try #require(AppProps.camera(state, at: 101)?.flip)
        let (frontStarting, frontEffects) = step(state, flip.event, at: 102)
        #expect(frontEffects.contains(.cameraHardware(view, facing: .front, depth: false)))
        let front = step(frontStarting, .camera(.hardware(view, hardware, .init(lidar: true, live: false))), at: 103).0
        let props = try #require(AppProps.camera(front, at: 103))
        #expect(props.depth?.on == false)
        #expect(props.depth?.action.enabled == false)
        #expect(props.depth?.hint == "前面カメラでは使えません")
        #expect(props.distance == nil)
        let (_, backEffects) = step(front, .camera(.flip), at: 104)
        #expect(backEffects.contains(.cameraHardware(view, facing: .back, depth: true)))
    }

    @Test func aLiDARStartFailureOffersARetryWithoutRewritingThePreference() throws {
        let opening = try readyCamera()
        let state = step(opening, .camera(.hardware(view, .ready, .init(lidar: true, live: false))), at: 101).0
        let props = try #require(AppProps.camera(state, at: 101))
        let toggle = try #require(props.depth)
        #expect(props.status == "奥行きを使えませんでした。平面で合成します。")
        #expect(props.distance == nil)
        #expect(toggle.on == false)
        #expect(toggle.action.enabled)
        let (retrying, effects) = step(state, toggle.action.event, at: 102)
        #expect(!effects.contains { if case .storeCameraPreferences = $0 { true } else { false } })
        #expect(effects.contains(.cameraHardware(view, depth: true)))
        #expect(AppProps.camera(retrying, at: 102)?.depth?.on == true)
        let ready = step(retrying, .camera(.hardware(view, .ready, liveDepth)), at: 103).0
        #expect(AppProps.camera(ready, at: 103)?.status == "そら · ニット · 新しい絵 2")
    }

    @Test func aFigureStartsAtTwoMetersAndTheSliderClampsToTheSupportedRange() throws {
        let state = try readyCamera(support: liveDepth)
        let distance = try #require(AppProps.camera(state, at: 101)?.distance)
        #expect(distance.name == "そら")
        #expect(distance.display == "2.0 m")
        #expect(distance.accessibilityValue == "2.0 メートル")
        #expect(abs(distance.value.position - 0.602_059_991) < 0.000_001)
        let middle = step(state, distance.changed(position: 0.5), at: 102).0
        let nearest = step(middle, distance.changed(position: -0.5), at: 103).0
        let farthest = step(nearest, distance.changed(position: 1.5), at: 104).0
        #expect(AppProps.camera(middle, at: 102)?.distance?.display == "1.6 m")
        #expect(AppProps.camera(nearest, at: 103)?.distance?.value.meters == 0.5)
        #expect(AppProps.camera(farthest, at: 104)?.distance?.value.meters == 5)
    }

    @Test(arguments: [Double.nan, Double.infinity, -Double.infinity])
    func aNonFiniteDistanceFallsBackToTwoMeters(_ meters: Double) {
        #expect(CameraDistance(meters: meters).meters == 2)
        #expect(CameraDistance(position: meters).meters == 2)
    }

    @Test func movingResizingAndReframingLeaveDepthAlone() throws {
        var state = try readyCamera(material(fullOnly: false), support: liveDepth)
        state = step(state, .camera(.distance("sky", .init(meters: 3.4))), at: 102).0
        let layer = try #require(AppProps.camera(state, at: 102)?.layers.first)
        state = step(state, layer.placed(dragX: 0.1, dragY: 0.1, scale: 1.2), at: 103).0
        #expect(AppProps.camera(state, at: 103)?.distance?.display == "3.4 m")
        state = step(state, .camera(.frame(.knee)), at: 104).0
        #expect(AppProps.camera(state, at: 104)?.distance?.display == "3.4 m")
    }

    @Test func backgroundTapsOnlyMeasureForASelectedFigureWithLiveDepth() throws {
        let flat = try readyCamera()
        let empty = step(try readyCamera(support: liveDepth), .camera(.clear), at: 102).0
        let point = CameraPoint(x: -0.2, y: 1.2)
        for state in [flat, empty] {
            let props = try #require(AppProps.camera(state, at: 102))
            #expect(!props.measuresTaps)
            let (_, effects) = step(state, props.measure(point), at: 102)
            #expect(!effects.contains { if case .measureCameraDepth = $0 { true } else { false } })
        }
        let selected = step(empty, .camera(.select("sky")), at: 103).0
        let props = try #require(AppProps.camera(selected, at: 103))
        #expect(props.measuresTaps)
        let (pending, effects) = step(selected, props.measure(point), at: 104)
        #expect(effects.contains(.measureCameraDepth(view, 1, .init(x: 0, y: 1))))
        #expect(AppProps.camera(pending, at: 104)?.probe?.point == .init(x: 0, y: 1))
        #expect(AppProps.camera(pending, at: 104)?.probe?.display == nil)
    }

    @Test func aPlaceholderCanBeMeasuredButDoesNotGetAnOcclusionLayer() throws {
        var state = try readyCamera(material(additional: ["placeholder"]), support: liveDepth)
        state = step(state, .camera(.select("placeholder")), at: 102).0
        let props = try #require(AppProps.camera(state, at: 102))
        let layer = try #require(props.layers.first { $0.id == "placeholder" })
        #expect(props.distance?.display == "2.0 m")
        #expect(props.measuresTaps)
        #expect(layer.distance == nil)
        #expect(layer.shadow == nil)
    }

    @Test func aReplyAdjustsTheFigureSelectedAtTheTapNotTheCurrentSelection() throws {
        var state = try readyCamera(material(additional: ["moon"]), support: liveDepth)
        state = step(state, .camera(.measure(probePoint)), at: 102).0
        state = step(state, .camera(.select("moon")), at: 102).0
        let (measured, _) = step(state, .camera(.measured(view, 1, .meters(2.4))), at: 103)
        let props = try #require(AppProps.camera(measured, at: 103))
        #expect(props.distance?.display == "2.0 m")
        #expect(props.layers.first { $0.id == "sky" }?.distance?.meters == 2.4)
        #expect(props.probe?.display == "2.4 m")
    }

    @Test(arguments: [CameraDepthReading.meters(0.2), .beyond, .none])
    func aProbeResultDisplaysTheReadingAndAppliesOnlySupportedDistances(_ result: CameraDepthReading) throws {
        let state = try readyCamera(support: liveDepth)
        let pending = step(state, .camera(.measure(probePoint)), at: 102).0
        let measured = step(pending, .camera(.measured(view, 1, result)), at: 103).0
        let props = try #require(AppProps.camera(measured, at: 103))
        let expected: (Double, String) = switch result {
        case .meters: (0.5, "0.2 m")
        case .beyond: (5, "5 m より奥")
        case .none: (2, "距離を測れませんでした")
        }
        #expect(props.distance?.value.meters == expected.0)
        #expect(props.probe?.display == expected.1)
    }

    @Test func repliesFromAnOldTapOrAnotherViewDoNotReplaceTheCurrentProbe() throws {
        let state = try readyCamera(support: liveDepth)
        let first = step(state, .camera(.measure(probePoint)), at: 102).0
        let second = step(first, .camera(.measure(.init(x: 0.5, y: 0.5))), at: 103).0
        let old = step(second, .camera(.measured(view, 1, .beyond)), at: 103).0
        let other = step(old, .camera(.measured(UUID(), 2, .beyond)), at: 103).0
        let props = try #require(AppProps.camera(other, at: 103))
        #expect(props.probe?.number == 2)
        #expect(props.probe?.display == nil)
        #expect(props.distance?.value.meters == 2)
    }

    @Test(arguments: [false, true])
    func theTickDismissesTheProbeAtItsWaitingOrResultDeadline(_ hasResult: Bool) throws {
        var state = try readyCamera(support: liveDepth)
        state = step(state, .camera(.measure(probePoint)), at: 102).0
        if hasResult { state = step(state, .camera(.measured(view, 1, .none)), at: 103).0 }
        let deadline = hasResult ? 104.5 : 104.0
        state = step(state, .camera(.tick), at: deadline - 0.5).0
        #expect(AppProps.camera(state, at: deadline - 0.5)?.probe != nil)
        state = step(state, .camera(.tick), at: deadline).0
        #expect(AppProps.camera(state, at: deadline)?.probe == nil)
        state = step(state, .camera(.measured(view, 1, .beyond)), at: deadline).0
        #expect(AppProps.camera(state, at: deadline)?.distance?.value.meters == 2)
    }

    @Test(arguments: [CameraEvent.clear, .select("sky"), .flip, .depth(false)])
    func removingTheSubjectOrLeavingDepthDismissesItsProbe(_ change: CameraEvent) throws {
        var state = try readyCamera(support: liveDepth)
        state = step(state, .camera(.measure(probePoint)), at: 102).0
        state = step(state, .camera(change), at: 103).0
        #expect(AppProps.camera(state, at: 103)?.probe == nil)
        switch change {
        case .clear, .select: state = step(state, .camera(.select("sky")), at: 103).0
        case .flip:
            state = step(state, .camera(.hardware(view, .ready, .init(lidar: true, live: false))), at: 103).0
            state = step(state, .camera(.flip), at: 103).0
        case .depth:
            state = step(state, .camera(.hardware(view, .ready, .init(lidar: true, live: false))), at: 103).0
            state = step(state, .camera(.depth(true)), at: 103).0
        default: break
        }
        state = step(state, .camera(.hardware(view, .ready, liveDepth)), at: 104).0
        let (pending, effects) = step(state, .camera(.measure(probePoint)), at: 104)
        #expect(effects.contains(.measureCameraDepth(view, 2, probePoint)))
        let stale = step(pending, .camera(.measured(view, 1, .beyond)), at: 104).0
        #expect(AppProps.camera(stale, at: 104)?.distance?.value.meters == 2)
    }

    @Test func aResidentLeavingTheMaterialsDismissesTheirProbe() throws {
        var state = try readyCamera(material(additional: ["moon"]), support: liveDepth)
        state = step(state, .camera(.select("moon")), at: 102).0
        state = step(state, .camera(.measure(probePoint)), at: 102).0
        state = step(state, .streamMessage(1, .camera(try material(generation: 2))), at: 103).0
        #expect(AppProps.camera(state, at: 103)?.probe == nil)
    }

    @Test func losingLiveDepthDismissesTheProbeEvenWithoutSwitchingCameras() throws {
        let state = try readyCamera(support: liveDepth)
        let pending = step(state, .camera(.measure(probePoint)), at: 102).0
        let interrupted = step(pending, .camera(.hardware(view, .ready, .init(lidar: true, live: false))), at: 103).0
        #expect(AppProps.camera(interrupted, at: 103)?.probe == nil)
    }

    @Test func previewAndPhotoDrawFarthestFirstWithStableTiesUntilDepthIsOff() throws {
        var state = try readyCamera(material(additional: ["moon", "star"]), support: liveDepth)
        for id in ["moon", "star"] {
            state = step(state, .camera(.select(id)), at: 102).0
            state = step(state, .camera(.image(view, 1, "image-\(id)-one", image)), at: 102).0
            state = step(state, .camera(.distance(id, .init(meters: 4))), at: 102).0
        }
        let order = ["moon", "star", "sky"]
        #expect(AppProps.camera(state, at: 102)?.layers.map(\.id) == order)
        let (_, effects) = step(state, .camera(.shutter), at: 102)
        #expect(capture(in: effects)?.layers.map(\.picture.agentId) == order)
        let flat = step(state, .camera(.depth(false)), at: 103).0
        #expect(AppProps.camera(flat, at: 103)?.layers.map(\.id) == ["sky", "moon", "star"])
    }

    @Test(arguments: [CameraEvent.moveForward, .moveBackward])
    func depthDisablesBothManualReorderingActions(_ action: CameraEvent) throws {
        var state = try readyCamera(material(additional: ["moon", "star"]), support: liveDepth)
        state = step(state, .camera(.select("moon")), at: 102).0
        state = step(state, .camera(.select("star")), at: 102).0
        state = step(state, .camera(.focus("moon")), at: 102).0
        let props = try #require(AppProps.camera(state, at: 102))
        #expect(props.arrangement.map(\.event) == [.camera(.select("moon"))])
        let moved = step(state, .camera(action), at: 103).0
        #expect(AppProps.camera(moved, at: 103)?.layers.map(\.id) == ["sky", "moon", "star"])
    }

    @Test func theGroundShadowOptionStoresItsPreferenceAndRemovesTheShadow() throws {
        let state = try readyCamera(support: liveDepth)
        let props = try #require(AppProps.camera(state, at: 101))
        let groundShadow = try #require(props.groundShadow)
        try #require(props.layers.first?.shadow != nil)
        #expect(groundShadow.selected)
        let (off, effects) = step(state, groundShadow.action.event, at: 102)
        #expect(effects.contains(.storeCameraPreferences(.init(groundShadow: false))))
        #expect(AppProps.camera(off, at: 102)?.groundShadow?.selected == false)
        #expect(AppProps.camera(off, at: 102)?.layers.first?.shadow == nil)
    }

    @Test(arguments: [CameraFraming.knee, .bust])
    func aCropHasDepthButNoShadowUntilAFullBodyPoseOverridesIt(_ framing: CameraFraming) throws {
        var state = try readyCamera(material(withNamedPose: true, fullOnly: false), support: liveDepth)
        state = step(state, .camera(.frame(framing)), at: 102).0
        state = step(state, .camera(.image(view, 1, "image-one-\(framing.rawValue)", image)), at: 102).0
        let cropped = try #require(AppProps.camera(state, at: 102)?.layers.first)
        #expect(cropped.distance?.meters == 2)
        #expect(cropped.shadow == nil)
        state = step(state, .camera(.pose("peace")), at: 103).0
        state = step(state, .camera(.image(view, 1, "image-peace", image)), at: 103).0
        #expect(AppProps.camera(state, at: 103)?.layers.first?.shadow != nil)
    }

    @Test func aFullOnlyPictureGetsAShadowEvenWhenTheFigureWasFramedAsAKneeCrop() throws {
        var state = try readyCamera(material(fullOnly: false), support: liveDepth)
        state = step(state, .camera(.frame(.knee)), at: 102).0
        state = step(state, .streamMessage(1, .camera(try material(generation: 2))), at: 103).0
        let props = try #require(AppProps.camera(state, at: 103))
        #expect(props.framing.first { $0.action.event == .camera(.frame(.full)) }?.selected == true)
        #expect(props.layers.first?.shadow != nil)
    }

    @Test func theShadowGetsFlatterAcrossTheDistanceRangeWithoutNarrowing() throws {
        let state = try readyCamera(support: liveDepth)
        let near = step(state, .camera(.distance("sky", .init(meters: 0.5))), at: 102).0
        let middle = step(near, .camera(.distance("sky", .init(meters: 2))), at: 102).0
        let far = step(middle, .camera(.distance("sky", .init(meters: 5))), at: 102).0
        let closest = try #require(AppProps.camera(near, at: 102)?.layers.first?.shadow)
        let standard = try #require(AppProps.camera(middle, at: 102)?.layers.first?.shadow)
        let farthest = try #require(AppProps.camera(far, at: 102)?.layers.first?.shadow)
        #expect(closest.rect.height > standard.rect.height)
        #expect(standard.rect.height > farthest.rect.height)
        #expect(closest.rect.width == farthest.rect.width)
    }

    @Test func theShutterFreezesThePreviewLayersDistanceAndShadow() throws {
        let state = try readyCamera(support: liveDepth)
        let placed = step(state, .camera(.distance("sky", .init(meters: 3))), at: 102).0
        let layer = try #require(AppProps.camera(placed, at: 102)?.layers.first)
        let shadow = try #require(layer.shadow)
        let (_, effects) = step(placed, .camera(.shutter), at: 102)
        let photo = try #require(capture(in: effects)?.layers.first)
        #expect(photo.distance == layer.distance)
        #expect(photo.shadow == shadow)
    }

    @Test func visibilityTransitionsOnlyJustBeforeTheOccluderLimit() {
        let distance = CameraDistance(meters: 2)
        #expect(distance.visibility(at: 1.7) == 0)
        #expect(abs(distance.visibility(at: 1.775) - 0.5) < 0.000_001)
        #expect(distance.visibility(at: 1.8) == 1)
    }

    @Test(arguments: [Double.nan, Double.infinity, -1.0, 0.0, 6.0])
    func invalidOrOutOfRangeDepthLeavesTheFigureVisible(_ depth: Double) {
        #expect(CameraDistance(meters: 5).visibility(at: depth) == 1)
    }

    private var liveDepth: CameraDepthSupport { .init(lidar: true, live: true) }
    private var probePoint: CameraPoint { .init(x: 0.25, y: 0.75) }

    private var photo: ComposerImageImport { .image(name: "写真.jpg", data: image, preview: image, longEdge: 800) }

    private func snapshot() throws -> HouseSnapshot {
        try HouseSnapshot.decode(Data(#"{"name":"家","you":{"id":"me","name":"わたし","kind":"person"},"rooms":[{"id":"living","name":"居間","description":"","occupants":[{"id":"me","name":"わたし","kind":"person"},{"id":"sky","name":"そら","kind":"agent","status":{"sleep":{"state":"awake"}}}]},{"id":"kitchen","name":"台所","description":"","occupants":[]}],"away":[],"direct":[],"unread":{"rooms":{},"dms":{},"badge":0}}"#.utf8))
    }

    private func material(generation: Int = 1, first: String = "one", onlyOne: Bool = false, withNamedPose: Bool = false,
        drawing: String = "idle", additional: [String] = [], fullOnly: Bool = true) throws -> HouseCamera {
        let named = withNamedPose ? """
            {"pose":{"id":"peace","name":"ピース"},"full_only":true,"drawing":{"state":"idle"},
             "picture":{"id":"peace","used":false,"full_only":false,"pose":{"id":"peace","name":"ピース"},
                        "images":{"full":{"id":"image-peace","width":200,"height":400}}}}
            """ : ""
        let second = onlyOne ? "" : #",{"id":"two","used":false,"full_only":true,"pose":{"id":"wave","name":"手を振る"},"images":{"full":{"id":"image-two","width":200,"height":400}}}"#
        let crops = fullOnly ? "" : """
            ,"knee":{"id":"image-\(first)-knee","width":200,"height":300},"bust":{"id":"image-\(first)-bust","width":200,"height":200}
            """
        let others = additional.map { id in
            if id == "placeholder" { return #",{"id":"placeholder","name":"よやく","status_valid_until":"2030-01-01T00:00:15Z"}"# }
            return """
                ,{"id":"\(id)","name":"\(id)","status_valid_until":"2030-01-01T00:00:15Z","stand":{
                  "outfit":{"id":"\(id)","name":"コート","changed_at":"2030-01-01T00:00:00Z"},"face":"neutral",
                  "pictures":[{"id":"\(id)-one","used":false,"full_only":true,"pose":{"id":"wave","name":"手を振る"},
                               "images":{"full":{"id":"image-\(id)-one","width":200,"height":400}}}],
                  "named_poses":[],"drawing":{"state":"idle"}}}
                """
        }.joined()
        return try HouseCamera.decode(Data("""
            {"conversation":{"kind":"room","room_id":"living"},"view_id":"\(view.uuidString.lowercased())",
             "generation":\(generation),"checked_at":"2030-01-01T00:00:00Z","valid_until":"2030-01-01T00:00:30Z",
             "residents":[{"id":"sky","name":"そら","status_valid_until":"2030-01-01T00:00:15Z","stand":{
               "outfit":{"id":"\(first)","name":"ニット","changed_at":"2030-01-01T00:00:00Z"},"face":"neutral",
               "pictures":[{"id":"\(first)","used":false,"full_only":\(fullOnly),"pose":{"id":"wave","name":"手を振る"},
                            "images":{"full":{"id":"image-\(first)","width":200,"height":400}\(crops)}}\(second)],
               "named_poses":[\(named)],"drawing":{"state":"\(drawing)"}}}\(others)]}
            """.utf8))
    }

    private func connectedRoom() throws -> AppState {
        var state = step(AppState(), .houseLoaded(house, hasCredential: true), at: 99).0
        state = step(state, .streamMessage(1, .ready(connection: "connection", house: try snapshot())), at: 99).0
        return step(state, .conversationOpened(room), at: 100).0
    }

    private func openCamera(support: CameraDepthSupport = .init(lidar: false, live: false)) throws -> AppState {
        let state = step(try connectedRoom(), .camera(.open(room, resident: nil)), at: 100, id: view).0
        return step(state, .camera(.hardware(view, .ready, support)), at: 100).0
    }

    private func readyCamera(_ materials: HouseCamera? = nil,
        support: CameraDepthSupport = .init(lidar: false, live: false)) throws -> AppState {
        var state = try openCamera(support: support)
        state = step(state, .camera(.viewReply(1, "connection", view, sentAt: 100, .materials(try materials ?? material()))), at: 101).0
        state = step(state, .camera(.select("sky")), at: 101).0
        return step(state, .camera(.image(view, 1, "image-one", image)), at: 101).0
    }

    private func step(_ state: AppState, _ event: AppEvent, at seconds: Double, id: UUID? = nil) -> (AppState, [AppEffect]) {
        AppMediator.reduce(state, event, monotonicNow: seconds, cameraViewID: id)
    }

    private func capture(in effects: [AppEffect]) -> CameraCapture? {
        for case .takeCameraPhoto(let shot) in effects { return shot }
        return nil
    }

    private func shots(in effects: [AppEffect]) -> [[CameraPictureRef]] {
        effects.compactMap { if case .submitCameraShot(let shot, _) = $0 { shot.pictures } else { nil } }
    }
}
