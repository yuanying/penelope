import Foundation
import Testing

@testable import PenelopeCore

struct OwnerControlTests {
    private let origin = URL(string: "https://example.com")!
    private let now = Date(timeIntervalSince1970: 1_893_456_000)
    private let home = try! HouseSnapshot.decode(Data("""
        {"name":"家","you":{"id":"me","name":"ひと","kind":"person"},"away":[],
         "rooms":[{"id":"hall","name":"居間","description":"","occupants":[
                   {"id":"sky","name":"そら","kind":"agent","connected":true,"status":{"sleep":{"state":"awake"}}}]},
                  {"id":"den","name":"書斎","description":"","occupants":[]},
                  {"id":"bath","name":"風呂","description":"","capacity":1,"occupants":[{"id":"me","name":"ひと","kind":"person"}]}],
         "direct":[{"agent_id":"sky","resident":true,"paused":false,"send":"ready","connected":true,"sleeping":false,"sleep":{"state":"awake"}}],
         "unread":{"rooms":{},"dms":{},"badge":0}}
        """.utf8))

    private func opened() -> AppState {
        let start = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true)).0
        let ready = AppMediator.reduce(start, .streamMessage(1, .ready(connection: "tab", house: home))).0
        return AppMediator.reduce(ready, .profileOpened(home.rooms[0].occupants[0].ref)).0
    }

    private func profile(_ state: AppState) throws -> ResidentProfileProps {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        return try #require(AppProps.root(state, calendar: calendar, now: now).profileSheet)
    }

    @Test func onlyOtherRoomsAppearAndFullRoomsCannotBeChosen() throws {
        let choosing = AppMediator.reduce(opened(), .moveOpened("sky")).0
        let choices = try #require(profile(choosing).move?.rooms)
        #expect(choices.map(\.label) == ["書斎", "風呂（満員）"])
        #expect(!choices[1].enabled)
        let tapped = AppMediator.reduce(choosing, choices[1].event).0
        #expect(try profile(tapped).move?.confirmation == nil)
    }

    @Test func onlyTheFirstConfirmationMovesTheAgent() throws {
        let state = opened()
        let open = try #require(profile(state).move?.action)
        let (choosing, effects) = AppMediator.reduce(state, open.event)
        #expect(effects.isEmpty)
        let room = try #require(profile(choosing).move?.rooms?.first)
        let (selected, choosingEffects) = AppMediator.reduce(choosing, room.event)
        #expect(choosingEffects.isEmpty)
        let confirm = try #require(profile(selected).move?.confirmation?.confirm)
        let (sending, sent) = AppMediator.reduce(selected, confirm.event)
        #expect(sent == [.houseRequest(origin, generation: 1, .move("sky", room: "den", attempt: 1))])
        #expect(AppMediator.reduce(sending, confirm.event).1.isEmpty)
    }

    private func selectedRoom() -> AppState {
        let choosing = AppMediator.reduce(opened(), .moveOpened("sky")).0
        return AppMediator.reduce(choosing, .moveSelected(1, room: "den")).0
    }

    @Test(arguments: [true, false])
    func aDestinationThatIsNoLongerAvailableDismissesConfirmation(arrived: Bool) throws {
        var changed = home
        if arrived {
            let agent = changed.rooms[0].occupants.removeFirst()
            changed.rooms[1].occupants.append(agent)
        } else { changed.rooms.remove(at: 1) }
        let updated = AppMediator.reduce(selectedRoom(), .streamMessage(1, .house(changed))).0
        let move = try #require(profile(updated).move)
        #expect(move.confirmation == nil)
        #expect(move.message == (arrived ? "そらはもう「書斎」にいます。" : "「書斎」へは移せなくなりました。"))
        #expect(AppMediator.reduce(updated, .moveConfirmed(1)).1.isEmpty)
    }

    @Test func theHouseDecidesCapacityAfterSelection() throws {
        var full = home
        full.rooms[1].capacity = 1
        full.rooms[1].occupants = [home.you]
        let updated = AppMediator.reduce(selectedRoom(), .streamMessage(1, .house(full))).0
        let confirm = try #require(profile(updated).move?.confirmation?.confirm)
        let request = HouseRequest.move("sky", room: "den", attempt: 1)
        let (sending, effects) = AppMediator.reduce(updated, confirm.event)
        #expect(effects == [.houseRequest(origin, generation: 1, request)])
        let done = AppMediator.reduce(sending, .requestFinished(1, request, request.decode(status: 204, body: Data()))).0
        #expect(try profile(done).move?.busy == false)
        #expect(try profile(done).move?.message == nil)
    }

    @Test func aMoveRefusalIsDifferentFromAnUnknownOutcome() throws {
        let sending = AppMediator.reduce(selectedRoom(), .moveConfirmed(1)).0
        let request = HouseRequest.move("sky", room: "den", attempt: 1)
        for (status, reason, message) in [
            (409, "room is full", "書斎は満員で入れませんでした。"),
            (403, "room access denied", "そらは「書斎」に入る許可がありません。"),
            (404, "not found", "そらを移せませんでした。"),
            (503, "unavailable", "移動を確認できませんでした。そらの居場所を確かめてください。"),
        ] {
            let result = request.decode(status: status, body: Data(#"{"error":"\#(reason)"}"#.utf8))
            let state = AppMediator.reduce(sending, .requestFinished(1, request, result)).0
            #expect(try profile(state).move?.message == message)
        }
    }

    private func confirmingSleep() -> AppState {
        AppMediator.reduce(opened(), .sleepRequested("sky"), wallNow: now).0
    }

    private let sleep = HouseRequest.sleep("sky", wakeAt: "2030-01-01T08:00:00Z", attempt: 1)

    @Test func confirmingTheSuggestedTimeRequestsEightHoursOnce() throws {
        let state = opened()
        let action = try #require(profile(state).sleep?.action)
        let (confirming, effects) = AppMediator.reduce(state, action.event, wallNow: now)
        #expect(effects.isEmpty)
        let confirm = try #require(profile(confirming).sleep?.confirmation?.confirm)
        let (sending, sent) = AppMediator.reduce(confirming, confirm.event, wallNow: now)
        #expect(sent == [.houseRequest(origin, generation: 1, sleep)])
        #expect(AppMediator.reduce(sending, confirm.event, wallNow: now).1.isEmpty)
    }

    @Test(arguments: [0, 12 * 3600, 12 * 3600 + 60])
    func wakeTimeMustBeInTheNextTwelveHours(seconds: Int) throws {
        let date = now.addingTimeInterval(Double(seconds))
        let changed = AppMediator.reduce(confirmingSleep(), .sleepTimeChanged(1, date), wallNow: now).0
        let confirm = try #require(profile(changed).sleep?.confirmation?.confirm)
        let valid = seconds == 12 * 3600
        #expect(confirm.enabled == valid)
        #expect(AppMediator.reduce(changed, confirm.event, wallNow: now).1.isEmpty == !valid)
    }

    private func accepted() -> AppState {
        let sending = AppMediator.reduce(confirmingSleep(), .sleepConfirmed(1), wallNow: now).0
        let result = sleep.decode(status: 202, body: Data(#"{"expires_at":"2030-01-01T00:00:30Z"}"#.utf8))
        return AppMediator.reduce(sending, .requestFinished(1, sleep, result), wallNow: now).0
    }

    @Test func sleepRejectsAStaleConfirmationWhenTheAgentDisconnects() throws {
        var stale = home
        stale.direct[0].connected = false
        stale.direct[0].sleep = nil
        let state = AppMediator.reduce(confirmingSleep(), .streamMessage(1, .house(stale))).0
        #expect(try profile(state).sleep?.confirmation == nil)
        #expect(AppMediator.reduce(state, .sleepConfirmed(1), wallNow: now).1.isEmpty)
        #expect(try profile(state).move?.action.enabled == true)
    }

    @Test func aSleepRefusalIsDifferentFromALostReply() throws {
        let sending = AppMediator.reduce(confirmingSleep(), .sleepConfirmed(1), wallNow: now).0
        let conflict = sleep.decode(status: 409, body: Data(#"{"error":"sleep-pending"}"#.utf8))
        let refused = AppMediator.reduce(sending, .requestFinished(1, sleep, conflict)).0
        let lost = AppMediator.reduce(sending, .requestFinished(1, sleep, .failed(status: nil, reason: nil))).0
        #expect(try profile(refused).sleep?.message == "別の起床時刻で就寝を依頼中です。")
        #expect(try profile(lost).sleep?.message == "就寝を確認できませんでした。相手の状態を確認してください。")
    }

    @Test func acceptanceAloneDoesNotMeanTheAgentIsAsleep() throws {
        let pending = try profile(accepted())
        #expect(pending.state == "起きている")
        #expect(pending.sleep?.message == "就寝を依頼中")
        #expect(pending.sleep?.action.enabled == false)
    }

    @Test func anUnchangedSnapshotAtTheDeadlineIsNotASuccessOrARetry() throws {
        let waiting = accepted()
        let deadline = try #require(AppProps.nextSleepRefresh(waiting, after: now))
        #expect(deadline == now.addingTimeInterval(30))
        let (expired, effects) = AppMediator.reduce(waiting, .clockChanged, wallNow: deadline)
        #expect(try profile(expired).sleep?.message == "就寝を確認できませんでした。相手の状態を確認してください。")
        #expect(effects.isEmpty)
    }

    @Test func anEarlierPlanInTheSnapshotWinsEvenBeforeAcceptanceArrives() throws {
        let sending = AppMediator.reduce(confirmingSleep(), .sleepConfirmed(1), wallNow: now).0
        var updated = home
        updated.direct[0].sleep = .init(state: .fallingAsleep, wakeAt: "2030-01-01T07:59:59Z")
        let changed = AppMediator.reduce(sending, .streamMessage(1, .house(updated))).0
        let late = AppMediator.reduce(changed, .requestFinished(1, sleep, .sleepAccepted(expiresAt: now.addingTimeInterval(30)))).0
        #expect(try profile(late).state == "寝つく間・7:59 に起きる")
        #expect(try profile(late).sleepAdjustment == "起きる予定は 7:59 です。指定より早い時刻です。")
    }

    @Test func losingTheHouseConnectionClosesBothConfirmations() throws {
        let offline = AppEvent.connectionEnded(1, .failed)
        let move = AppMediator.reduce(selectedRoom(), offline).0
        let sleep = AppMediator.reduce(confirmingSleep(), offline).0
        #expect(try profile(move).move?.confirmation == nil)
        #expect(try profile(sleep).sleep?.confirmation == nil)
    }
}
