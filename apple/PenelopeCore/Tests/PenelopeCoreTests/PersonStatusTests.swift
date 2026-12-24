import Foundation
import Testing

@testable import PenelopeCore

struct PersonStatusTests {
    private let origin = URL(string: "https://example.com")!
    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 9 * 3600)!
        return calendar
    }
    private let wake = Date(timeIntervalSince1970: 1_893_452_400) // 2029-12-31 23:00 UTC
    private let sleeping = #"{"sleep":{"state":"asleep","since":"2029-12-31T15:00:00Z","wake_at":"2029-12-31T23:00:00.000Z"},"note":{"text":"朝に戻ります","written_at":"2029-12-31T15:00:00Z"}}"#
    private let empty = #"{"sleep":null,"note":null}"#

    @Test(arguments: ["ready", "house"])
    func liveSnapshotsDeliverPersonStatusWithoutClosingTheStream(_ kind: String) throws {
        let json = houseJSON(status: sleeping)
        var reader = ServerSentEventReader()
        _ = reader.feed(line: "event: \(kind)")
        _ = reader.feed(line: "data: " + (kind == "ready" ? #"{"connection":"key","house":\#(json)}"# : json))
        let framed = reader.feed(line: "")
        let event = try #require(framed)
        let snapshot: HouseSnapshot
        switch HouseStreamMessage.receive(event) {
        case .message(.ready(_, let home)) where kind == "ready": snapshot = home
        case .message(.house(let home)) where kind == "house": snapshot = home
        default:
            Issue.record("Expected a live house snapshot")
            return
        }
        #expect(snapshot.you.personStatus?.note?.text == "朝に戻ります")
    }

    @Test(arguments: [true, false])
    func aSleepingPersonKeepsTheirMoonAfterTheirLocalWakeTime(away: Bool) throws {
        let state = try boot(status: sleeping, away: away)
        func label(at time: Date) -> String? {
            guard case .floor(let floor) = AppProps.root(state, calendar: calendar, now: time).screen else { return nil }
            return (away ? floor.away.first : floor.rooms.first?.residents.first)?.sleep
        }
        #expect(label(at: wake - 1) == "寝ている・8:00 に起きる予定")
        #expect(label(at: wake) == "起きる予定（8:00）を過ぎています")
    }

    @Test func onlyASupportedHouseOffersStatusEditing() throws {
        for status in [nil, empty] {
            let state = AppMediator.reduce(try boot(status: status, locationSharing: true), .tabSelected(.me)).0
            let profile = try #require(AppProps.root(state, calendar: calendar, now: wake).tabs?.me)
            #expect((profile.personStatus?.editor != nil) == (status != nil))
        }
    }

    @Test(arguments: ["　\u{200B}", "行\u{2028}区切り", "\t本文", "\u{202E}本文", String(repeating: "👩‍💻", count: 34)])
    func aNoteOutsideTheHouseContractCannotBeSent(_ invalid: String) throws {
        let opened = AppMediator.reduce(try boot(status: empty), .tabSelected(.me)).0
        let state = AppMediator.reduce(opened, .personStatusNoteOpened).0
        let editing = AppMediator.reduce(state, .personStatusNoteChanged(invalid)).0
        let profile = try #require(AppProps.root(editing, calendar: calendar, now: wake).tabs?.me)
        #expect(profile.personStatus?.editor?.note.enabled == false)
        let (_, effects) = AppMediator.reduce(editing, .personStatusNoteSaved)
        #expect(effects.isEmpty)
    }

    @Test func aValidNoteKeepsItsSpacesAndEmojiWhenSent() throws {
        let opened = AppMediator.reduce(try boot(status: empty), .tabSelected(.me)).0
        let state = AppMediator.reduce(opened, .personStatusNoteOpened).0
        let note = " 👩‍💻" + String(repeating: "あ", count: 95) + " "
        let editing = AppMediator.reduce(state, .personStatusNoteChanged(note)).0
        let (_, effects) = AppMediator.reduce(editing, .personStatusNoteSaved)
        guard case .houseRequest(origin, _, let request) = try #require(effects.first) else {
            Issue.record("Expected a house request to save the note")
            return
        }
        let json = try #require(request.json)
        #expect(try JSONSerialization.jsonObject(with: json) as? [String: String] == ["text": note])
    }

    @Test func deletingANoteSendsNullRatherThanAnEmptyString() throws {
        let opened = AppMediator.reduce(try boot(status: sleeping), .tabSelected(.me)).0
        let state = AppMediator.reduce(opened, .personStatusNoteOpened).0
        let (_, effects) = AppMediator.reduce(state, .personStatusNoteDeleted)
        guard case .houseRequest(origin, _, let request) = try #require(effects.first) else {
            Issue.record("Expected a house request to delete the note")
            return
        }
        let json = try #require(request.json)
        let body = try #require(JSONSerialization.jsonObject(with: json) as? [String: Any])
        #expect(body["text"] is NSNull)
    }

    @Test(arguments: [true, false])
    func goingToSleepSendsOnlyTheWakeTimeThePersonChose(planned: Bool) throws {
        let now = wake - 3600
        let opened = AppMediator.reduce(try boot(status: empty), .tabSelected(.me)).0
        var state = AppMediator.reduce(opened, .personStatusSleepOpened).0
        if planned {
            state = AppMediator.reduce(state, .personStatusWakePlanChanged(true), wallNow: now).0
            state = AppMediator.reduce(state, .personStatusWakeTimeChanged(wake), wallNow: now).0
        }
        let action = try #require(AppProps.root(state, calendar: calendar, now: now).tabs?.me.personStatus?.editor?.sleep)
        #expect(action.enabled)
        let (_, effects) = AppMediator.reduce(state, action.event, wallNow: now)
        guard case .houseRequest(origin, _, let request) = try #require(effects.first) else {
            Issue.record("Expected a sleep request")
            return
        }
        let json = try #require(request.json)
        let body = try #require(JSONSerialization.jsonObject(with: json) as? [String: String])
        #expect(body == (planned ? ["state": "asleep", "wake_at": "2029-12-31T23:00:00.000Z"] : ["state": "asleep"]))
    }

    @Test func theProfileChangesStatusWhenTheHouseStreamsItNotWhenThePutCompletes() throws {
        let opened = AppMediator.reduce(try boot(status: sleeping), .tabSelected(.me)).0
        let (saving, effects) = AppMediator.reduce(opened, .personStatusAwakeRequested)
        guard case .houseRequest(origin, _, let request) = try #require(effects.first) else {
            Issue.record("Expected a request to mark the person awake")
            return
        }
        let saved = HousePersonStatus(sleep: .init(state: .awake, since: "2029-12-31T22:00:02Z"))
        let completed = AppMediator.reduce(saving, .requestFinished(1, request, .personStatus(saved))).0
        #expect(AppProps.root(completed, calendar: calendar, now: wake).tabs?.me.personStatus?.sleep == "起きる予定（8:00）を過ぎています")

        let awake = #"{"sleep":{"state":"awake","since":"2029-12-31T22:00:02Z"},"note":null}"#
        let home = try HouseSnapshot.decode(Data(houseJSON(status: awake).utf8))
        let streamed = AppMediator.reduce(completed, .streamMessage(1, .house(home))).0
        #expect(AppProps.root(streamed, calendar: calendar, now: wake).tabs?.me.personStatus?.sleep == "起きている")
    }

    @Test func aNoteWrittenOnTheSameLocalDayShowsTodayInTheProfile() throws {
        let state = AppMediator.reduce(try boot(status: sleeping), .tabSelected(.me)).0
        #expect(AppProps.root(state, calendar: calendar, now: wake).tabs?.me.personStatus?.writtenAt == "今日 0:00 に記入")
    }

    @Test func editingAWakeTimeReplacesTheServerErrorWithCurrentValidation() throws {
        let now = wake - 3600
        let opened = AppMediator.reduce(try boot(status: empty), .tabSelected(.me)).0
        let goingToSleep = AppMediator.reduce(opened, .personStatusSleepOpened).0
        let planned = AppMediator.reduce(goingToSleep, .personStatusWakePlanChanged(true), wallNow: now).0
        let (saving, effects) = AppMediator.reduce(planned, .personStatusSleepRequested, wallNow: now)
        guard case .houseRequest(origin, _, let request) = try #require(effects.first) else {
            Issue.record("Expected a sleep request")
            return
        }
        let refused = AppMediator.reduce(saving, .requestFinished(1, request, .failed(status: 400, reason: nil))).0
        #expect(AppProps.root(refused, calendar: calendar, now: now).tabs?.me.personStatus?.editor?.problem
            == "更新できませんでした。入力を確認してください。")
        let edited = AppMediator.reduce(refused, .personStatusWakeTimeChanged(now - 60)).0
        let editor = try #require(AppProps.root(edited, calendar: calendar, now: now).tabs?.me.personStatus?.editor)
        #expect(editor.problem == "起きる予定には未来の日時を指定してください。")
        #expect(editor.sleep.enabled == false)
    }

    @Test func aNoteSaveRefusedOnAnotherTabShowsTheReasonWhenReturning() throws {
        let opened = AppMediator.reduce(try boot(status: empty), .tabSelected(.me)).0
        let editing = AppMediator.reduce(opened, .personStatusNoteOpened).0
        let edited = AppMediator.reduce(editing, .personStatusNoteChanged("あとで戻ります")).0
        let (saving, effects) = AppMediator.reduce(edited, .personStatusNoteSaved)
        guard case .houseRequest(origin, _, let request) = try #require(effects.first) else {
            Issue.record("Expected a note request")
            return
        }
        let away = AppMediator.reduce(saving, .tabSelected(.home)).0
        let refused = AppMediator.reduce(away, .requestFinished(1, request, .failed(status: 403, reason: nil))).0
        let back = AppMediator.reduce(refused, .tabSelected(.me)).0
        #expect(AppProps.root(back, calendar: calendar).tabs?.me.personStatus?.editor?.problem
            == "更新が拒否されました。画面を開き直してください。")
    }

    @Test func anInFlightNotePutSettlesWithoutSendingAgainAfterTheStreamReconnects() throws {
        let opened = AppMediator.reduce(try boot(status: sleeping), .tabSelected(.me)).0
        let editing = AppMediator.reduce(opened, .personStatusNoteOpened).0
        let edited = AppMediator.reduce(editing, .personStatusNoteChanged("あとで戻ります")).0
        let (saving, effects) = AppMediator.reduce(edited, .personStatusNoteSaved)
        guard case .houseRequest(origin, _, let request) = try #require(effects.first) else {
            Issue.record("Expected a note request")
            return
        }
        let disconnected = AppMediator.reduce(saving, .connectionEnded(1, .failed)).0
        let home = try HouseSnapshot.decode(Data(houseJSON(status: sleeping).utf8))
        let reconnected = AppMediator.reduce(disconnected, .streamMessage(2, .ready(connection: "next", house: home))).0
        #expect(AppProps.root(reconnected, calendar: calendar, now: wake).tabs?.me.personStatus?.editor?.note.enabled == false)
        #expect(AppMediator.reduce(reconnected, .personStatusNoteSaved).1.isEmpty)

        let saved = HousePersonStatus(note: .init(text: "あとで戻ります", writtenAt: "2029-12-31T22:00:02Z"))
        let settled = AppMediator.reduce(reconnected, .requestFinished(1, request, .personStatus(saved))).0
        let editor = try #require(AppProps.root(settled, calendar: calendar, now: wake).tabs?.me.personStatus?.editor)
        #expect(editor.note.label == "一言を編集")
        #expect(editor.note.enabled)
    }

    @Test func a401ForThePendingStatusEditRequiresLoginEvenAfterTheStreamReconnects() throws {
        let opened = AppMediator.reduce(try boot(status: sleeping), .tabSelected(.me)).0
        let editing = AppMediator.reduce(opened, .personStatusNoteOpened).0
        let edited = AppMediator.reduce(editing, .personStatusNoteChanged("あとで戻ります")).0
        let (saving, effects) = AppMediator.reduce(edited, .personStatusNoteSaved)
        guard case .houseRequest(origin, let generation, let request) = try #require(effects.first) else {
            Issue.record("Expected a note request")
            return
        }
        let reconnecting = AppMediator.reduce(saving, .connectionEnded(generation, .failed)).0
        let result = request.decode(status: 401, body: Data())
        let (signedOut, stop) = AppMediator.reduce(reconnecting, .requestFinished(generation, request, result))
        #expect(signedOut.session == .needsLogin(origin))
        #expect(stop.contains(.closeConnection))
        #expect(stop.contains(.invalidatePush))
    }

    @Test(arguments: [true, false])
    func anAsleepPersonCanChangeOrRemoveOnlyTheirWakeTime(keepPlan: Bool) throws {
        let now = wake - 3600
        let opened = AppMediator.reduce(try boot(status: sleeping), .tabSelected(.me)).0
        let editing = AppMediator.reduce(opened, .personStatusWakePlanOpened, wallNow: now).0
        let edited = AppMediator.reduce(editing, .personStatusWakeTimeChanged(wake + 3600)).0
        let (_, effects) = AppMediator.reduce(edited,
            keepPlan ? .personStatusSleepRequested : .personStatusWakePlanDeleted, wallNow: now)
        guard case .houseRequest(origin, _, let request) = try #require(effects.first) else {
            Issue.record("Expected a request to change only the wake time")
            return
        }
        let json = try #require(request.json)
        let body = try #require(JSONSerialization.jsonObject(with: json) as? [String: String])
        #expect(body == (keepPlan ? ["state": "asleep", "wake_at": "2030-01-01T00:00:00.000Z"] : ["state": "asleep"]))
    }

    private func boot(status: String?, away: Bool = false, locationSharing: Bool = false) throws -> AppState {
        let json = houseJSON(status: status, away: away, locationSharing: locationSharing)
        let home = try HouseSnapshot.decode(Data(json.utf8))
        let state = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true)).0
        return AppMediator.reduce(state, .streamMessage(1, .ready(connection: "key", house: home))).0
    }

    private func houseJSON(status: String?, away: Bool = false, locationSharing: Bool = false) -> String {
        let statusField = status.map { ",\"person_status\":\($0)" } ?? ""
        let person = #"{"id":"me","name":"あおい","kind":"person"\#(statusField)}"#
        let location = locationSharing ? #", "location_sharing":{"is_sender":false,"sender":null,"outing":null}"# : ""
        return """
            {"name":"家","you":\(person),"away":[\(away ? person : "")],"direct":[],
             "rooms":[{"id":"living","name":"居間","description":"","occupants":[\(away ? "" : person)]}],
             "unread":{"rooms":{},"dms":{},"badge":0}\(location)}
            """
    }
}
