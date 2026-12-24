import Foundation
import Testing

@testable import PenelopeCore

struct DirectTests {
    private let origin = URL(string: "https://example.com")!
    private let home = try! HouseSnapshot.decode(Data("""
        {"name":"家","you":{"id":"me","name":"ひと","kind":"person"},"rooms":[],
         "away":[{"id":"sun","name":"ひなた","kind":"agent"}],
         "direct":[{"agent_id":"sky","send":"ready","resident":false,"paused":false,"sleeping":false,"connected":true,
                    "agent":{"id":"sky","name":"そら","kind":"agent"}},
                   {"agent_id":"sun","send":"ready","resident":true,"paused":false,"sleeping":false,"connected":true}],
         "unread":{"rooms":{},"dms":{"sky":3,"sun":2},"badge":7}}
        """.utf8))
    private let stop = HouseRequest.residence("sky", .stop, attempt: 1)
    private let deadline = Date(timeIntervalSince1970: 1893456000)

    private func ready() -> AppState {
        let opening = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true)).0
        return AppMediator.reduce(opening, .streamMessage(1, .ready(connection: "phone", house: home))).0
    }

    private func props(_ state: AppState) -> RootProps {
        AppProps.root(state, calendar: .current)
    }

    @Test func detachedAgentsCountTowardTheDMBadgeAndAppearOnlyInTheDirectory() throws {
        let floor = props(ready())
        guard case .floor(let rooms) = floor.screen else { Issue.record("Missing floor"); return }
        #expect(rooms.away.map(\.name) == ["ひなた"])
        let entry = try #require(floor.account?.direct)
        #expect(entry.unread?.text == "5")
        let list = props(AppMediator.reduce(ready(), entry.action.event).0)
        #expect(list.dmList?.detached.map(\.name) == ["そら"])
    }

    @Test func theDMFaceOpensADetachedProfileWithoutRoomActions() throws {
        var updated = home
        updated.direct[0].sleep = .init(state: .awake)
        let state = AppMediator.reduce(ready(), .streamMessage(1, .house(updated))).0
        let dm = AppMediator.reduce(state, .conversationOpened(.dm("sky"))).0
        let open = try #require(props(dm).talk?.directResident?.openProfile)
        let profile = try #require(props(AppMediator.reduce(dm, open.event).0).profile)
        #expect(profile.location == "家を離れている")
        #expect(profile.sleep?.action.enabled == true)
        #expect(profile.move == nil && profile.companion == nil && profile.camera == nil)
    }

    @Test func aDetachedAgentCanBeWokenAtTheTimeInTheDirectSnapshot() throws {
        var updated = home
        updated.direct[0].sleep = .init(state: .asleep, wakeAt: "2030-01-01T08:00:00Z")
        let state = AppMediator.reduce(ready(), .streamMessage(1, .house(updated))).0
        let ref = try #require(updated.direct[0].agent?.ref)
        let open = AppMediator.reduce(state, .profileOpened(ref)).0
        let action = try #require(props(open).profile?.wake?.action)
        #expect(action.enabled)
        #expect(action.event == .wakeRequested(ref, wakeAt: "2030-01-01T08:00:00Z"))
    }

    @Test func tappingADetachedAgentsNotificationOpensTheirWritableDM() {
        let tap = HousePushDestination(scope: .init(origin: origin, recipientID: "me"), conversation: .dm("sky"))
        let state = AppMediator.reduce(ready(), .pushInspected(tap, .tap)).0
        #expect(props(state).talk?.composer?.send.event == .sendMessage(.dm("sky")))
    }

    private func confirmingStop() throws -> AppState {
        let opened = AppMediator.reduce(ready(), .conversationOpened(.dm("sky"))).0
        let action = try #require(props(opened).talk?.residence?.actions.first { $0.label == "停止" })
        return AppMediator.reduce(opened, action.event).0
    }

    @Test func confirmingTwiceOnlySubmitsOneStop() throws {
        let confirming = try confirmingStop()
        let confirm = try #require(props(confirming).talk?.residence?.confirmation?.confirm)
        let (sending, first) = AppMediator.reduce(confirming, confirm.event)
        let request = AppEffect.houseRequest(origin, generation: 1, stop)
        #expect(first.contains(request))
        #expect(!AppMediator.reduce(sending, confirm.event).1.contains(request))
    }

    @Test func aStaleSnapshotInvalidatesTheConfirmation() throws {
        let confirming = try confirmingStop()
        let confirm = try #require(props(confirming).talk?.residence?.confirmation?.confirm)
        var stale = home
        stale.direct[0].connected = false
        let state = AppMediator.reduce(confirming, .streamMessage(1, .house(stale))).0
        #expect(props(state).talk?.residence?.actions.allSatisfy { !$0.enabled } == true)
        #expect(!AppMediator.reduce(state, confirm.event).1.contains(.houseRequest(origin, generation: 1, stop)))
    }

    private func acceptedStop() throws -> AppState {
        let sending = AppMediator.reduce(try confirmingStop(), .residenceConfirmed(1)).0
        let result = stop.decode(status: 202, body: Data(#"{"expires_at":"2030-01-01T00:00:00.000Z"}"#.utf8))
        return AppMediator.reduce(sending, .requestFinished(1, stop, result), wallNow: deadline.addingTimeInterval(-12)).0
    }

    @Test func onlyTheSnapshotConfirmsAPause() throws {
        let accepted = try acceptedStop()
        #expect(props(accepted).talk?.residence?.message == "停止を依頼中")
        #expect(props(accepted).talk?.composer != nil)
        var paused = home
        paused.direct[0].paused = true
        let updated = AppMediator.reduce(accepted, .streamMessage(1, .house(paused))).0
        #expect(props(updated).talk?.residence?.actions.map(\.label) == ["再開する"])
    }

    @Test func anEarlyTimerRearmsThePendingDeadlineAndThenTheReturnHold() throws {
        let waiting = try acceptedStop()
        let (_, beforeExpiry) = AppMediator.reduce(waiting, .residenceTick, wallNow: deadline.addingTimeInterval(-0.1))
        #expect(beforeExpiry.contains(.waitForResidence(until: deadline)))
        let expired = AppMediator.reduce(waiting, .residenceTick, wallNow: deadline).0
        let (_, beforeReturn) = AppMediator.reduce(expired, .residenceTick, wallNow: deadline.addingTimeInterval(4.9))
        #expect(beforeReturn.contains(.waitForResidence(until: deadline.addingTimeInterval(5))))
    }

    @Test func aMissedDeadlineReportsAnUnconfirmedStop() throws {
        let expired = AppMediator.reduce(try acceptedStop(), .residenceTick, wallNow: deadline).0
        #expect(props(expired).talk?.residence?.message?.contains("確認できませんでした") == true)
    }

    @Test func resumingEarlyDoesNotShortenTheFiveSecondReturnHold() throws {
        var paused = home
        paused.direct[0].paused = true
        let stopped = AppMediator.reduce(try acceptedStop(), .streamMessage(1, .house(paused))).0
        let requested = AppMediator.reduce(stopped, .residenceRequested("sky", .resume)).0
        let sending = AppMediator.reduce(requested, .residenceConfirmed(2)).0
        let accepted = AppMediator.reduce(sending, .requestFinished(1, .residence("sky", .resume, attempt: 2),
            .pauseAccepted(expiresAt: deadline.addingTimeInterval(-2)))).0
        let resumed = AppMediator.reduce(accepted, .streamMessage(1, .house(home))).0
        let early = AppMediator.reduce(resumed, .residenceTick, wallNow: deadline.addingTimeInterval(4.9)).0
        let allowed = AppMediator.reduce(early, .residenceTick, wallNow: deadline.addingTimeInterval(5)).0
        #expect(props(early).talk?.residence?.actions.first { $0.label == "家に戻す" }?.enabled == false)
        #expect(props(allowed).talk?.residence?.actions.first { $0.label == "家に戻す" }?.enabled == true)
    }
}
