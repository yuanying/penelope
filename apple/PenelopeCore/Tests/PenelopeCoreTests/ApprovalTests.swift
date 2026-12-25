import Foundation
import Testing
@testable import PenelopeCore

struct ApprovalTests {
    private let origin = URL(string: "https://house.example.com")!
    private let id = "5d62ec7e-79cf-4623-b45a-d723448c04ab"
    private let now = Date(timeIntervalSince1970: 1_893_456_000)
    private var row: String {
        """
        "id":"\(id)","agent_id":"fern","source":{"kind":"house-tool","name":"Calendar","asker":"Google"},
        "requested_at":"2030-01-01T00:00:00.000Z","expires_at":"2030-01-01T01:00:00Z",
        "title":"読書会","summary":"明日の午後","tool":"calendar__create_event"
        """
    }
    private func detail(_ status: String = #""status":"pending""#, always: String = #"{"scope":"他の住人にも効きます。"}"#) -> Data {
        Data("""
        {\(row),"state":{\(status)},"question":"招待しますか？","fields":[{"label":"宛先","value":"lee@example.com"}],
         "effect":"招待します。","choices":["once","always","deny"],"always":\(always)}
        """.utf8)
    }

    private var home: HouseSnapshot {
        get throws {
            try HouseSnapshot.decode(Data("""
            {"name":"家","you":{"id":"owner","name":"ひと","kind":"person"},"rooms":[{"id":"room","name":"居間","description":"","occupants":[]}],"away":[],
             "direct":[{"agent_id":"fern","resident":false,"paused":false,"sleeping":false,"connected":true,"send":"ready",
                        "agent":{"id":"fern","name":"しだ","kind":"agent"}}],"unread":{"rooms":{},"dms":{},"badge":0}}
            """.utf8))
        }
    }

    private func listRequest(_ effects: [AppEffect]) throws -> HouseRequest {
        try #require(effects.compactMap { effect -> HouseRequest? in
            if case .houseRequest(_, _, let request) = effect, case .approvals = request { return request }
            return nil
        }.first)
    }

    private func inbox(_ state: AppState, pending: Bool = true, generation: Int = 1,
                       access: String = #"{"pending":[],"history":[],"unavailable":[]}"#) throws -> AppState {
        let (online, effects) = AppMediator.reduce(state, .streamMessage(generation, .ready(connection: "tab", house: try home)))
        let request = try listRequest(effects)
        let rows = pending ? "{\(row),\"state\":{\"status\":\"pending\"}}" : ""
        let data = Data(#"{"enabled":true,"pending":[\#(rows)],"history":[],"access":\#(access)}"#.utf8)
        return AppMediator.reduce(online, .requestFinished(generation, request, request.decode(status: 200, body: data)), wallNow: now).0
    }

    private var opening: AppState { AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true)).0 }

    private func reviewing() throws -> AppState {
        let desk = AppMediator.reduce(try inbox(opening), .approval(.open), wallNow: now).0
        let (reading, effects) = AppMediator.reduce(desk, .approval(.show(id)), wallNow: now)
        let request = try detailRequest(effects)
        return AppMediator.reduce(reading, .requestFinished(1, request, request.decode(status: 200, body: detail())), wallNow: now).0
    }

    private func detailRequest(_ effects: [AppEffect]) throws -> HouseRequest {
        try #require(effects.compactMap { effect -> HouseRequest? in
            if case .houseRequest(_, _, let request) = effect, case .approval = request { return request }
            return nil
        }.first)
    }

    private func answers(_ effects: [AppEffect]) -> [ApprovalChoice] {
        effects.compactMap {
            if case .houseRequest(_, _, .answerApproval(_, let choice)) = $0 { return choice }
            return nil
        }
    }

    private let accessID = "access.fern.req-1"
    private var accessRow: String {
        """
        "id":"\(accessID)","agent_id":"fern","agent":"fern-lab","request_id":"req-1",
        "origin":"access","answer":"elsewhere","title":"ssh: node-a（60 分）",
        "requested_at":"2030-01-01T00:00:00Z","expires_at":"2030-01-01T00:30:00Z"
        """
    }
    private var access: String {
        #"{"pending":[{\#(accessRow),"status":"pending"}],"history":[],"unavailable":[]}"#
    }
    private let stale = #"{"pending":[],"history":[],"unavailable":["fern"]}"#

    @Test func pendingIncludesAccessBeforeALaterGoogleDeadline() throws {
        let desk = AppMediator.reduce(try inbox(opening, access: access), .approval(.open)).0
        let props = AppProps.root(desk, calendar: .current, now: now)
        #expect(props.approvals?.rows.map(\.id) == [accessID, id])
        #expect(props.tabs?.approvals?.count == "2")
    }

    @Test func unknownAccessStatusDoesNotHideGoogleOrOtherRequests() throws {
        let unknown = accessRow.replacingOccurrences(of: "req-1", with: "req-2")
        let mixed = #"{"pending":[{\#(accessRow),"status":"pending"}],"history":[{\#(unknown),"status":"new"}],"unavailable":[]}"#
        let desk = AppMediator.reduce(try inbox(opening, access: mixed), .approval(.open)).0
        #expect(AppProps.root(desk, calendar: .current).approvals?.rows.map(\.id) == [accessID, id])
    }

    @Test func historyOrdersAccessByOutcomeAmongGoogleAnswers() throws {
        let (online, effects) = AppMediator.reduce(opening, .streamMessage(1, .ready(connection: "tab", house: try home)))
        let request = try listRequest(effects)
        let other = accessRow.replacingOccurrences(of: "req-1", with: "req-2")
        let data = Data("""
        {"enabled":true,"pending":[],"history":[{\(row),"state":{"status":"running","choice":"once","answered_at":"2030-01-01T00:05:00Z"}}],
         "access":{"pending":[],"history":[
          {\(accessRow),"status":"withdrawn","outcome":{"at":"2030-01-01T00:01:00Z"}},
          {\(other),"status":"denied","outcome":{"at":"2030-01-01T00:10:00Z"}}],"unavailable":[]}}
        """.utf8)
        let state = AppMediator.reduce(online, .requestFinished(1, request, request.decode(status: 200, body: data))).0
        let desk = AppMediator.reduce(state, .approval(.open)).0
        #expect(AppProps.root(desk, calendar: .current).approvals?.rows.map(\.id) == ["access.fern.req-2", id, accessID])
    }

    @Test func restoredAccessIsNotANewArrivalAfterSyncWasLost() throws {
        let empty = try inbox(opening)
        let arrived = try inbox(empty, access: access)
        let banner = try #require(AppProps.root(arrived, calendar: .current).approvalBanner)
        #expect(banner.message.contains("期限付きの許可"))
        #expect(!banner.message.contains("node-a"))
        let missing = try inbox(arrived, access: stale)
        let restored = try inbox(missing, access: access)
        #expect(AppProps.root(restored, calendar: .current).approvalBanner == nil)
    }

    private func reviewingAccess() throws -> AppState {
        let state = try inbox(opening, pending: false, access: access)
        let desk = AppMediator.reduce(state, .approval(.open)).0
        let (reading, effects) = AppMediator.reduce(desk, .approval(.show(accessID)))
        let get = try detailRequest(effects)
        let data = Data("""
        {\(accessRow),"status":"pending","fields":[{"label":"対象","value":"node-a","claimed":false},
          {"label":"理由","value":"調査","claimed":true}]}
        """.utf8)
        return AppMediator.reduce(reading, .requestFinished(1, get, get.decode(status: 200, body: data)), wallNow: now).0
    }

    @Test func accessHasNoAnswerControls() throws {
        let state = try reviewingAccess()
        let desk = try #require(AppProps.root(state, calendar: .current, now: now).approvals)
        #expect(desk.access?.claims.first?.value == "調査")
        #expect(desk.detail == nil)
        let chosen = AppMediator.reduce(state, .approval(.choose(accessID, .once)), wallNow: now).0
        #expect(answers(AppMediator.reduce(chosen, .approval(.confirm(accessID, .once)), monotonicNow: 1, wallNow: now).1).isEmpty)
    }

    @Test func copyWritesOnlyTheDisplayedCommandWithoutANewline() throws {
        let state = try reviewingAccess()
        let command = try #require(AppProps.root(state, calendar: .current, now: now).approvals?.access?.command)
        #expect(command.text == "penelope-grant --agent fern-lab grant req-1")
        let (copied, effects) = AppMediator.reduce(state, command.copy.event, wallNow: now)
        let message = try #require(AppProps.root(copied, calendar: .current, now: now).approvals?.access?.command?.feedback)
        #expect(effects.contains(.copyText(command.text, announcement: message)))
    }

    @Test func displayedCommandRemainsCopyableWhileRefreshing() throws {
        let state = AppMediator.reduce(try reviewingAccess(), .streamMessage(1, .approvals), wallNow: now).0
        let command = try #require(AppProps.root(state, calendar: .current, now: now).approvals?.access?.command)
        #expect(command.copy.enabled)
        let (_, effects) = AppMediator.reduce(state, command.copy.event, wallNow: now)
        #expect(effects.contains { if case .copyText(command.text, _) = $0 { return true }; return false })
    }

    @Test func deadlineHidesTheCommandAndBlocksAnEarlierTap() throws {
        let state = try reviewingAccess()
        let deadline = now.addingTimeInterval(1800)
        let command = try #require(AppProps.root(state, calendar: .current, now: now).approvals?.access?.command)
        #expect(AppProps.nextApprovalRefresh(state, after: now, monotonicNow: 0) == deadline)
        #expect(AppProps.root(state, calendar: .current, now: deadline).approvals?.access?.command == nil)
        let effects = AppMediator.reduce(state, command.copy.event, wallNow: deadline).1
        #expect(!effects.contains { if case .copyText = $0 { return true }; return false })
    }

    @Test func staleListClearsOpenAccessEvenIfPendingDetailComesBackLate() throws {
        let (loading, effects) = AppMediator.reduce(try reviewingAccess(), .streamMessage(1, .approvals))
        let list = try listRequest(effects)
        let get = try detailRequest(effects)
        let data = Data(#"{"enabled":true,"pending":[],"history":[],"access":\#(stale)}"#.utf8)
        let missing = AppMediator.reduce(loading, .requestFinished(1, list, list.decode(status: 200, body: data))).0
        #expect(AppProps.root(missing, calendar: .current).approvals?.access == nil)
        let late = Data(#"{\#(accessRow),"status":"pending","fields":[]}"#.utf8)
        let updated = AppMediator.reduce(missing, .requestFinished(1, get, get.decode(status: 200, body: late))).0
        #expect(AppProps.root(updated, calendar: .current, now: now).approvals?.access == nil)
    }

    @Test(arguments: [true, false])
    func aDetail404HidesTheRequestInEitherOrderWithAHistoryUpdate(listFirst: Bool) throws {
        let (loading, effects) = AppMediator.reduce(try reviewingAccess(), .streamMessage(1, .approvals))
        let request = try listRequest(effects)
        let data = Data("""
        {"enabled":true,"pending":[],"history":[],"access":{"pending":[],"unavailable":[],"history":[
          {\(accessRow),"status":"withdrawn","outcome":{"at":"2030-01-01T00:01:00Z"}}]}}
        """.utf8)
        let list = AppEvent.requestFinished(1, request, request.decode(status: 200, body: data))
        let missing = AppEvent.requestFinished(1, try detailRequest(effects), .failed(status: 404, reason: nil))
        let first = AppMediator.reduce(loading, listFirst ? list : missing).0
        #expect(AppProps.root(first, calendar: .current).approvals?.access?.command == nil)
        let last = AppMediator.reduce(first, listFirst ? missing : list).0
        #expect(AppProps.root(last, calendar: .current).approvals?.access == nil)
    }

    @Test func aGrantReplacesTheCommandWithTheResult() throws {
        let (loading, effects) = AppMediator.reduce(try reviewingAccess(), .streamMessage(1, .approvals))
        let get = try detailRequest(effects)
        let data = Data("""
        {\(accessRow),"status":"granted","outcome":{"at":"2030-01-01T00:01:00Z","until":"2030-01-01T01:01:00Z"},"fields":[]}
        """.utf8)
        let updated = AppMediator.reduce(loading, .requestFinished(1, get, get.decode(status: 200, body: data)), wallNow: now).0
        let result = try #require(AppProps.root(updated, calendar: .current, now: now).approvals?.access)
        #expect(result.row.status.contains("渡した"))
        #expect(result.command == nil)
    }

    @Test func selectionAndAnImmediateSecondTapDoNotSubmit() throws {
        let (chosen, effects) = AppMediator.reduce(try reviewing(), .approval(.choose(id, .once)), wallNow: now)
        #expect(answers(effects).isEmpty)
        let confirm = try #require(AppProps.root(chosen, calendar: .current, now: now).approvals?.detail?.confirm)
        #expect(confirm.label.contains("しだ"))
        #expect(answers(AppMediator.reduce(chosen, confirm.event, monotonicNow: 0.1, wallNow: now).1).isEmpty)
        #expect(answers(AppMediator.reduce(chosen, confirm.event, monotonicNow: 1, wallNow: now).1) == [.once])
    }

    @Test func alwaysNeedsTheScopeCheckedAgainAfterChangingChoice() throws {
        var state = try reviewing()
        for action: ApprovalEvent in [.choose(id, .always), .checkScope(id), .choose(id, .deny), .choose(id, .always)] {
            state = AppMediator.reduce(state, .approval(action), wallNow: now).0
        }
        let confirm = AppEvent.approval(.confirm(id, .always))
        #expect(answers(AppMediator.reduce(state, confirm, monotonicNow: 1, wallNow: now).1).isEmpty)
        let checked = AppMediator.reduce(state, .approval(.checkScope(id)), wallNow: now).0
        #expect(answers(AppMediator.reduce(checked, confirm, monotonicNow: 1, wallNow: now).1) == [.always])
    }

    @Test func deadlineReadsTheStatusInsteadOfSendingEvenBeforeTheClockTick() throws {
        let state = AppMediator.reduce(try reviewing(), .approval(.choose(id, .once)), wallNow: now).0
        let (_, effects) = AppMediator.reduce(state, .approval(.confirm(id, .once)), monotonicNow: 1, wallNow: now.addingTimeInterval(3600))
        #expect(answers(effects).isEmpty)
        _ = try detailRequest(effects)
    }

    @Test func anotherDeviceAnswerReplacesTheSelectionWithAReceipt() throws {
        let chosen = AppMediator.reduce(try reviewing(), .approval(.choose(id, .once)), wallNow: now).0
        let update = try #require(HouseStreamMessage.decode(.init(event: "approvals", data: "{}")))
        let (refreshing, effects) = AppMediator.reduce(chosen, .streamMessage(1, update), wallNow: now)
        let request = try detailRequest(effects)
        let result = request.decode(status: 200, body: detail(#""status":"running","choice":"always","answered_at":"2030-01-01T00:01:00Z""#))
        let updated = AppMediator.reduce(refreshing, .requestFinished(1, request, result), wallNow: now).0
        let props = try #require(AppProps.root(updated, calendar: .current, now: now).approvals?.detail)
        #expect(props.receipt?.answer == "いつも許しました")
        #expect(props.confirm == nil)
        #expect(answers(AppMediator.reduce(updated, .approval(.confirm(id, .once)), monotonicNow: 1, wallNow: now).1).isEmpty)
    }

    @Test func submittingTwiceWhileSendingOnlySendsOnce() throws {
        let chosen = AppMediator.reduce(try reviewing(), .approval(.choose(id, .deny)), wallNow: now).0
        let confirm = AppEvent.approval(.confirm(id, .deny))
        let (sending, first) = AppMediator.reduce(chosen, confirm, monotonicNow: 1, wallNow: now)
        let (_, second) = AppMediator.reduce(sending, confirm, monotonicNow: 2, wallNow: now)
        #expect(answers(first + second) == [.deny])
    }

    @Test func unconfirmedAnswerRequiresFreshPendingAndANewChoice() throws {
        let chosen = AppMediator.reduce(try reviewing(), .approval(.choose(id, .once)), wallNow: now).0
        let confirm = AppEvent.approval(.confirm(id, .once))
        let sending = AppMediator.reduce(chosen, confirm, monotonicNow: 1, wallNow: now).0
        let (checking, effects) = AppMediator.reduce(sending, .requestFinished(1, .answerApproval(id, .once), .failed(status: 503, reason: nil)), wallNow: now)
        let request = try detailRequest(effects)
        let failed = AppMediator.reduce(checking, .requestFinished(1, request, .failed(status: 503, reason: nil)), wallNow: now).0
        let desk = try #require(AppProps.root(failed, calendar: .current, now: now).approvals)
        #expect(desk.detail == nil)
        let attempt = AppMediator.reduce(failed, .approval(.choose(id, .once)), wallNow: now).0
        #expect(answers(AppMediator.reduce(attempt, confirm, monotonicNow: 2, wallNow: now).1).isEmpty)
        let (retrying, retry) = AppMediator.reduce(failed, try #require(desk.reload).event, wallNow: now)
        #expect(AppProps.root(retrying, calendar: .current, now: now).approvals?.reload == nil)
        let get = try detailRequest(retry)
        let (pending, refresh) = AppMediator.reduce(retrying, .requestFinished(1, get, get.decode(status: 200, body: detail())), wallNow: now)
        #expect(answers(effects + refresh + AppMediator.reduce(pending, confirm, monotonicNow: 2, wallNow: now).1).isEmpty)
        #expect(AppProps.root(pending, calendar: .current, now: now).approvals?.detail?.choices.count == 3)
    }

    @Test func openingTheDeskStopsReportingTheCoveredRoomUntilReturningHome() throws {
        let active = AppMediator.reduce(try inbox(opening), .sceneActive(true)).0
        let room = ConversationRef.room("room")
        let talking = AppMediator.reduce(active, .conversationOpened(room)).0
        let (desk, hidden) = AppMediator.reduce(talking, .approval(.open))
        #expect(hidden.contains(.houseRequest(origin, generation: 1, .view(nil, connection: "tab"))))
        let (_, restored) = AppMediator.reduce(desk, .tabSelected(.home))
        #expect(restored.contains(.houseRequest(origin, generation: 1, .view(room, connection: "tab"))))
    }

    @Test func disablingApprovalsReturnsToTheLastRoomEvenAfterADM() throws {
        let room = AppMediator.reduce(try inbox(opening), .conversationOpened(.room("room"))).0
        let dm = AppMediator.reduce(room, .conversationOpened(.dm("fern"))).0
        let desk = AppMediator.reduce(dm, .approval(.open)).0
        let (loading, effects) = AppMediator.reduce(desk, .approval(.reload))
        let request = try listRequest(effects)
        let data = Data(#"{"enabled":false,"pending":[],"history":[],"access":{"pending":[],"history":[],"unavailable":[]}}"#.utf8)
        let closed = AppMediator.reduce(loading, .requestFinished(1, request, request.decode(status: 200, body: data))).0
        #expect(AppProps.root(closed, calendar: .current).tabs?.selected == .home)
        #expect(AppProps.root(closed, calendar: .current).talk?.title == "居間")
    }

    @Test func switchingToDMsClosesTheDesk() throws {
        let desk = AppMediator.reduce(try inbox(opening), .approval(.open)).0
        let list = AppMediator.reduce(desk, .tabSelected(.dm)).0
        #expect(AppProps.root(list, calendar: .current).approvals == nil)
    }

    @Test func aMissingApprovalListOffersARetry() throws {
        let (online, effects) = AppMediator.reduce(opening, .streamMessage(1, .ready(connection: "tab", house: try home)))
        let failed = AppMediator.reduce(online, .requestFinished(1, try listRequest(effects), .failed(status: 404, reason: nil))).0
        #expect(AppProps.root(failed, calendar: .current).approvalRetry?.event == .approval(.reload))
    }

    @Test func theTabsOfferApprovalsAlongsideDMs() throws {
        let state = AppMediator.reduce(try inbox(opening), .tabSelected(.dm)).0
        let props = AppProps.root(state, calendar: .current, now: now)
        #expect(props.tabs?.approvals != nil)
        #expect(props.dmList != nil)
        let opened = AppMediator.reduce(state, .tabSelected(.approvals)).0
        #expect(AppProps.root(opened, calendar: .current).approvals?.rows.count == 1)
    }

    @Test func newArrivalBannerNamesTheRequesterButNotTheRequest() throws {
        let empty = try inbox(opening, pending: false)
        let updated = try inbox(empty)
        let banner = try #require(AppProps.root(updated, calendar: .current, now: now).approvalBanner)
        #expect(banner.message == "しだから承認の依頼です")
        let later = AppMediator.reduce(updated, banner.dismiss.event).0
        #expect(AppProps.root(later, calendar: .current, now: now).approvalBanner == nil)
        let entry = try #require(AppProps.root(later, calendar: .current, now: now).tabs?.approvals)
        #expect(entry.count == "1")
        #expect(entry.urgent)
    }

    @Test func delayedApprovalTapClosesSettingsAndRemovalSoTheTabBarIsAvailable() throws {
        let scope = HousePushScope(origin: origin, recipientID: "owner")
        let waiting = AppMediator.reduce(opening, .pushInspected(.init(scope: scope, target: .approvals), .tap)).0
        let settings = AppMediator.reduce(waiting, .settingsOpened).0
        let confirming = AppMediator.reduce(settings, .removeRequested).0
        let opened = AppProps.root(try inbox(confirming), calendar: .current)
        #expect(opened.tabs?.selected == .approvals)
        #expect(!opened.showingSettings && opened.alert == nil)
    }

    @Test func tappingAnApprovalWaitsForTheCurrentOwnersInboxAndNeverAnswers() throws {
        let scope = HousePushScope(origin: origin, recipientID: "owner")
        let (waiting, effects) = AppMediator.reduce(opening, .pushInspected(.init(scope: scope, target: .approvals), .tap))
        #expect(AppProps.root(waiting, calendar: .current).approvals == nil)
        #expect(answers(effects).isEmpty)
        let props = try #require(AppProps.root(try inbox(waiting), calendar: .current).approvals)
        #expect(props.detail == nil)
        #expect(props.rows.count == 1)
    }

    @Test(arguments: ["other", "owner"])
    func notificationsForAnotherPersonOrHouseCannotOpenTheDesk(_ person: String) throws {
        let scope = HousePushScope(origin: person == "owner" ? URL(string: "https://other.example.com")! : origin, recipientID: person)
        let waiting = AppMediator.reduce(opening, .pushInspected(.init(scope: scope, target: .approvals), .tap)).0
        let state = try inbox(waiting)
        #expect(AppProps.root(state, calendar: .current).approvals == nil)
    }

    @Test func anApprovalTapWhileChoosingReturnsToTheListWithoutSubmitting() throws {
        let chosen = AppMediator.reduce(try reviewing(), .approval(.choose(id, .once)), wallNow: now).0
        let scope = HousePushScope(origin: origin, recipientID: "owner")
        let (state, effects) = AppMediator.reduce(chosen, .pushInspected(.init(scope: scope, target: .approvals), .tap))
        let desk = try #require(AppProps.root(state, calendar: .current, now: now).approvals)
        #expect(desk.rows.count == 1)
        #expect(answers(effects).isEmpty)
    }

    @Test func stalePendingCannotUndoAReceipt() throws {
        let (first, initial) = AppMediator.reduce(try reviewing(), .streamMessage(1, .approvals), wallNow: now)
        let (second, refresh) = AppMediator.reduce(first, .streamMessage(1, .approvals), wallNow: now)
        let old = try detailRequest(initial)
        let latest = try detailRequest(refresh)
        let receipt = latest.decode(status: 200, body: detail(#""status":"expired","finished_at":"2030-01-01T01:00:00Z","delivery":{"status":"pending"}"#))
        let updated = AppMediator.reduce(second, .requestFinished(1, latest, receipt), wallNow: now).0
        let late = AppMediator.reduce(updated, .requestFinished(1, old, old.decode(status: 200, body: detail())), wallNow: now).0
        #expect(AppProps.root(late, calendar: .current, now: now).approvals?.detail?.receipt?.answer == "回答期限切れで自動で断りました")
    }

    @Test func anEarlierInboxFailureCannotDiscardATapDuringReconnect() throws {
        let (online, effects) = AppMediator.reduce(opening, .streamMessage(1, .ready(connection: "one", house: try home)))
        let failed = AppMediator.reduce(online, .requestFinished(1, try listRequest(effects), .failed(status: 503, reason: nil))).0
        let reconnecting = AppMediator.reduce(failed, .connectionEnded(1, .failed)).0
        let scope = HousePushScope(origin: origin, recipientID: "owner")
        let tapped = AppMediator.reduce(reconnecting, .pushInspected(.init(scope: scope, target: .approvals), .tap)).0
        let fetched = AppMediator.reduce(tapped, .houseFetched(2, try home)).0
        let ready = try inbox(fetched, generation: 2)
        #expect(AppProps.root(ready, calendar: .current).approvals?.rows.count == 1)
    }

    @Test func anAlertBeforeTheSSEOpensPendingEvenIfTheCachedListIsEmpty() throws {
        let scope = HousePushScope(origin: origin, recipientID: "owner")
        let empty = try inbox(opening, pending: false)
        let tapped = AppMediator.reduce(empty, .pushInspected(.init(scope: scope, target: .approvals), .tap)).0
        let updated = try inbox(tapped)
        #expect(AppProps.root(updated, calendar: .current).approvals?.rows.first?.id == id)
    }

    @Test(arguments: ["{}", #"{"scope":"  "}"#])
    func cannotOfferAlwaysWithoutAScope(_ always: String) {
        let result = HouseRequest.approval(id, ticket: 1).decode(status: 200, body: detail(always: always))
        guard case .failed = result else { Issue.record("Missing scope accepted"); return }
    }

    @Test func approvalPreviewIsNotAConversationOrAnAction() throws {
        let data = Data(#"{"origin":"https://house.example.com","recipient_id":"owner","agent":"しだ","source":"Calendar","count":2,"expires_at":"2030-01-01T01:00:00Z"}"#.utf8)
        let scope = HousePushScope(origin: origin, recipientID: "owner")
        let preview = try #require(HousePushPreview.decode(data, for: scope, kind: .approval))
        #expect(preview.title == "承認待ち 2 件")
        #expect(preview.body?.hasPrefix("しだ・Calendar　回答期限 ") == true)
        #expect(preview.communication == nil)
        #expect(preview.destination.target == .approvals)
    }

    @Test func answerSendsOnlyTheChoiceWithoutRoomMembership() throws {
        let endpoint = try #require(HouseRequest.answerApproval(id, .deny).endpoint(at: origin, token: "demo"))
        #expect(endpoint.method == "POST")
        #expect(endpoint.url.path == "/api/approvals/\(id)/answer")
        #expect(endpoint.headers["X-House-Connection"] == nil)
        #expect(endpoint.body == Data(#"{"choice":"deny"}"#.utf8))
    }

    @Test func detailOfAnotherRequestCannotBeUsedToAnswer() {
        let result = HouseRequest.approval("other", ticket: 1).decode(status: 200, body: detail())
        guard case .failed = result else { Issue.record("Accepted the wrong approval"); return }
    }
}
