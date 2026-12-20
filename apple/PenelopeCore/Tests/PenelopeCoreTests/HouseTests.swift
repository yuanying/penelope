import Foundation
import Testing

@testable import PenelopeCore

struct HouseTests {
    private let origin = URL(string: "https://example.com")!
    private let calendar = Calendar(identifier: .gregorian)
    private let json = """
        {"name":"作りものの家","you":{"id":"me","name":"ひと","kind":"person"},"rooms":[
          {"id":"living","name":"居間","description":"","capacity":null,"occupants":[
            {"id":"me","name":"ひと","kind":"person","connected":true},
            {"id":"moon","name":"つき","kind":"agent","connected":true,"status":{
              "sleep":{"state":"asleep","wake_at":"2030-01-01T08:30:00.000Z"}}}],"last_speech":null}],
          "away":[{"id":"sun","name":"ひ","kind":"agent"}],
          "direct":[{"agent_id":"sun","resident":true,"paused":false,"send":"ready","sleeping":false,"connected":true}],
          "unread":{"rooms":{"living":3},"dms":{"sun":2},"badge":2}}
        """

    @Test func anHTTPAddressExplainsWhyAppLoginIsUnavailable() {
        let (setup, _) = AppMediator.reduce(AppState(), .houseLoaded(nil, hasCredential: false))
        let (draft, _) = AppMediator.reduce(setup, .addressChanged("http://example.com"))
        let (state, effects) = AppMediator.reduce(draft, .addressSubmitted)
        #expect(effects.isEmpty)
        #expect(AppProps.root(state, calendar: calendar).settings.problem == "アプリのログインには HTTPS の家が必要です。")
    }

    @Test func aHealthyBackendIsNotMistakenForAHouse() {
        let health = Data(#"{"ok":true}"#.utf8)
        let start = Data(#"{"error":"no such path"}"#.utf8)
        #expect(HouseProbe.isHealthy(status: 200, body: health))
        #expect(HouseProbe.loginAvailability(status: 404, body: start) == .notHouse)
    }

    @Test func aValidatedHouseIsSavedBeforeLogin() {
        let (setup, _) = AppMediator.reduce(AppState(), .houseLoaded(nil, hasCredential: false))
        let (draft, _) = AppMediator.reduce(setup, .addressChanged("example.com/"))
        let (checking, _) = AppMediator.reduce(draft, .addressSubmitted)
        let (state, effects) = AppMediator.reduce(checking, .houseChecked(origin, .available))
        #expect(effects == [.saveHouse(origin)])
        guard case .login(let login) = AppProps.root(state, calendar: calendar).screen else {
            Issue.record("Expected the sign-in screen")
            return
        }
        #expect(login.signIn.enabled)
    }

    @Test func anAppCallbackReportsTheHousesRefusal() {
        let callback = URL(string: "penelope://auth?error=account-not-allowed")!
        #expect(AppLogin.callback(from: callback) == .refused("account-not-allowed"))
    }

    @Test func aNewHouseSnapshotReplacesTheRoomsUnreadBadge() throws {
        let ready = try #require(HouseStreamMessage.decode(.init(event: "ready", data: "{\"connection\":\"tab\",\"house\":\(json)}")))
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (online, _) = AppMediator.reduce(opening, .streamMessage(1, ready))
        guard case .floor(let initial) = AppProps.root(online, calendar: calendar).screen else {
            Issue.record("Expected the floor")
            return
        }
        #expect(initial.dock?.unread?.text == "3")
        let updated = try #require(HouseStreamMessage.decode(.init(event: "house", data: json.replacingOccurrences(of: #""living":3"#, with: #""living":0"#))))
        let (state, _) = AppMediator.reduce(online, .streamMessage(1, updated))
        guard case .floor(let floor) = AppProps.root(state, calendar: calendar).screen else {
            Issue.record("Expected the floor")
            return
        }
        #expect(floor.dock?.unread == nil)
    }

    @Test func aResidentWidgetEntersTheResidentsRoom() throws {
        var snapshot = try HouseSnapshot.decode(Data(json.utf8))
        snapshot.rooms[0].occupants.removeAll { $0.id == snapshot.you.id }
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (online, _) = AppMediator.reduce(opening, .streamMessage(1, .ready(connection: "tab", house: snapshot)))
        let (_, effects) = AppMediator.reduce(online, .residentWidgetOpened("moon"))
        #expect(effects.contains(.houseRequest(origin, generation: 1, .enter("living", connection: "tab"))))
    }

    @Test func anAwayResidentsWidgetOpensDirectConversation() throws {
        let snapshot = try HouseSnapshot.decode(Data(json.utf8))
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (floor, _) = AppMediator.reduce(opening, .houseFetched(1, snapshot))
        let (state, _) = AppMediator.reduce(floor, .residentWidgetOpened("sun"))
        #expect(AppProps.root(state, calendar: calendar).talk?.title == "ひ")
    }

    @Test func aWidgetForARemovedResidentReturnsToTheFloor() throws {
        let snapshot = try HouseSnapshot.decode(Data(json.utf8))
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (floor, _) = AppMediator.reduce(opening, .houseFetched(1, snapshot))
        let (talking, _) = AppMediator.reduce(floor, .conversationOpened(.room("living")))
        let (state, _) = AppMediator.reduce(talking, .residentWidgetOpened("removed"))
        #expect(AppProps.root(state, calendar: calendar).talk == nil)
    }

    @Test func aResidentWidgetTapBeforeTheSnapshotOpensWhenItArrives() throws {
        let snapshot = try HouseSnapshot.decode(Data(json.utf8))
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (waiting, _) = AppMediator.reduce(opening, .residentWidgetOpened("sun"))
        #expect(AppProps.root(waiting, calendar: calendar).talk == nil)
        let (state, _) = AppMediator.reduce(waiting, .houseFetched(1, snapshot))
        #expect(AppProps.root(state, calendar: calendar).talk?.title == "ひ")
    }

    @Test func aRoomWidgetTappedWhileBackgroundedUsesTheNewLocation() throws {
        var snapshot = try HouseSnapshot.decode(Data(json.utf8))
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (online, _) = AppMediator.reduce(opening, .streamMessage(1, .ready(connection: "old", house: snapshot)))
        let (background, _) = AppMediator.reduce(online, .movedToBackground)
        let (waiting, _) = AppMediator.reduce(background, .residentWidgetOpened("sun"))
        let (active, _) = AppMediator.reduce(waiting, .becameActive)
        snapshot.rooms[0].occupants = snapshot.away
        snapshot.away = []
        let (fetched, _) = AppMediator.reduce(active, .houseFetched(2, snapshot))
        let (_, effects) = AppMediator.reduce(fetched, .streamMessage(2, .ready(connection: "new", house: snapshot)))
        #expect(effects.contains(.houseRequest(origin, generation: 2, .enter("living", connection: "new"))))
    }

    @Test func openingAConversationCancelsAWidgetWaitingToEnterARoom() throws {
        var snapshot = try HouseSnapshot.decode(Data(json.utf8))
        snapshot.rooms[0].occupants.removeAll { $0.id == snapshot.you.id }
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (waiting, _) = AppMediator.reduce(opening, .residentWidgetOpened("moon"))
        let (floor, _) = AppMediator.reduce(waiting, .houseFetched(1, snapshot))
        let (talking, _) = AppMediator.reduce(floor, .conversationOpened(.dm("sun")))
        let (_, effects) = AppMediator.reduce(talking, .streamMessage(1, .ready(connection: "tab", house: snapshot)))
        #expect(!effects.contains(.houseRequest(origin, generation: 1, .enter("living", connection: "tab"))))
    }

    @Test(arguments: [nil, "https://example.com"] as [String?])
    func aResidentWidgetDoesNotInterruptSetupOrLogin(_ address: String?) {
        let (initial, _) = AppMediator.reduce(AppState(), .houseLoaded(address.flatMap { URL(string: $0) }, hasCredential: false))
        let (state, _) = AppMediator.reduce(initial, .residentWidgetOpened("sun"))
        let propsAreUnchanged = AppProps.root(state, calendar: calendar) == AppProps.root(initial, calendar: calendar)
        #expect(propsAreUnchanged)
    }

    @Test func aLateEventFromAClosedStreamCannotReplaceTheFloor() throws {
        let snapshot = try HouseSnapshot.decode(Data(json.utf8))
        var stale = snapshot
        stale.name = "古い家"
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (background, _) = AppMediator.reduce(opening, .movedToBackground)
        let (active, _) = AppMediator.reduce(background, .becameActive)
        let (online, _) = AppMediator.reduce(active, .streamMessage(2, .ready(connection: "new", house: snapshot)))
        let (state, _) = AppMediator.reduce(online, .streamMessage(1, .house(stale)))
        guard case .floor(let floor) = AppProps.root(state, calendar: calendar).screen else {
            Issue.record("Expected the floor")
            return
        }
        #expect(floor.name == snapshot.name)
    }

    @Test func repeatedConnectionFailuresWaitLongerBetweenAttempts() {
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (first, retry) = AppMediator.reduce(opening, .connectionEnded(1, .failed))
        let (_, nextRetry) = AppMediator.reduce(first, .connectionEnded(2, .failed))
        #expect(retry == [.connect(origin, generation: 2, after: 2)])
        #expect(nextRetry == [.connect(origin, generation: 3, after: 5)])
    }

    @Test func returningToTheForegroundDoesNotShowADisconnectionWarning() {
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (background, _) = AppMediator.reduce(opening, .movedToBackground)
        let (active, _) = AppMediator.reduce(background, .becameActive)
        guard case .floor(let floor) = AppProps.root(active, calendar: calendar).screen else {
            Issue.record("Expected the floor")
            return
        }
        #expect(floor.notice == nil)
    }

    @Test func anUnauthorizedStreamRequestsLoginInsteadOfRetrying() {
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (state, stop) = AppMediator.reduce(opening, .connectionEnded(1, .unauthorized))
        #expect(stop == [.closeConnection, .invalidatePush])
        guard case .login(let login) = AppProps.root(state, calendar: calendar).screen else {
            Issue.record("Expected the sign-in screen")
            return
        }
        #expect(login.problem == "端末の資格が無効です。ログインし直してください。")
    }

    @Test func anUnconfirmedRevocationPointsToTheWebDeviceList() {
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (confirming, _) = AppMediator.reduce(opening, .removeRequested)
        let (removing, effects) = AppMediator.reduce(confirming, .removeConfirmed)
        #expect(effects == [.closeConnection, .invalidatePush, .forgetHouse(origin)])
        let (state, followUp) = AppMediator.reduce(removing, .houseForgotten(.revocationUnconfirmed))
        #expect(followUp == [.saveHouse(nil)])
        #expect(AppProps.root(state, calendar: calendar).alert?.message.contains("Web の「端末」") == true)
    }
}
