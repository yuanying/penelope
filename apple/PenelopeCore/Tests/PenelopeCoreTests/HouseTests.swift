import Foundation
import Testing

@testable import PenelopeCore

struct HouseTests {
    private let origin = URL(string: "https://example.com")!

    @Test func anHTTPAddressExplainsWhyAppLoginIsUnavailable() {
        let (setup, _) = AppMediator.reduce(AppState(), .houseLoaded(nil, hasCredential: false))
        let (draft, _) = AppMediator.reduce(setup, .addressChanged("http://example.com"))
        let (state, effects) = AppMediator.reduce(draft, .addressSubmitted)
        #expect(effects.isEmpty)
        #expect(AppProps.root(state).settings.problem == "アプリのログインには HTTPS の家が必要です。")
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
        guard case .login(let login) = AppProps.root(state).screen else {
            Issue.record("Expected the sign-in screen")
            return
        }
        #expect(login.signIn.enabled)
    }

    @Test func anAppCallbackReportsTheHousesRefusal() {
        let callback = URL(string: "penelope://auth?error=account-not-allowed")!
        #expect(AppLogin.callback(from: callback) == .refused("account-not-allowed"))
    }

    @Test func theHousesReadyAndLaterSnapshotReplaceTheFloorAndUnread() throws {
        let json = """
            {"name":"作りものの家","you":{"id":"me","name":"ひと","kind":"person"},"rooms":[
              {"id":"living","name":"居間","description":"","capacity":null,"occupants":[
                {"id":"me","name":"ひと","kind":"person","connected":true},
                {"id":"moon","name":"つき","kind":"agent","connected":true,"status":{
                  "sleep":{"state":"asleep","wake_at":"2030-01-01T08:30:00.000Z"}}}],"last_speech":null}],
              "away":[{"id":"sun","name":"ひ","kind":"agent"}],
              "direct":[{"agent_id":"sun","send":"ready","sleeping":false,"connected":true}],
              "unread":{"rooms":{"living":3},"dms":{"sun":2},"badge":2}}
            """
        let ready = try #require(HouseStreamMessage.decode(.init(event: "ready", data: "{\"connection\":\"tab\",\"house\":\(json)}")))
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (online, _) = AppMediator.reduce(opening, .streamMessage(1, ready))
        let updated = try #require(HouseStreamMessage.decode(.init(event: "house", data: json.replacingOccurrences(of: #""living":3"#, with: #""living":0"#))))
        let (state, _) = AppMediator.reduce(online, .streamMessage(1, updated))
        guard case .floor(let floor) = AppProps.root(state).screen else {
            Issue.record("Expected the floor")
            return
        }
        #expect(floor.dock?.room == "居間")
        #expect(floor.dock?.unread == nil)
        #expect(floor.rooms.first?.residents.last?.sleep != nil)
        #expect(floor.away.first?.direct?.unread?.text == "2")
    }

    @Test func aLostStreamIsRetriedAfterAPause() {
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (_, retry) = AppMediator.reduce(opening, .connectionEnded(1, .failed))
        #expect(retry == [.connect(origin, generation: 2, after: 2)])
    }

    @Test func anUnauthorizedStreamRequestsLoginInsteadOfRetrying() {
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (state, stop) = AppMediator.reduce(opening, .connectionEnded(1, .unauthorized))
        #expect(stop == [.closeConnection])
        guard case .login(let login) = AppProps.root(state).screen else {
            Issue.record("Expected the sign-in screen")
            return
        }
        #expect(login.problem == "端末の資格が無効です。ログインし直してください。")
    }

    @Test func anUnconfirmedRevocationPointsToTheWebDeviceList() {
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (confirming, _) = AppMediator.reduce(opening, .removeRequested)
        let (removing, effects) = AppMediator.reduce(confirming, .removeConfirmed)
        #expect(effects == [.closeConnection, .forgetHouse(origin)])
        let (state, followUp) = AppMediator.reduce(removing, .houseForgotten(.revocationUnconfirmed))
        #expect(followUp == [.saveHouse(nil)])
        #expect(AppProps.root(state).alert?.message.contains("Web の「端末」") == true)
    }
}
