import Foundation
import Testing

@testable import PenelopeCore

struct ResidentProfileTests {
    private let origin = URL(string: "https://example.com")!
    private let room = ConversationRef.room("living")
    private let sky = """
        {"id":"sky","name":"そら","kind":"agent","connected":true,"expression":"happy",
         "avatar_urls":{"happy":"https://example.com/happy.png","neutral":"https://example.com/neutral.png"},
         "personal_url":"https://example.com/sky",
         "status":{"sleep":{"state":"awake"},"activity":"thinking","mood":"窓辺にいます","sleepiness":21.5}}
        """
    private let me = #"{"id":"me","name":"あおい","kind":"person","connected":true}"#

    @Test func roomFaceOpensTheStatusReturnedByTheHouse() throws {
        let state = try openRoomFace(boot(snapshot(occupant: sky)))
        let profile = try #require(props(state).profileSheet)
        #expect(profile.state == "起きている")
        #expect(profile.activity == "考えています…")
        #expect(profile.mood == "「窓辺にいます」")
        #expect(profile.sleepiness?.text == "22")
        #expect(profile.location == "居間にいる")
    }

    @Test func currentOutfitIsShownEvenWithoutASample() throws {
        let dressed = """
            {"id":"sky","name":"そら","kind":"agent","connected":true,
             "outfit":{"id":"knit","name":"白いニット","changed_at":"2030-01-01T07:15:00Z"},
             "status":{"sleep":{"state":"awake"}}}
            """
        let state = try openRoomFace(boot(snapshot(occupant: dressed)))
        #expect(props(state).profileSheet?.outfit?.name == "白いニット")
    }

    @Test func speechFaceKeepsItsOwnExpressionButOpensTheCurrentPortrait() throws {
        var state = boot(try snapshot(occupant: sky))
        state = AppMediator.reduce(state, .conversationOpened(room)).0
        state = AppMediator.reduce(state, .streamMessage(1, try speech(expression: "neutral"))).0
        let row = try #require(props(state).talk?.timeline.rows.first)
        #expect(row.avatar?.load == .mediaNeeded(.avatar(URL(string: "https://example.com/neutral.png")!)))
        let open = try #require(row.openProfile)
        let profile = try #require(props(AppMediator.reduce(state, open.event).0).profileSheet)
        #expect(profile.avatar?.load == .mediaNeeded(.avatar(URL(string: "https://example.com/happy.png")!)))
    }

    @Test(arguments: ["falling_asleep", "asleep"])
    func aSleepingResidentUsesTheSleepyPortraitAndShowsWakeTime(_ sleepState: String) throws {
        let resident = """
            {"id":"sky","name":"そら","kind":"agent","connected":true,"expression":"happy",
             "avatar_urls":{"sleepy":"https://example.com/sleepy.png","happy":"https://example.com/happy.png"},
             "status":{"sleep":{"state":"\(sleepState)","wake_at":"2030-01-01T07:15:00Z"}}}
            """
        let state = try openRoomFace(boot(snapshot(occupant: resident)))
        let profile = try #require(props(state).profileSheet)
        #expect(profile.avatar?.load == .mediaNeeded(.avatar(URL(string: "https://example.com/sleepy.png")!)))
        #expect(profile.state == (sleepState == "asleep" ? "寝ている・7:15 に起きる" : "寝つく間・7:15 に起きる"))
    }

    @Test(arguments: ["awake", "falling_asleep", "asleep"])
    func wakeIsEnabledOnlyAfterOrganizingMemories(_ sleep: String) throws {
        let profile = try #require(props(wakeProfile(sleep)).profileSheet)
        switch sleep {
        case "awake": #expect(profile.wake == nil)
        case "falling_asleep":
            #expect(profile.wake?.action.enabled == false)
            #expect(profile.wake?.message == "記憶を整理しています")
        default: #expect(profile.wake?.action.enabled == true)
        }
    }

    @Test func aMissingDirectSleepDoesNotOfferWakeFromRoomStatus() throws {
        var home = try snapshot(occupant: wakeResident("asleep"), direct: direct(connected: true))
        home.direct[0].sleep = nil
        let profile = try #require(props(openRoomFace(boot(home))).profileSheet)
        #expect(profile.wake == nil)
    }

    @Test func aNonOwnerCannotSeeWakeEvenWithTheRoomStatus() throws {
        let state = try openRoomFace(boot(snapshot(occupant: wakeResident("asleep"))))
        #expect(props(state).profileSheet?.wake == nil)
    }

    @Test func onlyConfirmingSendsTheDisplayedWakeTime() throws {
        let state = try wakeProfile()
        let action = try #require(props(state).profileSheet?.wake?.action)
        let (confirming, effects) = AppMediator.reduce(state, action.event)
        #expect(effects.isEmpty)
        #expect(props(confirming).profileSheet?.wake?.confirmation?.title == "そらを起こしますか？")
        let (_, request) = try confirmWake(confirming)
        guard case .wake("sky", _, _) = request else {
            Issue.record("Expected a wake request for the profiled resident")
            return
        }
        #expect(try JSONSerialization.jsonObject(with: #require(request.json)) as? [String: String] == ["wake_at": displayedWakeAt])
    }

    @Test func cancellingConfirmationDoesNotSendTheWakeRequest() throws {
        let confirming = try openWakeConfirmation(wakeProfile())
        let dismiss = try #require(props(confirming).profileSheet?.wake?.confirmation?.dismiss)
        let (cancelled, effects) = AppMediator.reduce(confirming, dismiss.event)
        #expect(effects.isEmpty)
        #expect(props(cancelled).profileSheet?.wake?.confirmation == nil)
    }

    @Test func acceptanceWaitsForTheHouseToShowTheResidentAwake() throws {
        let (waiting, _, _) = try acceptedWake()
        #expect(props(waiting).profileSheet?.wake?.message == "起床を待っています…")
        #expect(props(waiting).profileSheet?.wake?.action.enabled == false)
        let home = try snapshot(occupant: wakeResident("awake"), direct: direct(connected: true))
        let awake = AppMediator.reduce(waiting, .streamMessage(1, .house(home))).0
        #expect(props(awake).profileSheet?.state == "起きている")
        #expect(props(awake).profileSheet?.wake == nil)
    }

    @Test func anAcceptanceArrivingAfterAwakeDoesNotStartWaiting() throws {
        let (sending, request) = try confirmWake(openWakeConfirmation(wakeProfile()))
        let home = try snapshot(occupant: wakeResident("awake"), direct: direct(connected: true))
        let awake = AppMediator.reduce(sending, .streamMessage(1, .house(home))).0
        let (afterAcceptance, effects) = AppMediator.reduce(awake, .requestFinished(1, request,
            .wakeAccepted(expiresAt: Date(timeIntervalSince1970: 1_893_481_800))))
        #expect(effects.isEmpty)
        #expect(props(afterAcceptance).profileSheet?.wake == nil)
    }

    @Test func theAcceptedDeadlineShowsAnUnconfirmedWake() throws {
        let (waiting, deadline, effects) = try acceptedWake()
        guard case .waitForWake(let attempt, until: deadline) = try #require(effects.first) else {
            Issue.record("Expected a timer for the deadline returned by the house")
            return
        }
        let expired = AppMediator.reduce(waiting, .wakeExpired(attempt)).0
        #expect(props(expired).profileSheet?.wake?.message == "起床を確認できませんでした。")
        #expect(props(expired).profileSheet?.wake?.action.enabled == true)
    }

    @Test(arguments: ["wake-status-unavailable", "wake-sleep-changed", "deployment-unsupported"])
    func aRefusalShowsTheSameMessageAsTheWeb(_ reason: String) throws {
        let (sending, request) = try confirmWake(openWakeConfirmation(wakeProfile()))
        let refused = AppMediator.reduce(sending, .requestFinished(1, request, .failed(status: 409, reason: reason))).0
        #expect(props(refused).profileSheet?.wake?.message == (reason == "deployment-unsupported"
            ? "このエージェントの配置は、家から起こす操作に対応していません。"
            : "起こせませんでした。相手の状態を確認してください。"))
    }

    @Test func losingTheHouseConnectionDismissesConfirmationWithoutReopeningIt() throws {
        let confirming = try openWakeConfirmation(wakeProfile())
        let confirm = try #require(props(confirming).profileSheet?.wake?.confirmation?.confirm)
        let offline = AppMediator.reduce(confirming, .connectionEnded(1, .failed)).0
        #expect(props(offline).profileSheet?.wake?.confirmation == nil)
        let home = try snapshot(occupant: wakeResident("asleep"), direct: direct(connected: true))
        let reconnected = AppMediator.reduce(offline, .streamMessage(2, .ready(connection: "new", house: home))).0
        #expect(props(reconnected).profileSheet?.wake?.confirmation == nil)
        #expect(AppMediator.reduce(reconnected, confirm.event).1.isEmpty)
    }

    @Test func aChangedWakeTimeRequiresAnotherConfirmation() throws {
        let confirming = try openWakeConfirmation(wakeProfile())
        let confirm = try #require(props(confirming).profileSheet?.wake?.confirmation?.confirm)
        let resident = wakeResident("asleep", wakeAt: "2030-01-01T08:00:00Z")
        let home = try snapshot(occupant: resident, direct: direct(connected: true))
        let updated = AppMediator.reduce(confirming, .streamMessage(1, .house(home))).0
        #expect(props(updated).profileSheet?.wake?.confirmation == nil)
        #expect(AppMediator.reduce(updated, confirm.event).1.isEmpty)
    }

    @Test(arguments: ["neutral.png", "single.png", nil] as [String?])
    func aMissingExpressionFallsBackToTheDefaultFaceThenInitial(_ fallback: String?) throws {
        let images = switch fallback {
        case "neutral.png": #", "avatar_urls":{"neutral":"https://example.com/neutral.png"}, "avatar_url":"https://example.com/single.png""#
        case "single.png": #", "avatar_url":"https://example.com/single.png""#
        default: ""
        }
        let resident = """
            {"id":"sky","name":"そら","kind":"agent","connected":true,"expression":"happy"\(images)}
            """
        let profile = try #require(props(openRoomFace(boot(snapshot(occupant: resident)))).profileSheet)
        let expected = fallback.map { AppEvent.mediaNeeded(.avatar(URL(string: "https://example.com/\($0)")!)) }
        #expect(profile.avatar?.load == expected)
        #expect(profile.initial == "そ")
    }

    @Test func anOwnerSeesTheAwayStatusInTheProfile() throws {
        let state = try openAwayFace(boot(snapshot(away: sky, direct: direct(connected: true))))
        let profile = try #require(props(state).profileSheet)
        #expect(profile.mood == "「窓辺にいます」")
        #expect(profile.location == "出かけている")
    }

    @Test func anAwayStatusIsNotShownOnTheFloor() throws {
        let state = boot(try snapshot(away: sky, direct: direct(connected: true)))
        let row = try #require(floor(state).away.first)
        #expect(row.presence == nil && row.sleep == nil)
    }

    @Test func aNonOwnerSeesNoAwayStatus() throws {
        let profile = try #require(props(openAwayFace(boot(snapshot(away: sky)))).profileSheet)
        #expect(profile.state == nil && profile.activity == nil && profile.mood == nil && profile.sleepiness == nil)
    }

    @Test func disconnectedAwayProfileDoesNotReconstructStatusFromDirectAvailability() throws {
        let resident = #"{"id":"sky","name":"そら","kind":"agent"}"#
        let state = try openAwayFace(boot(snapshot(away: resident, direct: direct(connected: false))))
        let profile = try #require(props(state).profileSheet)
        #expect(profile.state == "接続が切れている")
        #expect(profile.activity == nil && profile.mood == nil && profile.sleepiness == nil)
    }

    @Test func aNewSnapshotReplacesStaleDetailsInAnOpenProfile() throws {
        let state = try openRoomFace(boot(snapshot(occupant: sky)))
        let disconnected = #"{"id":"sky","name":"そら","kind":"agent","connected":false,"status":null}"#
        let updated = AppMediator.reduce(state, .streamMessage(1, .house(try snapshot(occupant: disconnected)))).0
        let profile = try #require(props(updated).profileSheet)
        #expect(profile.state == "接続が切れている")
        #expect(profile.activity == nil && profile.mood == nil && profile.sleepiness == nil)
    }

    @Test func aRemovedResidentClosesItsProfileEvenIfItReturnsLater() throws {
        let home = try snapshot(occupant: sky)
        let opened = try openRoomFace(boot(home))
        let removed = AppMediator.reduce(opened, .streamMessage(1, .house(try snapshot()))).0
        #expect(props(removed).profileSheet == nil)
        let restored = AppMediator.reduce(removed, .streamMessage(1, .house(home))).0
        #expect(props(restored).profileSheet == nil)
    }

    @Test(arguments: [true, false])
    func aPersonHasOnlyNameFaceAndScreenPresence(_ connected: Bool) throws {
        let person = #"{"id":"guest","name":"ひなた","kind":"person","connected":\#(connected)}"#
        let profile = try #require(props(openRoomFace(boot(snapshot(occupant: person)))).profileSheet)
        #expect(profile.name == "ひなた")
        #expect(profile.state == (connected ? "画面を開いている" : "つながっていない"))
        #expect(profile.location == nil && profile.direct == nil && profile.personalPage == nil)
        #expect(profile.activity == nil && profile.mood == nil && profile.sleepiness == nil)
    }

    @Test func theOwnersFaceOpensTheMeTabEvenWithoutLocationSharingOrStatus() throws {
        let state = boot(try snapshot())
        let face = try #require(floor(state).rooms[0].residents[0].openProfile)
        let opened = props(AppMediator.reduce(state, face.event).0)
        #expect(opened.tabs?.selected == .me)
        #expect(opened.tabs?.me.name == "あおい")
    }

    @Test func theRosterFaceOpensAndClosesWithoutClosingTheRoster() throws {
        var state = boot(try snapshot(occupant: sky))
        state = AppMediator.reduce(state, .conversationOpened(room)).0
        state = AppMediator.reduce(state, .roomResidents(true)).0
        let action = try #require(props(state).talk?.roster?.residents.last?.openProfile)
        state = AppMediator.reduce(state, action.event).0
        let close = try #require(props(state).profileSheet?.close)
        let closed = AppMediator.reduce(state, close.event).0
        #expect(props(closed).profileSheet == nil)
        #expect(props(closed).talk?.roster != nil)
    }

    @Test func directActionClosesTheProfileAndOpensTheConversation() throws {
        let state = try openAwayFace(boot(snapshot(away: sky, direct: direct(connected: true))))
        let action = try #require(props(state).profileSheet?.direct?.action)
        let opened = AppMediator.reduce(state, action.event).0
        #expect(props(opened).talk?.id == "dm:sky")
        #expect(props(opened).profileSheet == nil)
    }

    @Test func theProfileDoesNotMarkCoveredConversationRowsRead() throws {
        var state = boot(try snapshot(occupant: sky))
        state = AppMediator.reduce(state, .conversationOpened(room)).0
        guard case .conversation(let row) = try speech() else { Issue.record("Expected speech"); return }
        state = AppMediator.reduce(state, .requestFinished(1, .history(room, before: nil),
            .history(.init(events: [row], before: nil)))).0
        let open = try #require(props(state).talk?.timeline.rows.first?.openProfile)
        state = AppMediator.reduce(state, open.event).0
        let (covered, effects) = AppMediator.reduce(state, .rowsVisible(room, [row.id]))
        let read = AppEffect.houseRequest(origin, generation: 1, .read(room, through: row.id))
        #expect(!effects.contains(read))
        let close = try #require(props(covered).profileSheet?.close)
        #expect(AppMediator.reduce(covered, close.event).1.contains(read))
    }

    private let displayedWakeAt = "2030-01-01T16:15:00+09:00"

    private func wakeResident(_ sleep: String, wakeAt: String? = nil) -> String {
        sky.replacingOccurrences(of: #""state":"awake""#,
            with: #""state":"\#(sleep)","wake_at":"\#(wakeAt ?? displayedWakeAt)""#)
    }

    private func wakeProfile(_ sleep: String = "asleep") throws -> AppState {
        try openRoomFace(boot(snapshot(occupant: wakeResident(sleep), direct: direct(connected: true))))
    }

    private func openWakeConfirmation(_ state: AppState) throws -> AppState {
        let action = try #require(props(state).profileSheet?.wake?.action)
        return AppMediator.reduce(state, action.event).0
    }

    private func confirmWake(_ state: AppState) throws -> (AppState, HouseRequest) {
        let confirm = try #require(props(state).profileSheet?.wake?.confirmation?.confirm)
        let (sending, effects) = AppMediator.reduce(state, confirm.event)
        guard case .houseRequest(origin, generation: 1, let request) = try #require(effects.first) else {
            throw WakeTestError.missingRequest
        }
        return (sending, request)
    }

    private func acceptedWake() throws -> (AppState, Date, [AppEffect]) {
        let (sending, request) = try confirmWake(openWakeConfirmation(wakeProfile()))
        let response = try HouseDeadline.decode(Data(#"{"expires_at":"2030-01-01T07:10:00.250Z"}"#.utf8))
        let (waiting, effects) = AppMediator.reduce(sending, .requestFinished(1, request, .wakeAccepted(expiresAt: response.expiresAt)))
        return (waiting, Date(timeIntervalSince1970: 1_893_481_800.25), effects)
    }

    private enum WakeTestError: Error { case missingRequest }

    private func snapshot(occupant: String? = nil, away: String? = nil, direct: String? = nil) throws -> HouseSnapshot {
        let occupants = ([me] + [occupant].compactMap { $0 }).joined(separator: ",")
        var home = try HouseSnapshot.decode(Data("""
            {"name":"家","you":\(me),"rooms":[{"id":"living","name":"居間","description":"","occupants":[\(occupants)]}],
             "away":[\(away ?? "")],"direct":[\(direct ?? "")],"unread":{"rooms":{},"dms":{"sky":2},"badge":0}}
            """.utf8))
        if home.direct.first?.connected == true {
            let resident = home.away.first ?? home.rooms[0].occupants.last
            let sleep = try #require(resident?.status?.sleep)
            home.direct[0].sleep = sleep
            home.direct[0].sleeping = sleep.state != .awake
        }
        return home
    }

    private func direct(connected: Bool) -> String {
        #"{"agent_id":"sky","resident":true,"paused":false,"send":"ready","connected":\#(connected),"sleeping":false,"activity":"thinking"}"#
    }

    private func speech(expression: String = "happy") throws -> HouseStreamMessage {
        try #require(HouseStreamMessage.decode(.init(event: "room", data: """
            {"id":"one","seq":1,"kind":"speech","room":{"id":"living"},"actor":{"id":"sky","name":"そら","kind":"agent"},
             "text":"おはよう","expression":"\(expression)","occurred_at":"2030-01-01T08:04:00Z"}
            """)))
    }

    private func boot(_ home: HouseSnapshot) -> AppState {
        var state = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true)).0
        state = AppMediator.reduce(state, .sceneActive(true)).0
        return AppMediator.reduce(state, .streamMessage(1, .ready(connection: "tab", house: home))).0
    }

    private func props(_ state: AppState) -> RootProps {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        return AppProps.root(state, calendar: calendar)
    }

    private func floor(_ state: AppState) throws -> FloorProps {
        let floor: FloorProps? = switch props(state).screen {
        case .floor(let floor): floor
        default: nil
        }
        return try #require(floor)
    }

    private func openRoomFace(_ state: AppState) throws -> AppState {
        let action = try #require(floor(state).rooms[0].residents.last?.openProfile)
        return AppMediator.reduce(state, action.event).0
    }

    private func openAwayFace(_ state: AppState) throws -> AppState {
        let action = try #require(floor(state).away.first?.openProfile)
        return AppMediator.reduce(state, action.event).0
    }
}
