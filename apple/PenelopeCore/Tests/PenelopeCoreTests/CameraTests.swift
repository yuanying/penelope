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
        #expect(saved.camera.session?.layers(at: 103).first?.picture?.id == "two")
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
        let layer = try #require(updated.camera.session?.layers(at: 103).first)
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

    private var photo: ComposerImageImport { .image(name: "写真.jpg", data: image, preview: image, longEdge: 800) }

    private func snapshot() throws -> HouseSnapshot {
        try HouseSnapshot.decode(Data(#"{"name":"家","you":{"id":"me","name":"わたし","kind":"person"},"rooms":[{"id":"living","name":"居間","description":"","occupants":[{"id":"me","name":"わたし","kind":"person"},{"id":"sky","name":"そら","kind":"agent","status":{"sleep":{"state":"awake"}}}]},{"id":"kitchen","name":"台所","description":"","occupants":[]}],"away":[],"direct":[],"unread":{"rooms":{},"dms":{},"badge":0}}"#.utf8))
    }

    private func material(generation: Int = 1, first: String = "one", onlyOne: Bool = false, withNamedPose: Bool = false,
        drawing: String = "idle") throws -> HouseCamera {
        let named = withNamedPose ? """
            {"pose":{"id":"peace","name":"ピース"},"full_only":true,"drawing":{"state":"idle"},
             "picture":{"id":"peace","used":false,"full_only":true,"pose":{"id":"peace","name":"ピース"},
                        "images":{"full":{"id":"image-peace","width":200,"height":400}}}}
            """ : ""
        let second = onlyOne ? "" : #",{"id":"two","used":false,"full_only":true,"pose":{"id":"wave","name":"手を振る"},"images":{"full":{"id":"image-two","width":200,"height":400}}}"#
        return try HouseCamera.decode(Data("""
            {"conversation":{"kind":"room","room_id":"living"},"view_id":"\(view.uuidString.lowercased())",
             "generation":\(generation),"checked_at":"2030-01-01T00:00:00Z","valid_until":"2030-01-01T00:00:30Z",
             "residents":[{"id":"sky","name":"そら","status_valid_until":"2030-01-01T00:00:15Z","stand":{
               "outfit":{"id":"\(first)","name":"ニット","changed_at":"2030-01-01T00:00:00Z"},"face":"neutral",
               "pictures":[{"id":"\(first)","used":false,"full_only":true,"pose":{"id":"wave","name":"手を振る"},"images":{"full":{"id":"image-\(first)","width":200,"height":400}}}\(second)],
               "named_poses":[\(named)],"drawing":{"state":"\(drawing)"}}}]}
            """.utf8))
    }

    private func openCamera() throws -> AppState {
        var state = step(AppState(), .houseLoaded(house, hasCredential: true), at: 99).0
        state = step(state, .streamMessage(1, .ready(connection: "connection", house: try snapshot())), at: 99).0
        state = step(state, .conversationOpened(room), at: 100).0
        state = step(state, .camera(.open(room, resident: nil)), at: 100, id: view).0
        return step(state, .camera(.hardware(view, .ready)), at: 100).0
    }

    private func readyCamera(_ materials: HouseCamera? = nil) throws -> AppState {
        var state = try openCamera()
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
