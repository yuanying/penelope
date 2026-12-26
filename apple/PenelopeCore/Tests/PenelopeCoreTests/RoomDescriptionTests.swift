import Foundation
import Testing

@testable import PenelopeCore

struct RoomDescriptionTests {
    private let origin = URL(string: "https://example.com")!

    private func home(allowed: Bool) throws -> HouseSnapshot {
        try HouseSnapshot.decode(Data("""
            {"name":"家","you":{"id":"me","name":"あおい","kind":"person"},
             "rooms":[{"id":"den","name":"書斎","description":"読書会","occupants":[],
                "description_edit":{"author":{"kind":"agent","id":"sky","name":"そら"},"written_at":"2030-01-01T08:04:00Z"}
                \(allowed ? ",\"can_reset_description\":true" : "")}],
             "away":[],"direct":[],"unread":{"rooms":{},"dms":{},"badge":0}}
            """.utf8))
    }

    private func peek(allowed: Bool) throws -> AppState {
        var state = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true)).0
        state = AppMediator.reduce(state, .streamMessage(1, .ready(connection: "tab", house: try home(allowed: allowed)))).0
        state = AppMediator.reduce(state, .conversationOpened(.room("den"))).0
        return AppMediator.reduce(state, .roomResidents(true)).0
    }

    private func roster(_ state: AppState) throws -> RoomRosterProps {
        try #require(AppProps.root(state, calendar: Calendar(identifier: .gregorian)).talk?.roster)
    }

    @Test func withoutPermissionOnlyTheAuthorIsShown() throws {
        let room = try roster(peek(allowed: false))
        #expect(room.byline == "そらが記入")
        #expect(room.reset == nil)
    }

    @Test func confirmationResetsWithoutEnteringAndFailureKeepsTheDescription() throws {
        let state = try peek(allowed: true)
        let ask = try #require(roster(state).reset)
        let (asking, pending) = AppMediator.reduce(state, ask.event)
        #expect(pending.isEmpty)
        let confirm = try #require(roster(asking).confirmation?.confirm)
        let (sending, effects) = AppMediator.reduce(asking, confirm.event)
        let request = HouseRequest.resetDescription(DescriptionResetTarget(room: "den", writtenAt: "2030-01-01T08:04:00Z"))
        #expect(effects == [.houseRequest(origin, generation: 1, request)])
        let failed = AppMediator.reduce(sending, .requestFinished(1, request, .failed(status: 403, reason: nil))).0
        #expect(try roster(failed).description == "読書会")
        #expect(try roster(failed).failure != nil)
    }

    @Test func reopeningTheRosterWaitsForTheOriginalResetInsteadOfSendingAnother() throws {
        let state = try peek(allowed: true)
        let ask = try #require(roster(state).reset)
        let asking = AppMediator.reduce(state, ask.event).0
        let confirm = try #require(roster(asking).confirmation?.confirm)
        let (sending, effects) = AppMediator.reduce(asking, confirm.event)
        guard case .houseRequest(_, let generation, let request) = effects.first else {
            Issue.record("Missing description reset")
            return
        }

        let closed = AppMediator.reduce(sending, .roomResidents(false)).0
        let reopened = AppMediator.reduce(closed, .roomResidents(true)).0
        #expect(try roster(reopened).reset?.enabled == false)
        let retry = AppMediator.reduce(reopened, ask.event).0
        let (waiting, duplicate) = AppMediator.reduce(retry, confirm.event)
        #expect(duplicate.isEmpty)

        let finished = AppMediator.reduce(waiting, .requestFinished(generation, request, .done)).0
        #expect(try roster(finished).reset?.enabled == true)
    }

    @Test func permissionLossDismissesConfirmationAndRejectsLateConfirmation() throws {
        let state = try peek(allowed: true)
        let asking = AppMediator.reduce(state, try #require(roster(state).reset).event).0
        let confirm = try #require(roster(asking).confirmation?.confirm)
        let revoked = AppMediator.reduce(asking, .streamMessage(1, .house(try home(allowed: false)))).0
        #expect(try roster(revoked).confirmation == nil)
        #expect(AppMediator.reduce(revoked, confirm.event).1.isEmpty)
    }
}
