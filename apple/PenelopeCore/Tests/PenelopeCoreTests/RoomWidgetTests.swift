import Foundation
import Testing

@testable import PenelopeCore

struct RoomWidgetTests {
    private let origin = URL(string: "https://example.com")!
    private let home = try! HouseSnapshot.decode(Data("""
        {"name":"家","you":{"id":"me","name":"あおい","kind":"person"},
         "rooms":[{"id":"den","name":"書斎","description":"","occupants":[]},
                  {"id":"living","name":"居間","description":"","occupants":[
                   {"id":"me","name":"あおい","kind":"person"},{"id":"sky","name":"そら","kind":"agent"}]}],
         "away":[],"direct":[],"unread":{"rooms":{},"dms":{},"badge":0}}
        """.utf8))

    private func list(_ changed: [Bool], rev: Int = 1, text: String = "本文") -> HouseRequestResult {
        let items = changed.enumerated().map { i, mark in
            """
            {"name":"note-\(i)","id":"w\(i)","rev":\(rev),"title":"伝言\(i)","changed":\(mark),"can_remove":\(i == 0),
             "author":{"kind":"agent","id":"sky","name":"そら"},"updated_at":"2030-01-01T08:04:00.000Z",
             "components":[{"id":"root","component":"Text","text":{"@path":"/my_note"}}],"data":{"my_note":"\(text)"}}
            """
        }
        return HouseRequest.widgets("living", ticket: 1).decode(status: 200,
            body: Data("{\"widgets\":[\(items.joined(separator: ","))]}".utf8))
    }

    private func room(_ reply: HouseRequestResult, id: String = "living") throws -> AppState {
        let start = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true)).0
        let active = AppMediator.reduce(start, .sceneActive(true)).0
        let ready = AppMediator.reduce(active, .streamMessage(1, .ready(connection: "tab", house: home))).0
        let (opened, effects) = AppMediator.reduce(ready, .conversationOpened(.room(id)))
        return AppMediator.reduce(opened, .requestFinished(1, try load(effects, room: id), reply)).0
    }

    private func load(_ effects: [AppEffect], room: String = "living") throws -> HouseRequest {
        try #require(effects.compactMap { effect -> HouseRequest? in
            if case .houseRequest(_, _, let request) = effect, case .widgets(room, _) = request { return request }
            return nil
        }.first)
    }

    private func talk(_ state: AppState) throws -> TalkProps {
        try #require(AppProps.root(state, calendar: Calendar(identifier: .gregorian)).talk)
    }

    @Test(arguments: [([false, false], "伝言0", nil as String?), ([false, true], "伝言1", "前回から変更"),
        ([false, true, true, true], "伝言1", "ほか 2 件変更")])
    func entryNamesTheFirstChangeInMyOrder(marks: [Bool], title: String, note: String?) throws {
        let entry = try #require(talk(room(list(marks))).widgets)
        #expect(entry.title == title)
        #expect(entry.change == note)
    }

    @Test func oldHouseHasNoEntryOrErrorAndStillAllowsSpeech() throws {
        let reply = HouseRequest.widgets("living", ticket: 1).decode(status: 404, body: Data())
        let props = try talk(room(reply))
        #expect(props.widgets == nil && props.retryWidgets == nil)
        #expect(props.composer?.enabled == true)
    }

    @Test func sheetClearsTheForegroundUntilDismissed() throws {
        let (covered, effects) = AppMediator.reduce(try room(list([true])), .widgets(.open))
        #expect(effects.contains(.houseRequest(origin, generation: 1, .view(nil, connection: "tab"))))
        let (_, closed) = AppMediator.reduce(covered, .widgets(.close))
        #expect(closed.contains(.houseRequest(origin, generation: 1, .view(.room("living"), connection: "tab"))))
    }

    @Test func aRowUnderTheSheetIsNotReadUntilUncovered() throws {
        let ref = ConversationRef.room("living")
        let event = try #require(HouseStreamMessage.decode(.init(event: "room", data: """
            {"id":"new","seq":7,"kind":"speech","actor":{"id":"sky","name":"そら","kind":"agent"},
             "occurred_at":"2030-01-01T08:04:00Z","text":"こんにちは","room":{"id":"living"},"to":[]}
            """)))
        var state = AppMediator.reduce(try room(list([true])), .widgets(.open)).0
        state = AppMediator.reduce(state, .requestFinished(1, .history(ref, before: nil),
            .history(.init(events: [], before: nil)))).0
        state = AppMediator.reduce(state, .streamMessage(1, event)).0
        let read = AppEffect.houseRequest(origin, generation: 1, .read(ref, through: "new"))
        let (covered, effects) = AppMediator.reduce(state, .rowsVisible(ref, ["new"]))
        #expect(!effects.contains(read))
        #expect(AppMediator.reduce(covered, .widgets(.close)).1.contains(read))
    }

    @Test func closingKeepsDraftAndRecipient() throws {
        var state = try room(list([true]))
        state = AppMediator.reduce(state, .messageChanged(.room("living"), "続きは")).0
        state = AppMediator.reduce(state, .toggleRecipient(.room("living"), "sky")).0
        let before = try #require(talk(state).composer)
        state = AppMediator.reduce(state, .widgets(.open)).0
        state = AppMediator.reduce(state, .widgets(.close)).0
        #expect(try talk(state).composer == before)
    }

    @Test func onlyMyAgentsWidgetsInMyRoomOfferRemoval() throws {
        let here = AppMediator.reduce(try room(list([true, false])), .widgets(.open)).0
        let peek = AppMediator.reduce(try room(list([true]), id: "den"), .widgets(.open)).0
        #expect(try talk(here).widgetSheet?.frames.map { $0.remove != nil } == [true, false])
        #expect(try talk(peek).widgetSheet?.frames.map { $0.remove != nil } == [false])
    }

    @Test func indexStartsAtFirstChangeAndOnlyChangesAreExpanded() throws {
        let state = AppMediator.reduce(try room(list([false, true, false, true])), .widgets(.open)).0
        let sheet = try #require(talk(state).widgetSheet)
        #expect(sheet.target == "w1")
        #expect(sheet.frames.filter { $0.content != nil }.map(\.id) == ["w1", "w3"])
    }

    @Test func rereadingDoesNotReplaceTheBodyOfTheSameRevision() throws {
        let (state, effects) = AppMediator.reduce(try room(list([true])), .widgets(.open))
        let before = try #require(talk(state).widgetSheet?.frames.first?.content)
        let next = AppMediator.reduce(state, .requestFinished(1, try load(effects), list([false], text: "別の本文"))).0
        #expect(try talk(next).widgetSheet?.frames.first?.content == before)
    }

    @Test func lateListCannotUndoAnOrderBeingSaved() throws {
        let (state, effects) = AppMediator.reduce(try room(list([true, false])), .widgets(.open))
        let move = try #require(talk(state).widgetSheet?.frames.first?.down)
        let (moved, save) = AppMediator.reduce(state, move.event)
        #expect(save.contains(.houseRequest(origin, generation: 1,
            .widgetOrder("living", ids: ["w1", "w0"], connection: "tab"))))
        let late = AppMediator.reduce(moved, .requestFinished(1, try load(effects), list([true, false]))).0
        #expect(try talk(late).widgetSheet?.frames.map(\.id) == ["w1", "w0"])
    }

    @Test func markStaysUntilFoldAfterSeenSucceeds() throws {
        let (opened, effects) = AppMediator.reduce(try room(list([true])), .widgets(.open))
        let state = AppMediator.reduce(opened, .requestFinished(1, try load(effects), list([true]))).0
        let frame = try #require(talk(state).widgetSheet?.frames.first)
        let (visible, sent) = AppMediator.reduce(state, try #require(frame.endVisible))
        let seen = HouseRequest.widgetSeen("living", name: "note-0", version: .init(id: "w0", rev: 1), connection: "tab")
        #expect(sent.contains(.houseRequest(origin, generation: 1, seen)))
        let saved = AppMediator.reduce(visible, .requestFinished(1, seen, .done)).0
        #expect(try talk(saved).widgets?.change == "前回から変更")
        let folded = AppMediator.reduce(saved, frame.toggle).0
        #expect(try talk(folded).widgets?.change == nil)
    }

    @Test func previousEndCannotMarkTheNewBodySeen() throws {
        let (state, effects) = AppMediator.reduce(try room(list([true])), .widgets(.open))
        let old = try #require(talk(state).widgetSheet?.frames.first?.endVisible)
        let next = AppMediator.reduce(state, .requestFinished(1, try load(effects), list([true], rev: 2))).0
        #expect(AppMediator.reduce(next, old).1.isEmpty)
    }

    @Test func orderFailureSurvivesReloadUntilTheSheetReopens() throws {
        let opened = AppMediator.reduce(try room(list([true, false])), .widgets(.open)).0
        let move = try #require(talk(opened).widgetSheet?.frames.first?.down)
        let moved = AppMediator.reduce(opened, move.event).0
        let save = HouseRequest.widgetOrder("living", ids: ["w1", "w0"], connection: "tab")
        let (failed, reload) = AppMediator.reduce(moved, .requestFinished(1, save, .failed(status: 500, reason: nil)))
        let refreshed = AppMediator.reduce(failed, .requestFinished(1, try load(reload), list([true, false]))).0
        #expect(try talk(refreshed).widgetSheet?.error == "並び順を保存できませんでした。")
        let closed = AppMediator.reduce(refreshed, .widgets(.close)).0
        let reopened = AppMediator.reduce(closed, .widgets(.open)).0
        let sheet = try #require(talk(reopened).widgetSheet)
        #expect(sheet.error == nil)
    }

    @Test func returningToTheSameRoomKeepsTheEntryWhileRefreshing() throws {
        let state = try room(list([true]))
        let me = AppMediator.reduce(state, .tabSelected(.me)).0
        let (back, effects) = AppMediator.reduce(me, .tabSelected(.home))
        #expect(try talk(back).widgets?.title == "伝言0")
        _ = try load(effects)
    }

    @Test func streamOnlyRefreshesTheRoomOnScreen() throws {
        let state = try room(list([]))
        let event = try #require(HouseStreamMessage.decode(.init(event: "widgets", data: #"{"room_id":"living"}"#)))
        _ = try load(AppMediator.reduce(state, .streamMessage(1, event)).1)
        #expect(AppMediator.reduce(state, .streamMessage(1, .widgets("den"))).1.isEmpty)
    }

    @Test func reconnectFetchesMissedChanges() throws {
        let offline = AppMediator.reduce(try room(list([])), .connectionEnded(1, .failed)).0
        let (_, effects) = AppMediator.reduce(offline, .streamMessage(2, .ready(connection: "new", house: home)))
        _ = try load(effects)
    }
}
