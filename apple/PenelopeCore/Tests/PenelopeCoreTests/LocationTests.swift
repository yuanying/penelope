import Foundation
import Testing

@testable import PenelopeCore

struct LocationTests {
    private let origin = URL(string: "https://example.com")!
    private let fix = LocationFix(latitude: 35.7, longitude: 139.7, accuracyM: 30,
        measuredAt: Date(timeIntervalSince1970: 1_800_000_000))

    @Test func aSenderDoesNotAskAppleForAPlaceWhileInARoom() throws {
        let state = try ready(inRoom: true)
        let (_, effects) = AppMediator.reduce(state, .locationMeasured(fix))
        #expect(!effects.contains { if case .resolveLocation = $0 { true } else { false } })
    }

    @Test func anAwaySenderUploadsThePlaceAndTheOriginalFix() throws {
        let state = try ready()
        let (resolving, effects) = AppMediator.reduce(state, .locationMeasured(fix))
        let ticket = try #require(effects.compactMap { effect in
            if case .resolveLocation(let ticket, _) = effect { return ticket }
            return nil
        }.first)
        let (_, uploaded) = AppMediator.reduce(resolving, .locationResolved(ticket, "渋谷区神南"))
        #expect(uploaded.contains(.locationUpload(origin, ticket, .init(place: "渋谷区神南", fix: fix))))
    }

    @Test func aNewerFixIsNotLostWhileTheOlderFixIsBeingUploaded() throws {
        let (resolving, effects) = AppMediator.reduce(try ready(), .locationMeasured(fix))
        let ticket = try #require(effects.compactMap { effect in
            if case .resolveLocation(let ticket, _) = effect { return ticket }
            return nil
        }.first)
        let (uploading, _) = AppMediator.reduce(resolving, .locationResolved(ticket, "渋谷区神南"))
        let fresh = LocationFix(latitude: 35.71, longitude: 139.72, accuracyM: 30, measuredAt: fix.measuredAt.addingTimeInterval(15))
        let (pending, _) = AppMediator.reduce(uploading, .locationMeasured(fresh))
        let (_, next) = AppMediator.reduce(pending, .locationUploaded(ticket, .locationUpload(.accepted(.stored))))
        #expect(next.contains { if case .resolveLocation(_, fresh) = $0 { true } else { false } })
    }

    @Test func aBackgroundDetectionCanLearnOfAWebDepartureBeforeAskingApple() throws {
        let (background, _) = AppMediator.reduce(try ready(inRoom: true), .movedToBackground)
        let (checking, effects) = AppMediator.reduce(background, .locationMeasured(fix))
        #expect(!effects.contains { if case .resolveLocation = $0 { true } else { false } })
        let ticket = try #require(effects.compactMap { effect in
            if case .checkLocationPresence(_, let ticket) = effect { return ticket }
            return nil
        }.first)
        let (_, afterDeparture) = AppMediator.reduce(checking, .locationPresenceChecked(ticket, .locationPresence(try home())))
        #expect(afterDeparture.contains(.resolveLocation(ticket, fix)))
    }

    @Test func enteringARoomWhileAppleIsResolvingPreventsAnUpload() throws {
        let state = try ready()
        let (resolving, effects) = AppMediator.reduce(state, .locationMeasured(fix))
        let ticket = try #require(effects.compactMap { effect in
            if case .resolveLocation(let ticket, _) = effect { return ticket }
            return nil
        }.first)
        let (inside, _) = AppMediator.reduce(resolving, .streamMessage(1, .house(try home(inRoom: true))))
        let (_, uploaded) = AppMediator.reduce(inside, .locationResolved(ticket, "渋谷区神南"))
        #expect(!uploaded.contains { if case .locationUpload = $0 { true } else { false } })
    }

    @Test func leavingFromTheSenderRequestsAFreshFixWithoutWaitingForSSE() throws {
        let state = try ready(inRoom: true)
        let (leaving, _) = AppMediator.reduce(state, .leaveRoom("living"))
        let (_, effects) = AppMediator.reduce(leaving, .requestFinished(1, .leave(connection: "sse"), .done))
        #expect(effects.contains(.measureLocation))
    }

    @Test func anotherPhoneTakingOverStopsMonitoringWithoutDeletingItsSelection() throws {
        let state = try ready()
        let (off, effects) = AppMediator.reduce(state, .streamMessage(1, .house(try home(sender: "other"))))
        #expect(effects.contains(.monitorLocation(false)))
        #expect(!effects.contains { if case .changeLocationSender = $0 { true } else { false } })
        #expect(AppProps.root(off, calendar: .current).settings.location?.notice == "別の iPhone（other）が送っています。")
    }

    @Test func decliningAlwaysDoesNotSelectThePhoneAtTheHouse() throws {
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (loaded, _) = AppMediator.reduce(opening, .locationRestored(origin, nil))
        let (online, _) = AppMediator.reduce(loaded, .streamMessage(1, .ready(connection: "sse", house: try home(sender: nil))))
        let (permission, _) = AppMediator.reduce(online, .locationSharingChanged(true))
        let (denied, effects) = AppMediator.reduce(permission, .locationAuthorization(.whenInUse))
        #expect(!effects.contains { if case .changeLocationSender = $0 { true } else { false } })
        #expect(AppProps.root(denied, calendar: .current).settings.location?.openSystemSettings != nil)
    }

    @Test func anUploadConflictWithNoSenderTurnsSharingOffWhileBackgrounded() throws {
        let (background, _) = AppMediator.reduce(try ready(), .movedToBackground)
        let (resolving, effects) = AppMediator.reduce(background, .locationMeasured(fix))
        let ticket = try #require(effects.compactMap { effect in
            if case .resolveLocation(let ticket, _) = effect { return ticket }
            return nil
        }.first)
        let (uploading, _) = AppMediator.reduce(resolving, .locationResolved(ticket, "渋谷区神南"))
        let result = HouseRequest.locationUpload(.init(place: "渋谷区神南", fix: fix))
            .decode(status: 409, body: Data(#"{"error":"not-location-sender","sender":null}"#.utf8))
        let (off, stopped) = AppMediator.reduce(uploading, .locationUploaded(ticket, result))
        #expect(stopped.contains(.monitorLocation(false)))
        #expect(AppProps.root(off, calendar: .current).settings.location?.enabled == false)
    }

    @Test func anUnconfirmedStopDoesNotResumeSharingAfterRelaunch() throws {
        let (_, stopping) = AppMediator.reduce(try ready(), .locationSharingChanged(false))
        var saved: LocationCheckpoint?
        for case .saveLocation(_, let checkpoint) in stopping { saved = checkpoint }

        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (restored, _) = AppMediator.reduce(opening, .locationRestored(origin, saved))
        let (authorized, _) = AppMediator.reduce(restored, .locationAuthorization(.always))
        let (online, effects) = AppMediator.reduce(authorized, .streamMessage(1, .ready(connection: "sse", house: try home())))
        #expect(!effects.contains(.monitorLocation(true)))
        #expect(AppProps.root(online, calendar: .current).settings.location?.retryStop != nil)
    }

    @Test func theOwnerProfileDoesNotDependOnAConnectionFlagAbsentFromTheIdentity() throws {
        let (open, _) = AppMediator.reduce(try ready(), .tabSelected(.me))
        #expect(AppProps.root(open, calendar: .current).tabs?.me.state == "この画面を開いている")
    }

    @Test func theOwnerCanSeeWhoRequestedCoordinates() throws {
        let (open, effects) = AppMediator.reduce(try ready(), .tabSelected(.me))
        #expect(effects.contains(.houseRequest(origin, generation: 1, .locationReads)))
        let reads = try HouseLocationReads.decode(Data(#"{"reads":[{"agent":{"id":"agent","name":"住人","kind":"agent"},"requested_at":"2027-01-15T08:00:00Z"}]}"#.utf8))
        let (shown, _) = AppMediator.reduce(open, .requestFinished(1, .locationReads, .locationReads(reads)))
        #expect(AppProps.root(shown, calendar: .current).tabs?.me.whereabouts?.reads.map(\.name) == ["住人"])
    }

    @Test func someoneElsesProfileDoesNotExposeTheOwnersWhereabouts() throws {
        let (shown, effects) = AppMediator.reduce(try ready(), .profileOpened(.init(kind: .agent, id: "agent")))
        let profile = try #require(AppProps.root(shown, calendar: .current).profileSheet)
        #expect(profile.whereabouts == nil)
        #expect(!effects.contains(.houseRequest(origin, generation: 1, .locationReads)))
    }

    @Test func aPlaceIsUnknownAtTheTwentyFourHourBoundary() throws {
        var snapshot = try home()
        snapshot.locationSharing?.outing?.location = .init(place: "渋谷区神南", measuredAt: "2027-01-15T08:00:00Z")
        let (updated, _) = AppMediator.reduce(try ready(), .streamMessage(1, .house(snapshot)))
        let (open, _) = AppMediator.reduce(updated, .tabSelected(.me))
        let expiry = try Date.ISO8601FormatStyle().parse("2027-01-16T08:00:00Z")
        let profile = try #require(AppProps.root(open, calendar: .current, now: expiry).tabs?.me.whereabouts)
        #expect(profile.name == "居場所は分かりません")
    }

    private func ready(inRoom: Bool = false) throws -> AppState {
        let (opening, _) = AppMediator.reduce(AppState(), .houseLoaded(origin, hasCredential: true))
        let (loaded, _) = AppMediator.reduce(opening, .locationRestored(origin, nil))
        let (authorized, _) = AppMediator.reduce(loaded, .locationAuthorization(.always))
        return AppMediator.reduce(authorized, .streamMessage(1, .ready(connection: "sse", house: try home(inRoom: inRoom)))).0
    }

    private func home(inRoom: Bool = false, sender: String? = "mine") throws -> HouseSnapshot {
        let person = #"{"id":"person","kind":"person","name":"本人"}"#
        let selected = sender.map { #"{"id":"\#($0)","name":"\#($0)"}"# } ?? "null"
        return try HouseSnapshot.decode(Data("""
            {"name":"家","you":\(person),"location_sharing":{
              "sender":\(selected),"is_sender":\(sender == "mine"),"outing":\(inRoom ? "null" : #"{"location":null,"companions":[]}"#)},
             "rooms":[{"id":"living","name":"居間","description":"","occupants":[\(inRoom ? person : "")]}],
             "away":[{"id":"agent","name":"住人","kind":"agent"}],"direct":[],"unread":{"rooms":{},"dms":{},"badge":0}}
            """.utf8))
    }
}
