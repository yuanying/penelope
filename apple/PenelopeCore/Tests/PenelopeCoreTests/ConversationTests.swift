import Foundation
import Testing

@testable import PenelopeCore

struct ConversationTests {
    private let room = ConversationRef.room("living")
    private let dm = ConversationRef.dm("sky")
    private let origin = URL(string: "https://example.com")!
    private let home = try! HouseSnapshot.decode(Data("""
        {"name":"家","you":{"id":"me","name":"あおい","kind":"person"},
         "rooms":[{"id":"living","name":"居間","description":"","capacity":3,"occupants":[{"id":"me","name":"あおい","kind":"person"}]},
                  {"id":"den","name":"書斎","description":"","capacity":2,"occupants":[]}],
         "away":[{"id":"sky","name":"そら","kind":"agent","avatar_urls":{"happy":"https://example.com/happy.png"}}],
         "direct":[{"agent_id":"sky","send":"ready","sleeping":true,"connected":true}],"unread":{"rooms":{},"dms":{},"badge":0}}
        """.utf8))

    @Test func sseAndHistoryAppearOnceInSequenceOrder() throws {
        var state = open(room)
        let newer = try speech(room, id: "new", seq: 7)
        state = AppMediator.reduce(state, .streamMessage(1, .conversation(newer))).0
        state = AppMediator.reduce(state, .requestFinished(1, .history(room, before: nil),
            .history(.init(events: [newer, try speech(room, id: "old", seq: 2)], before: nil)))).0
        #expect(try talk(state).timeline.rows.map(\.id) == ["old", "new"])
    }

    @Test func aLateHistoryPageCannotUndoExpiredDelivery() throws {
        var state = open(dm)
        state = AppMediator.reduce(state, .streamMessage(1, .conversation(try speech(dm, id: "one", seq: 8, delivery: "expired")))).0
        state = AppMediator.reduce(state, .requestFinished(1, .history(dm, before: nil),
            .history(.init(events: [try speech(dm, id: "one", seq: 8, delivery: "pending")], before: nil)))).0
        #expect(try talk(state).timeline.rows.first?.delivery == "配信期限切れ")
    }

    @Test func reconnectDoesNotMarkVisibleSpeechReadUntilHistoryBridgesTheGap() throws {
        var state = open(room)
        let last = try speech(room, id: "last-read", seq: 4)
        state = AppMediator.reduce(state, .requestFinished(1, .history(room, before: nil), .history(.init(events: [last], before: nil)))).0
        state = AppMediator.reduce(state, .connectionEnded(1, .failed)).0
        state = AppMediator.reduce(state, .streamMessage(2, .ready(connection: "next", house: home))).0
        let newer = try speech(room, id: "new", seq: 20)
        let (gapped, next) = AppMediator.reduce(state, .requestFinished(2, .history(room, before: nil),
            .history(.init(events: [newer], before: "new"))))
        #expect(next.contains(.houseRequest(origin, generation: 2, .history(room, before: "new"))))
        let (visible, beforeCatchup) = AppMediator.reduce(gapped, .rowsVisible(room, ["new"]))
        #expect(!beforeCatchup.contains(.houseRequest(origin, generation: 2, .read(room, through: "new"))))
        let (_, afterCatchup) = AppMediator.reduce(visible, .requestFinished(2, .history(room, before: "new"),
            .history(.init(events: [last], before: nil))))
        #expect(afterCatchup.contains(.houseRequest(origin, generation: 2, .read(room, through: "new"))))
    }

    @Test func roomSpeechWaitsForTheHouseToConfirmEntry() throws {
        let den = ConversationRef.room("den")
        let (entering, _) = AppMediator.reduce(open(den), .enterRoom("den"))
        #expect(try talk(entering).composer == nil)
        var entered = home
        entered.rooms[1].occupants = [home.you]
        entered.rooms[0].occupants = []
        let (confirmed, _) = AppMediator.reduce(entering, .streamMessage(1, .house(entered)))
        #expect(try talk(confirmed).composer != nil)
    }

    @Test func offlineSendIsNotQueuedForTheNextConnection() throws {
        let (draft, _) = AppMediator.reduce(open(room), .messageChanged(room, "こんにちは"))
        let (offline, _) = AppMediator.reduce(draft, .connectionEnded(1, .failed))
        #expect(try talk(offline).composer?.send.enabled == false)
        let (attempted, send) = AppMediator.reduce(offline, .sendMessage(room))
        #expect(send.isEmpty)
        let (_, reconnect) = AppMediator.reduce(attempted, .streamMessage(2, .ready(connection: "next", house: home)))
        #expect(!reconnect.contains(.houseRequest(origin, generation: 2, .say(room, connection: "next", text: "こんにちは", to: []))))
    }

    @Test func aSleepingAwayResidentIsStillReachable() throws {
        let (draft, _) = AppMediator.reduce(open(dm), .messageChanged(dm, "また後で"))
        let props = try talk(draft)
        #expect(props.status == "寝ています。起きたら届きます")
        #expect(props.composer?.send.enabled == true)
    }

    @Test func speechPropsUseTheConfiguredExpressionAndResolveAddresseeNames() throws {
        var state = open(room)
        let json = """
            {"id":"one","seq":1,"kind":"speech","room":{"id":"living"},"actor":{"id":"sky","name":"そら","kind":"agent"},
             "text":"おはよう","expression":"happy","to":["me"],"occurred_at":"2030-01-01T08:04:00.000Z"}
            """
        let update = try #require(HouseStreamMessage.decode(.init(event: "room", data: json)))
        state = AppMediator.reduce(state, .streamMessage(1, update)).0
        let row = try #require(talk(state).timeline.rows.first)
        let happy = URL(string: "https://example.com/happy.png")!
        #expect(row.avatar?.load == .mediaNeeded(.avatar(happy)))
        #expect(row.addresses == ["@あおい"])
        #expect(row.time == "8:04")
    }

    @Test func enteringDoesNotRestoreAnOlderFloorOverSSE() throws {
        let den = ConversationRef.room("den")
        let (entering, _) = AppMediator.reduce(open(den), .enterRoom("den"))
        let (newerFloor, _) = AppMediator.reduce(entering, .streamMessage(1, .house(home)))
        var stale = home
        stale.rooms[0].occupants = []
        stale.rooms[1].occupants = [home.you]
        let (state, _) = AppMediator.reduce(newerFloor, .requestFinished(1, .enter("den", connection: "tab"), .entered(stale)))
        #expect(try talk(state).composer == nil)
    }

    @Test func aDirectConversationIsReadOnlyWhenTheRecipientIsInARoom() throws {
        var updated = home
        updated.direct[0].send = .inRoom
        updated.direct[0].sleeping = false
        let (state, _) = AppMediator.reduce(open(dm), .streamMessage(1, .house(updated)))
        #expect(try talk(state).composer == nil)
    }

    @Test func aNotDeliveredResultIsShownUnderTheSentMessage() throws {
        var state = open(room)
        state = AppMediator.reduce(state, .messageChanged(room, "こんにちは")).0
        state = AppMediator.reduce(state, .sendMessage(room)).0
        let result = try HouseSpeechResult.decode(Data("""
            {"id":"sent","not_delivered":[{"id":"moon","name":"つき","kind":"agent"}]}
            """.utf8))
        state = AppMediator.reduce(state,
            .requestFinished(1, .say(room, connection: "tab", text: "こんにちは", to: []), .sent(result))).0
        state = AppMediator.reduce(state, .streamMessage(1, .conversation(try speech(room, id: "sent", seq: 8)))).0
        #expect(try talk(state).timeline.rows.first?.delivery == "つき に届きませんでした")
    }

    @Test func theRecipientSheetDoesNotMarkSpeechHiddenBehindItRead() throws {
        var state = open(room)
        state = AppMediator.reduce(state, .requestFinished(1, .history(room, before: nil),
            .history(.init(events: [], before: nil)))).0
        state = AppMediator.reduce(state, .addressPicker(true)).0
        state = AppMediator.reduce(state, .streamMessage(1, .conversation(try speech(room, id: "hidden", seq: 7)))).0
        let read = AppEffect.houseRequest(origin, generation: 1, .read(room, through: "hidden"))
        let (behindSheet, effects) = AppMediator.reduce(state, .rowsVisible(room, ["hidden"]))
        #expect(!effects.contains(read))
        let (_, afterDismissal) = AppMediator.reduce(behindSheet, .addressPicker(false))
        #expect(afterDismissal.contains(read))
    }

    @Test func aFailedReadDoesNotRetryOnEachHouseSnapshot() throws {
        var state = open(room)
        state = AppMediator.reduce(state, .requestFinished(1, .history(room, before: nil),
            .history(.init(events: [try speech(room, id: "shown", seq: 7)], before: nil)))).0
        let request = HouseRequest.read(room, through: "shown")
        let read = AppEffect.houseRequest(origin, generation: 1, request)
        let (visible, effects) = AppMediator.reduce(state, .rowsVisible(room, ["shown"]))
        #expect(effects.contains(read))
        let (failed, _) = AppMediator.reduce(visible, .requestFinished(1, request, .failed(status: 503, reason: nil)))
        let (updated, onSnapshot) = AppMediator.reduce(failed, .streamMessage(1, .house(home)))
        #expect(!onSnapshot.contains(read))
        let (_, afterInterval) = AppMediator.reduce(updated, .viewTick(1))
        #expect(afterInterval.contains(read))
    }

    @Test func clearingForegroundSendsJSONNull() throws {
        let body = try #require(HouseRequest.view(nil, connection: "tab").json)
        let request = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(request["conversation"] is NSNull)
    }

    @Test func hidingTheSceneClearsItsAdvertisedConversation() {
        let (_, effects) = AppMediator.reduce(open(room), .sceneActive(false))
        #expect(effects.contains(.houseRequest(origin, generation: 1, .view(nil, connection: "tab"))))
    }

    private func open(_ ref: ConversationRef) -> AppState {
        let opening = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true)).0
        let active = AppMediator.reduce(opening, .sceneActive(true)).0
        let ready = AppMediator.reduce(active, .streamMessage(1, .ready(connection: "tab", house: home))).0
        return AppMediator.reduce(ready, .conversationOpened(ref)).0
    }

    private func talk(_ state: AppState) throws -> TalkProps {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        if case .talk(let props) = AppProps.root(state, calendar: calendar).screen { return props }
        throw MissingTalk()
    }

    private struct MissingTalk: Error {}

    private func speech(_ ref: ConversationRef, id: String, seq: Int, delivery: String = "") throws -> HouseConversationEvent {
        let kind: String
        let destination: String
        switch ref {
        case .room(let id): kind = "room"; destination = "\"room\":{\"id\":\"\(id)\"},\"to\":[]"
        case .dm(let id): kind = "dm"; destination = "\"dm\":{\"agent_id\":\"\(id)\"},\"delivery_status\":\"\(delivery)\""
        }
        let json = """
            {"id":"\(id)","seq":\(seq),"kind":"speech","actor":{"id":"me","name":"あおい","kind":"person"},
             "occurred_at":"2030-01-01T08:04:00.000Z","text":"こんにちは",\(destination)}
            """
        guard case .conversation(let event) = HouseStreamMessage.decode(.init(event: kind, data: json)) else { throw MissingTalk() }
        return event
    }
}
