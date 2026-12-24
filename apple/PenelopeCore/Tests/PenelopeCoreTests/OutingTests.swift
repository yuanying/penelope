import Foundation
import Testing

@testable import PenelopeCore

struct OutingTests {
    private let origin = URL(string: "https://example.com")!
    private let sky = ResidentRef(kind: .agent, id: "sky")

    @Test func theFloorDockOpensTheSharedOutingAndShowsItsUnreadCount() throws {
        let floor = try floor(ready())
        #expect(floor.dock?.room == "外出先・海辺")
        #expect(floor.dock?.unread?.text == "2")
    }

    @Test func aCompanionReceivesDMsOutsideTheSharedOuting() throws {
        let direct = AppMediator.reduce(try ready(), .conversationOpened(.dm("sky"))).0
        let talk = try #require(props(direct).talk)
        let draft = AppMediator.reduce(direct, .messageChanged(.dm("sky"), "内緒")).0
        let (_, effects) = AppMediator.reduce(draft, .sendMessage(.dm("sky")))
        #expect(effects.contains(.houseRequest(origin, generation: 1, .say(.dm("sky"), connection: "phone", text: "内緒", to: []))))
        #expect(talk.composer != nil)
        #expect(talk.privacy == "DM・そらだけに送信　外出先の会話には出ません")
    }

    @Test func anOutingJoinArrivingOverSSEAppearsAsAJoinInTheSharedConversation() throws {
        let state = AppMediator.reduce(try ready(), .conversationOpened(.outing)).0
        let event = try #require(HouseStreamMessage.decode(.init(event: "outing", data: row(owner: "me"))))
        let updated = AppMediator.reduce(state, .streamMessage(1, event)).0
        #expect(props(updated).talk?.timeline.rows.first?.movement == "そら が合流しました")
    }

    @Test func theFloorListsCompanionsOnlyUnderTheOwner() throws {
        let floor = try floor(ready())
        #expect(floor.awayParty?.companions.map(\.name) == ["そら", "アキ"])
        #expect(floor.away.isEmpty)
    }

    @Test func anOutingMessageCanAddressOneOfSeveralCompanions() throws {
        let state = AppMediator.reduce(try ready(), .conversationOpened(.outing)).0
        let writing = AppMediator.reduce(state, .messageChanged(.outing, "海へ行こう")).0
        let addressed = AppMediator.reduce(writing, .toggleRecipient(.outing, "aki")).0
        let (_, effects) = AppMediator.reduce(addressed, .sendMessage(.outing))
        #expect(effects.contains(.houseRequest(origin, generation: 1,
            .say(.outing, connection: "phone", text: "海へ行こう", to: ["aki"]))))
    }

    @Test func aVisibleOutingRowIsMarkedReadInTheOuting() throws {
        let state = AppMediator.reduce(try ready(), .conversationOpened(.outing)).0
        let page = try HouseHistory.decode(Data("{\"events\":[\(row(owner: "me"))]}".utf8))
        let loaded = AppMediator.reduce(state, .requestFinished(1, .history(.outing, before: nil), .history(page))).0
        let (_, effects) = AppMediator.reduce(loaded, .rowsVisible(.outing, ["joined"]))
        #expect(effects.contains(.houseRequest(origin, generation: 1, .read(.outing, through: "joined"))))
    }

    @Test func outingRowsFromAnotherOwnerDoNotAppearInThisHistory() throws {
        let state = AppMediator.reduce(try ready(), .conversationOpened(.outing)).0
        let page = try HouseHistory.decode(Data("{\"events\":[\(row(owner: "other"))]}".utf8))
        let loaded = AppMediator.reduce(state, .requestFinished(1, .history(.outing, before: nil), .history(page))).0
        #expect(props(loaded).talk?.timeline.rows.isEmpty == true)
    }

    @Test func removingTheLastCompanionLeavesTheOutingOnScreenButReadOnly() throws {
        let state = AppMediator.reduce(try ready(), .conversationOpened(.outing)).0
        let closed = AppMediator.reduce(state, .streamMessage(1, .house(try snapshot(open: false)))).0
        let talk = try #require(props(closed).talk)
        #expect(talk.title == "外出先")
        #expect(talk.composer == nil)
    }

    @Test func closingTheOutingWhileTheRosterIsOpenAdvertisesItsHistoryAsVisible() throws {
        let state = AppMediator.reduce(try ready(), .conversationOpened(.outing)).0
        let roster = AppMediator.reduce(state, .roomResidents(true)).0
        let (_, effects) = AppMediator.reduce(roster, .streamMessage(1, .house(try snapshot(open: false))))
        #expect(effects.contains(.houseRequest(origin, generation: 1, .view(.outing, connection: "phone"))))
    }

    @Test func returningWhileViewingTheOutingOpensTheRoomConversation() throws {
        let state = AppMediator.reduce(try ready(), .conversationOpened(.outing)).0
        let returned = AppMediator.reduce(state, .streamMessage(1, .house(try snapshot(open: false, atHome: true)))).0
        #expect(props(returned).talk?.title == "居間")
    }

    @Test func aColdOutingNotificationOpensItsHistoryEvenIfTheFirstSnapshotShowsARoom() throws {
        let opening = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true)).0
        let destination = HousePushDestination(scope: .init(origin: origin, recipientID: "me"), conversation: .outing)
        let waiting = AppMediator.reduce(opening, .pushInspected(destination, .tap)).0
        let home = try snapshot(open: false, atHome: true)
        let loaded = AppMediator.reduce(waiting, .streamMessage(1, .ready(connection: "phone", house: home))).0
        #expect(props(loaded).talk?.title == "外出先")
    }

    @Test func anOutingNotificationCanOpenClosedHistoryAfterReturningHome() throws {
        let home = try ready(snapshot(open: false, atHome: true))
        let destination = HousePushDestination(scope: .init(origin: origin, recipientID: "me"), conversation: .outing)
        let (state, effects) = AppMediator.reduce(home, .pushInspected(destination, .tap))
        #expect(props(state).talk?.title == "外出先")
        #expect(effects.contains(.houseRequest(origin, generation: 1, .history(.outing, before: nil))))
    }

    @Test func aRefusedCompanionRequestExplainsThatTheDeploymentDoesNotSupportOutings() throws {
        let available = try ready(snapshot(open: false))
        let profile = AppMediator.reduce(available, .profileOpened(sky)).0
        let action = try #require(props(profile).profileSheet?.companion?.action)
        let (pending, effects) = AppMediator.reduce(profile, action.event)
        let request = HouseRequest.companion("sky", together: true)
        #expect(effects.contains(.houseRequest(origin, generation: 1, request)))
        let refused = AppMediator.reduce(pending, .requestFinished(1, request, .failed(status: 409, reason: "deployment-unsupported"))).0
        #expect(props(refused).profileSheet?.companion?.note?.contains("対応していません") == true)
    }

    @Test func theHouseConfirmingCompanionshipClearsAnEarlierTimeoutNotice() throws {
        let available = try ready(snapshot(open: false))
        let profile = AppMediator.reduce(available, .profileOpened(sky)).0
        let pending = AppMediator.reduce(profile, .companionChanged("sky", together: true)).0
        let request = HouseRequest.companion("sky", together: true)
        let timedOut = AppMediator.reduce(pending, .requestFinished(1, request, .failed(status: nil, reason: nil))).0
        let confirmed = AppMediator.reduce(timedOut, .streamMessage(1, .house(try snapshot()))).0
        #expect(props(confirmed).profileSheet?.companion?.note == nil)
    }

    @Test func onlyCompanionsStillAwayAreNamedWhenReturningToAFullRoom() throws {
        let state = try ready()
        let pending = AppMediator.reduce(state, .enterRoom("living")).0
        let departure = try snapshot(open: false, atHome: true)
        let returned = AppMediator.reduce(pending, .requestFinished(1, .enter("living", connection: "phone"), .entered(departure))).0
        #expect(props(returned).talk?.notice == "居間は満員だったので、アキは一緒に入れず、出かけたままです。")
    }

    private func props(_ state: AppState) -> RootProps { AppProps.root(state, calendar: .current) }

    private func floor(_ state: AppState) throws -> FloorProps {
        guard case .floor(let floor) = props(state).screen else { throw MissingFloor() }
        return floor
    }

    private struct MissingFloor: Error {}

    private func ready(_ house: HouseSnapshot? = nil) throws -> AppState {
        let opening = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true)).0
        let active = AppMediator.reduce(opening, .sceneActive(true)).0
        return AppMediator.reduce(active, .streamMessage(1, .ready(connection: "phone", house: try house ?? snapshot()))).0
    }

    private func snapshot(open: Bool = true, atHome: Bool = false) throws -> HouseSnapshot {
        let me = #"{"id":"me","name":"ひと","kind":"person"}"#
        let sky = #"{"id":"sky","name":"そら","kind":"agent"}"#
        let aki = #"{"id":"aki","name":"アキ","kind":"agent"}"#
        let occupants = atHome ? "\(me),\(sky)" : ""
        let away = atHome ? aki : "\(me),\(sky),\(aki)"
        let companions = open ? #"["sky","aki"]"# : "[]"
        let outing = atHome ? "null" : "{\"location\":{\"place\":\"海辺\",\"measured_at\":\"2030-01-01T08:00:00Z\"},\"companions\":\(companions)}"
        return try HouseSnapshot.decode(Data("""
            {"name":"家","you":\(me),"rooms":[{"id":"living","name":"居間","description":"","capacity":2,"occupants":[\(occupants)]}],
             "away":[\(away)],"direct":[{"agent_id":"sky","resident":true,"paused":false,"sleeping":false,"connected":true,"send":"ready","outing":\(open)}],
             "unread":{"rooms":{},"dms":{},"outing":2,"badge":5},"location_sharing":{"outing":\(outing)},
             "outing_chat":{"owner_id":"me","open":\(open)}}
            """.utf8))
    }

    private func row(owner: String) -> String {
        """
        {"id":"joined","seq":1,"kind":"join","occurred_at":"2030-01-01T08:00:00Z",
         "actor":{"id":"sky","name":"そら","kind":"agent"},"outing":{"owner_id":"\(owner)"}}
        """
    }
}
