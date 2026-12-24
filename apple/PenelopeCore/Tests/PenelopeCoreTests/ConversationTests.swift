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
         "direct":[{"agent_id":"sky","resident":true,"paused":false,"send":"ready","sleeping":true,"connected":true}],"unread":{"rooms":{},"dms":{},"badge":0}}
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

    @Test func earlyReactionWinsOverOlderHistoryWithoutCreatingARow() throws {
        var state = open(room)
        let update = try #require(HouseStreamMessage.decode(.init(event: "reaction", data: """
            {"kind":"reaction","id":"one","seq":8,"conversation":{"kind":"room","room_id":"living"},
             "reaction_version":3,"reactions":[{"emoji":"coffee","count":1,"mine":true,
             "actors":[{"kind":"person","id":"me","name":"あおい"}]}]}
            """)))
        state = AppMediator.reduce(state, .streamMessage(1, update)).0
        #expect(try talk(state).timeline.rows.isEmpty)
        state = AppMediator.reduce(state, .requestFinished(1, .history(room, before: nil),
            .history(.init(events: [try speech(room, id: "one", seq: 8, version: 1)], before: nil)))).0
        #expect(try talk(state).timeline.rows.first?.reactions.map(\.emoji) == ["☕"])
    }

    @Test func reconnectRefreshesOlderChipsAndAcceptsARestoredVersion() throws {
        var state = open(room)
        let old = try speech(room, id: "old", seq: 2, version: 9, mine: true)
        let latest = try speech(room, id: "latest", seq: 10, version: 0)
        state = AppMediator.reduce(state, .requestFinished(1, .history(room, before: nil),
            .history(.init(events: [old, latest], before: nil)))).0
        state = AppMediator.reduce(state, .connectionEnded(1, .failed)).0
        state = AppMediator.reduce(state, .streamMessage(2, .ready(connection: "next", house: home))).0
        #expect(try talk(state).timeline.rows.first?.reactions.map(\.emoji) == ["☕"])
        let (firstPage, next) = AppMediator.reduce(state, .requestFinished(2, .history(room, before: nil),
            .history(.init(events: [latest], before: "latest"))))
        #expect(next.contains(.houseRequest(origin, generation: 2, .history(room, before: "latest"))))
        let (restored, _) = AppMediator.reduce(firstPage, .requestFinished(2, .history(room, before: "latest"),
            .history(.init(events: [try speech(room, id: "old", seq: 2, version: 1)], before: nil))))
        #expect(try talk(restored).timeline.rows.first?.reactions.isEmpty == true)
    }

    @Test(arguments: [ConversationRef.dm("sky"), .outing], [false, true])
    func togglingSendsAnExplicitAddOrRemoveEvenInReadOnlyConversations(ref: ConversationRef, mine: Bool) throws {
        var readOnly = home
        readOnly.direct[0].send = .unsupported
        readOnly.outingChat = .init(ownerId: home.you.id, open: false)
        let state = AppMediator.reduce(open(ref, house: readOnly), .streamMessage(1, .conversation(
            try speech(ref, id: "one", seq: 8, delivery: "delivered", version: 1, mine: mine)))).0
        let (_, effects) = AppMediator.reduce(state, .toggleReaction(ref, "one", "coffee"))
        #expect(effects.contains(.houseRequest(origin, generation: 1, .reaction(ref, "one", "coffee", adding: !mine))))
    }

    @Test(arguments: [false, true])
    func peekingIntoAnotherRoomDoesNotSendReactionChanges(mine: Bool) throws {
        let peeked = ConversationRef.room("den")
        let state = AppMediator.reduce(open(peeked), .streamMessage(1, .conversation(
            try speech(peeked, id: "one", seq: 8, version: 1, mine: mine)))).0
        let (_, effects) = AppMediator.reduce(state, .toggleReaction(peeked, "one", "coffee"))
        #expect(!effects.contains(.houseRequest(origin, generation: 1, .reaction(peeked, "one", "coffee", adding: !mine))))
    }

    @Test func aRefusedReactionRestoresTheChipAndExplainsTheFailure() throws {
        let state = AppMediator.reduce(open(room), .streamMessage(1, .conversation(
            try speech(room, id: "one", seq: 8, version: 1)))).0
        let (optimistic, _) = AppMediator.reduce(state, .toggleReaction(room, "one", "coffee"))
        #expect(try talk(optimistic).timeline.rows.first?.reactions.first?.mine == true)
        let (refused, _) = AppMediator.reduce(optimistic, .requestFinished(1, .reaction(room, "one", "coffee", adding: true),
            .failed(status: 409, reason: "reaction-limit")))
        let row = try #require(talk(refused).timeline.rows.first)
        #expect(row.reactions.isEmpty)
        #expect(row.reactionNotice?.text == "1 つの発言に付けられるのは 1 人 10 個までです。どれかを外すと付けられます。")
    }

    @Test func aNewerHouseUpdateIsVisibleIfTheEditEchoArrivedBeforeHTTPFinishes() throws {
        let state = AppMediator.reduce(open(room), .streamMessage(1, .conversation(
            try speech(room, id: "one", seq: 8, version: 1)))).0
        let (optimistic, _) = AppMediator.reduce(state, .toggleReaction(room, "one", "coffee"))
        let (echoed, _) = AppMediator.reduce(optimistic, .streamMessage(1, .reaction(.init(id: "one", seq: 8,
            conversation: room, reactions: [.init(emoji: "coffee", count: 1, actors: [home.you], mine: true)], reactionVersion: 2))))
        let (removed, _) = AppMediator.reduce(echoed, .streamMessage(1, .reaction(.init(id: "one", seq: 8,
            conversation: room, reactions: [], reactionVersion: 3))))
        #expect(try talk(removed).timeline.rows.first?.reactions.isEmpty == true)
    }

    @Test(arguments: [false, true])
    func aSecondTapKeepsItsStateThroughALateEcho(firstRequestFinished: Bool) throws {
        let state = AppMediator.reduce(open(room), .streamMessage(1, .conversation(
            try speech(room, id: "one", seq: 8, version: 1)))).0
        let add = HouseRequest.reaction(room, "one", "coffee", adding: true)
        let remove = AppEffect.houseRequest(origin, generation: 1, .reaction(room, "one", "coffee", adding: false))
        let (adding, _) = AppMediator.reduce(state, .toggleReaction(room, "one", "coffee"))
        let beforeTap = firstRequestFinished ? AppMediator.reduce(adding, .requestFinished(1, add, .done)).0 : adding
        let (tapped, tapEffects) = AppMediator.reduce(beforeTap, .toggleReaction(room, "one", "coffee"))
        #expect(tapEffects.contains(remove) == firstRequestFinished)
        let (removing, completionEffects) = firstRequestFinished ? (tapped, []) : AppMediator.reduce(tapped, .requestFinished(1, add, .done))
        #expect(completionEffects.contains(remove) == !firstRequestFinished)
        let (finished, _) = AppMediator.reduce(removing, .requestFinished(1, .reaction(room, "one", "coffee", adding: false), .done))
        let (lateEcho, _) = AppMediator.reduce(finished, .streamMessage(1, .reaction(.init(id: "one", seq: 8,
            conversation: room, reactions: [.init(emoji: "coffee", count: 1, actors: [home.you], mine: true)], reactionVersion: 2))))
        #expect(try talk(lateEcho).timeline.rows.first?.reactions.isEmpty == true)
    }

    @Test func retryRepeatsTheFailedIntentAfterAnotherScreenHasAlreadyAppliedIt() throws {
        let state = AppMediator.reduce(open(room), .streamMessage(1, .conversation(
            try speech(room, id: "one", seq: 8, version: 1)))).0
        let add = HouseRequest.reaction(room, "one", "coffee", adding: true)
        let (pending, _) = AppMediator.reduce(state, .toggleReaction(room, "one", "coffee"))
        let (failed, _) = AppMediator.reduce(pending, .requestFinished(1, add, .failed(status: 503, reason: nil)))
        let (updated, _) = AppMediator.reduce(failed, .streamMessage(1, .reaction(.init(id: "one", seq: 8,
            conversation: room, reactions: [.init(emoji: "coffee", count: 1, actors: [home.you], mine: true)], reactionVersion: 2))))
        let retry = try #require(try talk(updated).timeline.rows.first?.reactionNotice?.retry)
        let (_, effects) = AppMediator.reduce(updated, retry.event)
        #expect(effects.contains(.houseRequest(origin, generation: 1, add)))
    }

    @Test func thePeopleSheetQuotesRenderedSpeechOnOneLine() throws {
        let speech = try #require(HouseStreamMessage.decode(.init(event: "room", data: #"""
            {"id":"one","seq":8,"kind":"speech","actor":{"id":"me","name":"あおい","kind":"person"},
             "occurred_at":"2030-01-01T08:04:00.000Z","text":"**ほうじ茶**\n\n:coffee:","room":{"id":"living"},
             "reaction_version":1,"reactions":[]}
            """#)))
        let (shown, _) = AppMediator.reduce(open(room), .streamMessage(1, speech))
        let (people, _) = AppMediator.reduce(shown, .reactionPeopleOpened(room, "one", emoji: "coffee"))
        guard case .people(let sheet) = try talk(people).reactionSheet else { throw MissingTalk() }
        #expect(sheet.quote == "あおい「ほうじ茶 ☕」")
    }

    @Test func aSuccessfulRequestDoesNotMaskTheHouseForeverWithoutAnEcho() throws {
        let state = AppMediator.reduce(open(room), .streamMessage(1, .conversation(
            try speech(room, id: "one", seq: 8, version: 1)))).0
        let (optimistic, _) = AppMediator.reduce(state, .toggleReaction(room, "one", "coffee"))
        let (accepted, effects) = AppMediator.reduce(optimistic, .requestFinished(1, .reaction(room, "one", "coffee", adding: true), .done))
        let expiry = try #require(effects.compactMap { effect -> AppEvent? in
            if case .waitForReactionEcho(let ref, let id, let emoji, let ticket) = effect {
                return .reactionEchoExpired(ref, id, emoji, ticket: ticket)
            }
            return nil
        }.first)
        let (settled, _) = AppMediator.reduce(accepted, expiry)
        #expect(try talk(settled).timeline.rows.first?.reactions.isEmpty == true)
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

    @Test func detachingAnAgentKeepsTheirFaceAndNameInRoomHistory() throws {
        var detached = home
        detached.direct[0].agent = detached.away.removeFirst()
        detached.direct[0].resident = false
        let history = try HouseHistory.decode(Data("""
            {"events":[
             {"id":"two","seq":2,"kind":"speech","room":{"id":"living"},"actor":{"id":"sky","name":"そら","kind":"agent"},
              "text":"はい","expression":"happy","occurred_at":"2030-01-01T08:04:00Z"},
             {"id":"one","seq":1,"kind":"speech","room":{"id":"living"},"actor":{"id":"me","name":"あおい","kind":"person"},
              "text":"いる？","to":["sky"],"occurred_at":"2030-01-01T08:03:00Z"}]}
            """.utf8))
        let state = AppMediator.reduce(open(room, house: detached),
            .requestFinished(1, .history(room, before: nil), .history(history))).0
        let rows = try talk(state).timeline.rows
        #expect(rows.first?.addresses == ["@そら"])
        #expect(rows.last?.avatar?.load == .mediaNeeded(.avatar(URL(string: "https://example.com/happy.png")!)))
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

    @Test func anUnknownSendValueKeepsTheFloorReadableAndTheDMReadOnly() throws {
        let updated = try HouseSnapshot.decode(Data("""
            {"name":"家","you":{"id":"me","name":"人","kind":"person"},"rooms":[],
             "away":[{"id":"sky","name":"そら","kind":"agent"}],
             "direct":[{"agent_id":"sky","resident":true,"paused":false,"send":"future","sleeping":false,"connected":true}],
             "unread":{"rooms":{},"dms":{},"badge":0}}
            """.utf8))
        #expect(try talk(open(dm, house: updated)).composer == nil)
    }

    @Test func aPausedAgentCannotReceiveTheDraftEvenIfSleeping() throws {
        let draft = AppMediator.reduce(open(dm), .messageChanged(dm, "内緒")).0
        let paused = try HouseSnapshot.decode(Data("""
            {"name":"家","you":{"id":"me","name":"人","kind":"person"},"rooms":[],"away":[],
             "direct":[{"agent_id":"sky","send":"ready","sleeping":true,"connected":true,"paused":true,
             "resident":false,"agent":{"id":"sky","kind":"agent","name":"そら"}}],
             "unread":{"rooms":{},"dms":{},"badge":0}}
            """.utf8))
        let state = AppMediator.reduce(draft, .streamMessage(1, .house(paused))).0
        #expect(try talk(state).status == "止まっています")
        #expect(speechRequest(AppMediator.reduce(state, .sendMessage(dm)).1) == nil)
    }

    @Test func reselectingHomeReturnsToTheFloorWithoutLeavingTheRoom() {
        let (floor, effects) = AppMediator.reduce(open(room), .tabSelected(.home))
        #expect(AppProps.root(floor, calendar: .current).talk == nil)
        #expect(!effects.contains(.houseRequest(origin, generation: 1, .leave(connection: "tab"))))
    }

    @Test func reselectingDMReturnsToTheDirectory() {
        let list = AppMediator.reduce(open(dm), .tabSelected(.dm)).0
        let props = AppProps.root(list, calendar: .current)
        #expect(props.tabs?.selected == .dm)
        #expect(props.talk == nil && props.dmList != nil)
    }

    @Test func switchingTabsKeepsTheDownloadedPhotoInTheRoom() throws {
        let json = """
            {"id":"shown","seq":7,"kind":"speech","room":{"id":"living"},"actor":{"id":"sky","name":"そら","kind":"agent"},
             "text":"庭","images":[{"id":"garden","name":"庭.png"}],"occurred_at":"2030-01-01T08:04:00Z"}
            """
        let row = try #require(HouseStreamMessage.decode(.init(event: "room", data: json)))
        let shown = AppMediator.reduce(open(room), .streamMessage(1, row)).0
        let loading = AppMediator.reduce(shown, .mediaNeeded(.attachment("garden"))).0
        let loaded = AppMediator.reduce(loading, .requestFinished(1, .media(.attachment("garden")), .media(png))).0
        let away = AppMediator.reduce(loaded, .tabSelected(.me)).0
        let back = AppMediator.reduce(away, .tabSelected(.home)).0
        #expect(try talk(back).timeline.rows.first?.images.first?.media.data == png)
    }

    @Test func returningHomeFromDMRestoresTheRoomAndItsPhoto() throws {
        let direct = AppMediator.reduce(attachPhoto(to: room), .conversationOpened(dm)).0
        let restored = AppMediator.reduce(direct, .tabSelected(.home)).0
        #expect(try talk(restored).id == "room:living")
        #expect(try talk(restored).composer?.images.map(\.name) == ["photo.png"])
    }

    @Test func roomNotificationSwitchesFromDMToHome() {
        let scope = HousePushScope(origin: origin, recipientID: "me")
        let event = AppEvent.pushInspected(.init(scope: scope, conversation: room), .tap)
        let props = AppProps.root(AppMediator.reduce(open(dm), event).0, calendar: .current)
        #expect(props.tabs?.selected == .home)
        #expect(props.talk?.id == "room:living")
    }

    @Test func homeBadgeCountsRoomsAndTheOutingButNotDMs() {
        var unread = home
        unread.unread.rooms = ["den": 3, "living": 1]
        unread.unread.outing = 2
        unread.unread.dms = ["sky": 7]
        let props = AppProps.root(open(dm, house: unread), calendar: .current)
        #expect(props.tabs?.homeUnread == "6")
    }

    @Test func openingTheDMDirectoryStopsAdvertisingTheRoomAsVisible() {
        let (_, effects) = AppMediator.reduce(open(room), .tabSelected(.dm))
        #expect(effects.contains(.houseRequest(origin, generation: 1, .view(nil, connection: "tab"))))
    }

    @Test func switchingTabsRestoresTheRoomDraftAndItsRecipientsWithoutLeakingThePrivateDraft() throws {
        var shared = home
        shared.rooms[0].occupants.append(shared.away.removeFirst())
        let draft = AppMediator.reduce(open(room, house: shared), .messageChanged(room, "みんなへ")).0
        let addressed = AppMediator.reduce(draft, .toggleRecipient(room, "sky")).0
        let list = AppMediator.reduce(addressed, .tabSelected(.dm)).0
        let direct = AppMediator.reduce(list, .conversationOpened(dm)).0
        let privateDraft = AppMediator.reduce(direct, .messageChanged(dm, "内緒")).0
        let restored = AppMediator.reduce(privateDraft, .tabSelected(.home)).0
        #expect(speechRequest(AppMediator.reduce(restored, .sendMessage(room)).1)
            == .say(room, connection: "tab", text: "みんなへ", to: ["sky"]))
        let reopened = AppMediator.reduce(restored, .tabSelected(.dm)).0
        #expect(try talk(reopened).composer?.text == "内緒")
        #expect(try talk(reopened).privacy == "DM・そらだけに送信　居間には出ません")
        #expect(speechRequest(AppMediator.reduce(reopened, .sendMessage(dm)).1)
            == .say(dm, connection: "tab", text: "内緒", to: []))
    }

    @Test func sendingRequestsTheEndBeforeTheMessageArrives() throws {
        let (draft, _) = AppMediator.reduce(open(room), .messageChanged(room, "こんにちは"))
        let (sending, _) = AppMediator.reduce(draft, .sendMessage(room))
        #expect(try talk(sending).timeline.scrollToEndRevision != talk(draft).timeline.scrollToEndRevision)
    }

    @Test func anOwnMessageRequestsTheEndWhenItAppears() throws {
        let state = open(room)
        let row = try speech(room, id: "mine", seq: 8)
        let (received, _) = AppMediator.reduce(state, .streamMessage(1, .conversation(row)))
        #expect(try talk(received).timeline.scrollToEndRevision != talk(state).timeline.scrollToEndRevision)
    }

    @Test func aResidentMessageDoesNotForceScrollingToTheEnd() throws {
        let state = open(room)
        let json = """
            {"id":"reply","seq":8,"kind":"speech","room":{"id":"living"},"actor":{"id":"sky","name":"そら","kind":"agent"},
             "text":"おはよう","occurred_at":"2030-01-01T08:04:00.000Z"}
            """
        let update = try #require(HouseStreamMessage.decode(.init(event: "room", data: json)))
        let (received, _) = AppMediator.reduce(state, .streamMessage(1, update))
        #expect(try talk(received).timeline.scrollToEndRevision == talk(state).timeline.scrollToEndRevision)
    }

    @Test func anOwnMessageAlreadyInHistoryDoesNotForceScrollingAgain() throws {
        let row = try speech(room, id: "mine", seq: 8)
        let (loaded, _) = AppMediator.reduce(open(room), .requestFinished(1, .history(room, before: nil),
            .history(.init(events: [row], before: nil))))
        let (replayed, _) = AppMediator.reduce(loaded, .streamMessage(1, .conversation(row)))
        #expect(try talk(replayed).timeline.scrollToEndRevision == talk(loaded).timeline.scrollToEndRevision)
    }

    @Test func anOwnMessageRecoveredAfterReconnectRequestsTheEnd() throws {
        let (loaded, _) = AppMediator.reduce(open(room), .requestFinished(1, .history(room, before: nil),
            .history(.init(events: [], before: nil))))
        let (offline, _) = AppMediator.reduce(loaded, .connectionEnded(1, .failed))
        let (online, _) = AppMediator.reduce(offline, .streamMessage(2, .ready(connection: "next", house: home)))
        let (caughtUp, _) = AppMediator.reduce(online, .requestFinished(2, .history(room, before: nil),
            .history(.init(events: [try speech(room, id: "mine", seq: 8)], before: nil))))
        #expect(try talk(caughtUp).timeline.scrollToEndRevision != talk(online).timeline.scrollToEndRevision)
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

    @Test func theRecipientMenuOffersOnlyOtherOccupantsOfTheRoom() throws {
        var occupied = home
        occupied.rooms[0].occupants.append(.init(id: "guest", name: "つき", kind: .agent))
        let (state, _) = AppMediator.reduce(open(room), .streamMessage(1, .house(occupied)))
        let picker = try #require(talk(state).composer?.recipients)
        #expect(picker.choices.map(\.id) == ["guest"])
    }

    @Test func theRecipientMenuMarksAChoiceUntilItIsToggledOff() throws {
        var occupied = home
        occupied.rooms[0].occupants.append(.init(id: "guest", name: "つき", kind: .agent))
        let (state, _) = AppMediator.reduce(open(room), .streamMessage(1, .house(occupied)))
        let choice = try #require(talk(state).composer?.recipients?.choices.first)
        let (selected, _) = AppMediator.reduce(state, choice.action.event)
        let marked = try #require(talk(selected).composer?.recipients?.choices.first)
        #expect(marked.selected)
        let (cleared, _) = AppMediator.reduce(selected, marked.action.event)
        #expect(try talk(cleared).composer?.recipients?.choices.first?.selected == false)
    }

    @Test func aWritableDirectConversationDoesNotOfferARecipientMenu() throws {
        let composer = try #require(talk(open(dm)).composer)
        #expect(composer.recipients == nil)
    }

    @Test func theRecipientMenuCannotBeOpenedWhileOffline() throws {
        let (offline, _) = AppMediator.reduce(open(room), .connectionEnded(1, .failed))
        let picker = try #require(talk(offline).composer?.recipients)
        #expect(!picker.enabled)
    }

    @Test func aCollapsedComposerOffersSendOnlyOnceTextIsEntered() throws {
        let empty = open(room)
        #expect(try talk(empty).composer?.showsSendWhenCollapsed == false)
        let (draft, _) = AppMediator.reduce(empty, .messageChanged(room, "こんにちは"))
        #expect(try talk(draft).composer?.showsSendWhenCollapsed == true)
    }

    @Test func aCollapsedComposerOffersSendWhenOnlyAnImageIsAttached() throws {
        #expect(try talk(attachPhoto(to: room)).composer?.showsSendWhenCollapsed == true)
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

    @Test func aFailedReadRetriesAfterReturningWithoutScrollingButNotWhileHidden() throws {
        let row = try speech(room, id: "shown", seq: 7)
        let loaded = AppMediator.reduce(open(room), .requestFinished(1, .history(room, before: nil),
            .history(.init(events: [row], before: nil)))).0
        let visible = AppMediator.reduce(loaded, .rowsVisible(room, ["shown"])).0
        let request = HouseRequest.read(room, through: "shown")
        let read = AppEffect.houseRequest(origin, generation: 1, request)
        let failed = AppMediator.reduce(visible, .requestFinished(1, request, .failed(status: 503, reason: nil))).0
        let away = AppMediator.reduce(failed, .conversationOpened(dm)).0
        let (hidden, tick) = AppMediator.reduce(away, .viewTick(1))
        #expect(!tick.contains(read))
        let back = AppMediator.reduce(hidden, .tabSelected(.home)).0
        #expect(AppMediator.reduce(back, .viewTick(1)).1.contains(read))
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

    @Test func attachmentsBeyondFourDoNotEnterTheDraft() throws {
        let ticket = UUID()
        let (reading, effects) = AppMediator.reduce(open(room), .importImages(room, ticket, count: 5))
        #expect(effects.contains(.readComposerImages(room, ticket, limit: 4)))
        let (state, _) = AppMediator.reduce(reading, .imagesImported(room, ticket,
            (1...4).map { .image(name: "photo-\($0).png", data: png, preview: png, longEdge: 1) }))
        let composer = try #require(talk(state).composer)
        #expect(composer.images.map(\.name) == ["photo-1.png", "photo-2.png", "photo-3.png", "photo-4.png"])
        #expect(composer.imageNotices.contains("画像は4枚まで添付できます。"))
    }

    @Test(arguments: [
        (Data(repeating: 0, count: 10 * 1024 * 1024 + 1), "画像は1枚10 MiBまでです。"),
        (Data("not an image".utf8), "PNG、JPEG、GIF、WebPの画像を選んでください。")
    ]) func rejectedImagesShowTheReasonWithoutEnteringTheDraft(data: Data, reason: String) throws {
        let ticket = UUID()
        let (reading, _) = AppMediator.reduce(open(room), .importImages(room, ticket, count: 1))
        let (state, _) = AppMediator.reduce(reading, .imagesImported(room, ticket,
            [.image(name: "photo.png", data: data, preview: png, longEdge: 1)]))
        let composer = try #require(talk(state).composer)
        #expect(composer.images.isEmpty)
        #expect(composer.imageNotices == [reason])
    }

    @Test func anAttachedImageDoesNotMakeBlankSpeechSendable() throws {
        let state = attachPhoto(to: room)
        let composer = try #require(talk(state).composer)
        #expect(composer.send.enabled == false)
        #expect(composer.imageNotices.contains("本文も書いてください。"))
        let (_, effects) = AppMediator.reduce(state, composer.send.event)
        #expect(!effects.contains { if case .houseRequest(_, _, .say) = $0 { return true }; return false })
    }

    @Test(arguments: [ConversationRef.room("living"), .dm("sky")])
    func sendingUploadsImageBytesAndNameAlongsideTheText(ref: ConversationRef) throws {
        let (draft, _) = AppMediator.reduce(attachPhoto(to: ref), .messageChanged(ref, "こんにちは"))
        let (sending, effects) = AppMediator.reduce(draft, .sendMessage(ref))
        let operation = try #require(speechRequest(effects))
        let body = try #require(operation.json)
        let json = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(json["text"] as? String == "こんにちは")
        #expect(json["images"] as? [[String: String]] == [["name": "photo.png", "data": "iVBORw0KGgo="]])
        #expect(try talk(sending).composer?.sendProgress == "画像1枚を送信中…")
    }

    @Test func changingSizeAfterImportAppliesToEveryImageInTheDraft() throws {
        let ticket = UUID()
        let (reading, _) = AppMediator.reduce(open(room), .importImages(room, ticket, count: 2))
        let (draft, _) = AppMediator.reduce(reading, .imagesImported(room, ticket, [
            .image(name: "one.png", data: png, preview: png, longEdge: 2200),
            .image(name: "two.png", data: png, preview: png, longEdge: 1800)
        ]))
        let composer = try #require(talk(draft).composer)
        let small = try #require(composer.imageSizes?.choices.first { $0.action.label.contains("1024") })
        let selected = AppMediator.reduce(draft, small.action.event).0
        let ready = AppMediator.reduce(selected, .messageChanged(room, "こんにちは")).0
        let (_, effects) = AppMediator.reduce(ready, .sendMessage(room))
        #expect(effects.contains(.prepareComposerImages(room, generation: 1, sendID: 1, [
            .render(.init(name: "one.png", data: png), as: .png, longEdge: 1024),
            .render(.init(name: "two.png", data: png), as: .png, longEdge: 1024)
        ])))
    }

    @Test func resizedSpeechUploadsThePreparedBytesInsteadOfTheOriginal() {
        let draft = attachPhoto(to: room, longEdge: 2000)
        let ready = AppMediator.reduce(draft, .messageChanged(room, "こんにちは")).0
        let (preparing, effects) = AppMediator.reduce(ready, .sendMessage(room))
        #expect(speechRequest(effects) == nil)
        let encoded = HouseImageUpload(name: "photo.png", data: png + Data([0x01]))
        let (_, prepared) = AppMediator.reduce(preparing, .composerImagesPrepared(room, generation: 1, sendID: 1, .success([encoded])))
        #expect(speechRequest(prepared) == .say(room, connection: "tab", text: "こんにちは", to: [], images: [encoded]))
    }

    @Test func aPauseDuringImagePreparationKeepsTheDMForLaterInsteadOfReportingADisconnect() throws {
        let draft = attachPhoto(to: dm, longEdge: 2000)
        let ready = AppMediator.reduce(draft, .messageChanged(dm, "内緒")).0
        let preparing = AppMediator.reduce(ready, .sendMessage(dm)).0
        var paused = home
        paused.direct[0].paused = true
        let stopped = AppMediator.reduce(preparing, .streamMessage(1, .house(paused))).0
        let (failed, effects) = AppMediator.reduce(stopped,
            .composerImagesPrepared(dm, generation: 1, sendID: 1, .success([.init(name: "photo.png", data: png)])))
        #expect(speechRequest(effects) == nil)
        #expect(try talk(failed).failures.first?.notice.contains("止まっています") == true)
    }

    @Test func resizedSpeechDoesNotSendThroughAReplacedConnection() throws {
        let draft = attachPhoto(to: room, longEdge: 2000)
        let ready = AppMediator.reduce(draft, .messageChanged(room, "こんにちは")).0
        let preparing = AppMediator.reduce(ready, .sendMessage(room)).0
        let reconnecting = AppMediator.reduce(preparing, .connectionEnded(1, .failed)).0
        let reconnected = AppMediator.reduce(reconnecting, .streamMessage(2, .ready(connection: "new-tab", house: home))).0
        let encoded = HouseImageUpload(name: "photo.png", data: png)
        let (failed, effects) = AppMediator.reduce(reconnected,
            .composerImagesPrepared(room, generation: 1, sendID: 1, .success([encoded])))
        #expect(speechRequest(effects) == nil)
        #expect(try talk(failed).failures.first?.retry.enabled == true)
    }

    @Test func aTooLargeResizeDoesNotSendAndLetsTheUserEditTheDraft() throws {
        let draft = attachPhoto(to: room, longEdge: 2000)
        let ready = AppMediator.reduce(draft, .messageChanged(room, "こんにちは")).0
        let preparing = AppMediator.reduce(ready, .sendMessage(room)).0
        let (failed, effects) = AppMediator.reduce(preparing, .composerImagesPrepared(room, generation: 1, sendID: 1, .failure(.tooLarge)))
        #expect(speechRequest(effects) == nil)
        let failure = try #require(talk(failed).failures.first)
        #expect(failure.notice.contains("サイズを小さくする"))
        let restored = AppMediator.reduce(failed, failure.restore.event).0
        #expect(try talk(restored).composer?.images.map(\.name) == ["photo.png"])
    }

    @Test func selectedImageSizeIsRestoredAfterRelaunch() throws {
        let draft = attachPhoto(to: room)
        let composer = try #require(talk(draft).composer)
        let large = try #require(composer.imageSizes?.choices.first { $0.action.label.contains("2560") })
        let (_, effects) = AppMediator.reduce(draft, large.action.event)
        let saved = try #require(effects.compactMap { effect -> ComposerImageSize? in
            if case .saveComposerImageSize(let size) = effect { return size }
            return nil
        }.first)
        let relaunched = attachPhoto(to: room, size: saved)
        #expect(try talk(relaunched).composer?.imageSizes?.selection == "大")
    }

    @Test func base64SlashesDoNotInflateTheUploadBody() throws {
        let jpeg = HouseImageUpload(name: "photo.jpg", data: Data([0xff, 0xd8, 0xff]))
        let body = try #require(HouseRequest.say(room, connection: "tab", text: "写真", to: [], images: [jpeg]).json)
        #expect(String(decoding: body, as: UTF8.self).contains(#""data":"/9j/""#))
    }

    @Test func aFailedUploadCanBeRestoredWithItsImageForEditing() throws {
        let (draft, _) = AppMediator.reduce(attachPhoto(to: room), .messageChanged(room, "こんにちは"))
        let (sending, effects) = AppMediator.reduce(draft, .sendMessage(room))
        let request = try #require(speechRequest(effects))
        let (failed, afterFailure) = AppMediator.reduce(sending, .requestFinished(1, request, .failed(status: 413, reason: nil)))
        #expect(speechRequest(afterFailure) == nil)
        let failure = try #require(talk(failed).failures.first)
        #expect(failure.text == "こんにちは")
        #expect(failure.imageNames == ["photo.png"])
        let (restored, _) = AppMediator.reduce(failed, failure.restore.event)
        let composer = try #require(talk(restored).composer)
        #expect(composer.text == "こんにちは")
        #expect(composer.images.first?.preview == png)
    }

    @Test func eachFailedSpeechStaysAvailableWhenTheNextSpeechAlsoFails() throws {
        var state = attachPhoto(to: room)
        for text in ["第一の発言", "第二の発言"] {
            state = AppMediator.reduce(state, .messageChanged(room, text)).0
            let composer = try #require(talk(state).composer)
            #expect(composer.send.enabled)
            let (sending, effects) = AppMediator.reduce(state, composer.send.event)
            let request = try #require(speechRequest(effects))
            state = AppMediator.reduce(sending, .requestFinished(1, request, .failed(status: nil, reason: nil))).0
        }
        let failures = try talk(state).failures
        #expect(failures.map(\.text) == ["第一の発言", "第二の発言"])
        #expect(failures.first?.imageNames == ["photo.png"])
    }

    private var png: Data { Data([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }

    private func attachPhoto(to ref: ConversationRef, size: ComposerImageSize = .standard, longEdge: Int = 1) -> AppState {
        let ticket = UUID()
        let (reading, _) = AppMediator.reduce(open(ref, imageSize: size), .importImages(ref, ticket, count: 1))
        return AppMediator.reduce(reading, .imagesImported(ref, ticket, [.image(name: "photo.png", data: png, preview: png, longEdge: longEdge)])).0
    }

    private func speechRequest(_ effects: [AppEffect]) -> HouseRequest? {
        for effect in effects {
            if case .houseRequest(_, _, let request) = effect, case .say = request { return request }
        }
        return nil
    }

    private func open(_ ref: ConversationRef, imageSize: ComposerImageSize = .standard, house: HouseSnapshot? = nil) -> AppState {
        let opening = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true, imageSize: imageSize)).0
        let active = AppMediator.reduce(opening, .sceneActive(true)).0
        let ready = AppMediator.reduce(active, .streamMessage(1, .ready(connection: "tab", house: house ?? home))).0
        return AppMediator.reduce(ready, .conversationOpened(ref)).0
    }

    private func talk(_ state: AppState) throws -> TalkProps {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        if let props = AppProps.root(state, calendar: calendar).talk { return props }
        throw MissingTalk()
    }

    private struct MissingTalk: Error {}

    private func speech(_ ref: ConversationRef, id: String, seq: Int, delivery: String = "", version: Int? = nil,
        mine: Bool = false) throws -> HouseConversationEvent {
        let kind: String
        let destination: String
        switch ref {
        case .room(let id): kind = "room"; destination = "\"room\":{\"id\":\"\(id)\"},\"to\":[]"
        case .outing: kind = "outing"; destination = "\"outing\":{\"owner_id\":\"me\"},\"to\":[]"
        case .dm(let id): kind = "dm"; destination = "\"dm\":{\"agent_id\":\"\(id)\"},\"delivery_status\":\"\(delivery)\""
        }
        let groups = mine ? "[{\"emoji\":\"coffee\",\"count\":1,\"mine\":true,\"actors\":[{\"kind\":\"person\",\"id\":\"me\",\"name\":\"あおい\"}]}]" : "[]"
        let reactions = version.map { ",\"reaction_version\":\($0),\"reactions\":\(groups)" } ?? ""
        let json = """
            {"id":"\(id)","seq":\(seq),"kind":"speech","actor":{"id":"me","name":"あおい","kind":"person"},
             "occurred_at":"2030-01-01T08:04:00.000Z","text":"こんにちは",\(destination)\(reactions)}
            """
        guard case .conversation(let event) = HouseStreamMessage.decode(.init(event: kind, data: json)) else { throw MissingTalk() }
        return event
    }
}
