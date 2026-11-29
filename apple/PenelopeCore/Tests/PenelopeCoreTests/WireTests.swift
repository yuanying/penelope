import Foundation
import Testing

@testable import PenelopeCore

struct WireTests {
    @Test func anEventIsDeliveredAtItsBlankLine() {
        var reader = ServerSentEventReader()
        let lines = [": keepalive", "event: house", "data: {\"a\":", "data: 1}", ""]

        let events = lines.compactMap { reader.feed(line: $0) }

        #expect(events == [ServerSentEvent(event: "house", data: "{\"a\":\n1}")])
    }

    @Test func theSignInOpensAtTheHouseWithTheS256Challenge() {
        let start = AppLogin.startURL(origin: URL(string: "https://example.com")!, challenge: "abc-_")
        #expect(start.absoluteString == "https://example.com/auth/app/start?code_challenge=abc-_&code_challenge_method=S256")
    }

    @Test func onlyTheHouseCallbackShapeProvidesACode() {
        #expect(AppLogin.callback(from: URL(string: "penelope://auth?code=xyz")!) == .code("xyz"))
        #expect(AppLogin.callback(from: URL(string: "https://example.com/auth?code=xyz")!) == nil)
        #expect(AppLogin.callback(from: URL(string: "penelope://auth?code=xyz&error=github-denied")!) == nil)
    }
}
