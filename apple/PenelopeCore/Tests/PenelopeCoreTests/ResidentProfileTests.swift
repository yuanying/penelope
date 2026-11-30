import Foundation
import Testing

@testable import PenelopeCore

struct ResidentProfileTests {
    private let origin = URL(string: "https://example.com")!
    private let room = ConversationRef.room("living")
    private let sky = """
        {"id":"sky","name":"そら","kind":"agent","connected":true,"expression":"happy",
         "avatar_urls":{"happy":"https://example.com/happy.png","neutral":"https://example.com/neutral.png"},
         "personal_url":"https://example.com/sky",
         "status":{"sleep":{"state":"awake"},"activity":"thinking","mood":"窓辺にいます","sleepiness":21.5}}
        """
    private let me = #"{"id":"me","name":"あおい","kind":"person","connected":true}"#

    @Test func roomFaceOpensTheStatusReturnedByTheHouse() throws {
        let state = try openRoomFace(boot(snapshot(occupant: sky)))
        let profile = try #require(props(state).profile)
        #expect(profile.state == "起きている")
        #expect(profile.activity == "考えています…")
        #expect(profile.mood == "「窓辺にいます」")
        #expect(profile.sleepiness?.text == "22")
        #expect(profile.location == "居間にいる")
    }

    @Test func speechFaceKeepsItsOwnExpressionButOpensTheCurrentPortrait() throws {
        var state = boot(try snapshot(occupant: sky))
        state = AppMediator.reduce(state, .conversationOpened(room)).0
        state = AppMediator.reduce(state, .streamMessage(1, try speech(expression: "neutral"))).0
        let row = try #require(props(state).talk?.timeline.rows.first)
        #expect(row.avatar?.load == .mediaNeeded(.avatar(URL(string: "https://example.com/neutral.png")!)))
        let open = try #require(row.openProfile)
        let profile = try #require(props(AppMediator.reduce(state, open.event).0).profile)
        #expect(profile.avatar?.load == .mediaNeeded(.avatar(URL(string: "https://example.com/happy.png")!)))
    }

    @Test(arguments: ["falling_asleep", "asleep"])
    func aSleepingResidentUsesTheSleepyPortraitAndShowsWakeTime(_ sleepState: String) throws {
        let resident = """
            {"id":"sky","name":"そら","kind":"agent","connected":true,"expression":"happy",
             "avatar_urls":{"sleepy":"https://example.com/sleepy.png","happy":"https://example.com/happy.png"},
             "status":{"sleep":{"state":"\(sleepState)","wake_at":"2030-01-01T07:15:00Z"}}}
            """
        let state = try openRoomFace(boot(snapshot(occupant: resident)))
        let profile = try #require(props(state).profile)
        #expect(profile.avatar?.load == .mediaNeeded(.avatar(URL(string: "https://example.com/sleepy.png")!)))
        #expect(profile.state == "寝ている・7:15 に起きる")
    }

    @Test(arguments: ["neutral.png", "single.png", nil] as [String?])
    func aMissingExpressionFallsBackToTheDefaultFaceThenInitial(_ fallback: String?) throws {
        let images = switch fallback {
        case "neutral.png": #", "avatar_urls":{"neutral":"https://example.com/neutral.png"}, "avatar_url":"https://example.com/single.png""#
        case "single.png": #", "avatar_url":"https://example.com/single.png""#
        default: ""
        }
        let resident = """
            {"id":"sky","name":"そら","kind":"agent","connected":true,"expression":"happy"\(images)}
            """
        let profile = try #require(props(openRoomFace(boot(snapshot(occupant: resident)))).profile)
        let expected = fallback.map { AppEvent.mediaNeeded(.avatar(URL(string: "https://example.com/\($0)")!)) }
        #expect(profile.avatar?.load == expected)
        #expect(profile.initial == "そ")
    }

    @Test func anOwnerSeesTheAwayStatusButItDoesNotLeakOntoTheFloor() throws {
        let state = boot(try snapshot(away: sky, direct: direct(connected: true)))
        let row = try #require(floor(state).away.first)
        #expect(row.presence == nil && row.sleep == nil)
        let open = try #require(row.openProfile)
        let profile = try #require(props(AppMediator.reduce(state, open.event).0).profile)
        #expect(profile.mood == "「窓辺にいます」")
        #expect(profile.location == "出かけている")
    }

    @Test func aNonOwnerSeesNoAwayStatusOrDirectAction() throws {
        let resident = #"{"id":"sky","name":"そら","kind":"agent"}"#
        let profile = try #require(props(openAwayFace(boot(snapshot(away: resident)))).profile)
        #expect(profile.state == nil && profile.activity == nil && profile.mood == nil && profile.sleepiness == nil)
        #expect(profile.direct == nil)
    }

    @Test func disconnectedAwayProfileDoesNotReconstructStatusFromDirectAvailability() throws {
        let resident = #"{"id":"sky","name":"そら","kind":"agent"}"#
        let state = try openAwayFace(boot(snapshot(away: resident, direct: direct(connected: false))))
        let profile = try #require(props(state).profile)
        #expect(profile.state == "接続が切れている")
        #expect(profile.activity == nil && profile.mood == nil && profile.sleepiness == nil)
    }

    @Test func aNewSnapshotReplacesStaleDetailsInAnOpenProfile() throws {
        let state = try openRoomFace(boot(snapshot(occupant: sky)))
        let disconnected = #"{"id":"sky","name":"そら","kind":"agent","connected":false,"status":null}"#
        let updated = AppMediator.reduce(state, .streamMessage(1, .house(try snapshot(occupant: disconnected)))).0
        let profile = try #require(props(updated).profile)
        #expect(profile.state == "接続が切れている")
        #expect(profile.activity == nil && profile.mood == nil && profile.sleepiness == nil)
    }

    @Test func aRemovedResidentClosesItsProfileEvenIfItReturnsLater() throws {
        let home = try snapshot(occupant: sky)
        let opened = try openRoomFace(boot(home))
        let removed = AppMediator.reduce(opened, .streamMessage(1, .house(try snapshot()))).0
        #expect(props(removed).profile == nil)
        let restored = AppMediator.reduce(removed, .streamMessage(1, .house(home))).0
        #expect(props(restored).profile == nil)
    }

    @Test(arguments: [true, false])
    func aPersonHasOnlyNameFaceAndScreenPresence(_ connected: Bool) throws {
        let person = #"{"id":"guest","name":"ひなた","kind":"person","connected":\#(connected)}"#
        let profile = try #require(props(openRoomFace(boot(snapshot(occupant: person)))).profile)
        #expect(profile.name == "ひなた")
        #expect(profile.state == (connected ? "画面を開いている" : "つながっていない"))
        #expect(profile.location == nil && profile.direct == nil && profile.personalPage == nil)
        #expect(profile.activity == nil && profile.mood == nil && profile.sleepiness == nil)
    }

    @Test func theOwnersOwnFaceCannotOpenAProfile() throws {
        let state = boot(try snapshot())
        #expect(try floor(state).rooms[0].residents[0].openProfile == nil)
    }

    @Test func theRosterFaceOpensAndClosesWithoutClosingTheRoster() throws {
        var state = boot(try snapshot(occupant: sky))
        state = AppMediator.reduce(state, .conversationOpened(room)).0
        state = AppMediator.reduce(state, .roomResidents(true)).0
        let action = try #require(props(state).talk?.roster?.residents.last?.openProfile)
        state = AppMediator.reduce(state, action.event).0
        let profile = try #require(props(state).profile)
        let closed = AppMediator.reduce(state, profile.close.event).0
        #expect(props(closed).profile == nil)
        #expect(props(closed).talk?.roster != nil)
    }

    @Test func directActionClosesTheProfileAndOpensTheConversation() throws {
        let state = try openAwayFace(boot(snapshot(away: sky, direct: direct(connected: true))))
        let action = try #require(props(state).profile?.direct?.action)
        let opened = AppMediator.reduce(state, action.event).0
        #expect(props(opened).talk?.id == "dm:sky")
        #expect(props(opened).profile == nil)
    }

    @Test func theProfileDoesNotMarkCoveredConversationRowsRead() throws {
        var state = boot(try snapshot(occupant: sky))
        state = AppMediator.reduce(state, .conversationOpened(room)).0
        guard case .conversation(let row) = try speech() else { Issue.record("Expected speech"); return }
        state = AppMediator.reduce(state, .requestFinished(1, .history(room, before: nil),
            .history(.init(events: [row], before: nil)))).0
        let open = try #require(props(state).talk?.timeline.rows.first?.openProfile)
        state = AppMediator.reduce(state, open.event).0
        let (covered, effects) = AppMediator.reduce(state, .rowsVisible(room, [row.id]))
        let read = AppEffect.houseRequest(origin, generation: 1, .read(room, through: row.id))
        #expect(!effects.contains(read))
        let close = try #require(props(covered).profile?.close)
        #expect(AppMediator.reduce(covered, close.event).1.contains(read))
    }

    private func snapshot(occupant: String? = nil, away: String? = nil, direct: String? = nil) throws -> HouseSnapshot {
        let occupants = ([me] + [occupant].compactMap { $0 }).joined(separator: ",")
        return try HouseSnapshot.decode(Data("""
            {"name":"家","you":\(me),"rooms":[{"id":"living","name":"居間","description":"","occupants":[\(occupants)]}],
             "away":[\(away ?? "")],"direct":[\(direct ?? "")],"unread":{"rooms":{},"dms":{"sky":2},"badge":0}}
            """.utf8))
    }

    private func direct(connected: Bool) -> String {
        #"{"agent_id":"sky","send":"ready","connected":\#(connected),"sleeping":false,"activity":"thinking"}"#
    }

    private func speech(expression: String = "happy") throws -> HouseStreamMessage {
        try #require(HouseStreamMessage.decode(.init(event: "room", data: """
            {"id":"one","seq":1,"kind":"speech","room":{"id":"living"},"actor":{"id":"sky","name":"そら","kind":"agent"},
             "text":"おはよう","expression":"\(expression)","occurred_at":"2030-01-01T08:04:00Z"}
            """)))
    }

    private func boot(_ home: HouseSnapshot) -> AppState {
        var state = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true)).0
        state = AppMediator.reduce(state, .sceneActive(true)).0
        return AppMediator.reduce(state, .streamMessage(1, .ready(connection: "tab", house: home))).0
    }

    private func props(_ state: AppState) -> RootProps {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        return AppProps.root(state, calendar: calendar)
    }

    private func floor(_ state: AppState) throws -> FloorProps {
        guard case .floor(let floor) = props(state).screen else { throw CocoaError(.coderInvalidValue) }
        return floor
    }

    private func openRoomFace(_ state: AppState) throws -> AppState {
        let action = try #require(floor(state).rooms[0].residents.last?.openProfile)
        return AppMediator.reduce(state, action.event).0
    }

    private func openAwayFace(_ state: AppState) throws -> AppState {
        let action = try #require(floor(state).away.first?.openProfile)
        return AppMediator.reduce(state, action.event).0
    }
}
