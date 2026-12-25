import Foundation
@testable import PenelopeCore
import Testing

struct HouseRequestTests {
    @Test func houseRequestsKeepTheirMethodsURLsAndHeaders() throws {
        let origin = try #require(URL(string: "https://house.example.com"))
        let room = ConversationRef.room("living")
        let view = CameraViewRequest(conversation: room, viewID: UUID(), waiting: [])
        let shot = CameraShotNotice(id: "shot", origin: origin, owner: "me", pictures: [])
        let location = HouseLocationUpload(place: "park",
            fix: .init(latitude: 12, longitude: 34, accuracyM: 10, measuredAt: Date(timeIntervalSince1970: 0)))
        let push = HousePushRegistration(deviceToken: Data([1]), environment: .sandbox, publicKey: Data([2]))
        let avatar = try #require(URL(string: "https://images.example.com/face.png?size=1"))
        let cases: [(request: HouseRequest, method: String, route: String, connection: String?, hasJSON: Bool)] = [
            (.history(room, before: "older"), "GET", "/api/rooms/living/history?before=older", nil, false),
            (.history(.dm("sky"), before: nil), "GET", "/api/dms/sky/history", nil, false),
            (.enter("room/one", connection: "tab"), "POST", "/api/rooms/room%2Fone/enter", "tab", false),
            (.leave(connection: "tab"), "DELETE", "/api/room", "tab", false),
            (.say(room, connection: "tab", text: "hello", to: []), "POST", "/api/rooms/living/say", "tab", true),
            (.read(.outing, through: "shown"), "POST", "/api/outing/read", nil, true),
            (.reaction(room, "msg", "coffee", adding: true), "PUT", "/api/rooms/living/messages/msg/reactions/coffee", nil, false),
            (.reaction(room, "msg", "coffee", adding: false), "DELETE", "/api/rooms/living/messages/msg/reactions/coffee", nil, false),
            (.view(nil, connection: "tab"), "PUT", "/api/stream/view", "tab", true),
            (.media(.attachment("pic")), "GET", "/api/images/pic", nil, false),
            (.media(.sample(agent: "sky", digest: "sample")), "GET", "/api/agents/sky/samples/sample", nil, false),
            (.media(.avatar(avatar)), "GET", avatar.absoluteString, nil, false),
            (.widgets("living", ticket: 1), "GET", "/api/rooms/living/widgets", nil, false),
            (.widgetSeen("living", name: "notes", version: .init(id: "w", rev: 3), connection: "tab"),
                "POST", "/api/rooms/living/widgets/notes/seen", "tab", true),
            (.widgetOrder("living", ids: ["w"], connection: "tab"), "PUT", "/api/rooms/living/widget-order", "tab", true),
            (.removeWidget("living", name: "notes", id: "w"), "DELETE", "/api/rooms/living/widgets/notes?id=w", nil, false),
            (.locationReads, "GET", "/api/location/reads", nil, false),
            (.locationPresence, "GET", "/api/house", nil, false),
            (.companion("sky", together: true), "PUT", "/api/outing/companions/sky", nil, false),
            (.companion("sky", together: false), "DELETE", "/api/outing/companions/sky", nil, false),
            (.personStatus(.note("hello"), attempt: 1), "PUT", "/api/me/status/note", nil, true),
            (.personStatus(.awake, attempt: 2), "PUT", "/api/me/status/sleep", nil, true),
            (.move("sky", room: "a/b", attempt: 1), "POST", "/api/agents/sky/rooms/a%2Fb/enter", nil, false),
            (.sleep("sky", wakeAt: "2030-01-01T00:00:00Z", attempt: 1), "POST", "/api/agents/sky/sleep", nil, true),
            (.wake("sky", wakeAt: "2030-01-01T00:00:00Z", attempt: 1), "POST", "/api/agents/sky/wake", nil, true),
            (.residence("sky", .leave, attempt: 1), "DELETE", "/api/agents/sky/residence", nil, false),
            (.residence("sky", .join, attempt: 1), "PUT", "/api/agents/sky/residence", nil, false),
            (.residence("sky", .stop, attempt: 1), "PUT", "/api/agents/sky/pause", nil, false),
            (.residence("sky", .resume, attempt: 1), "DELETE", "/api/agents/sky/pause", nil, false),
            (.cameraView(view, connection: "tab"), "PUT", "/api/camera/view", "tab", true),
            (.cameraShot(shot), "POST", "/api/camera/shots", nil, true),
            (.cameraDiscard("pic", .bust), "DELETE", "/api/camera/pictures/pic?framing=bust", nil, false),
            (.cameraRetry("sky"), "POST", "/api/camera/agents/sky/retry", nil, false),
            (.cameraImage("img"), "GET", "/api/camera/images/img", nil, false),
            (.locationSender(enabled: true), "PUT", "/api/app/location/sender", nil, false),
            (.locationSender(enabled: false), "DELETE", "/api/app/location/sender", nil, false),
            (.locationUpload(location), "PUT", "/api/app/location", nil, true),
            (.registerPush(push), "PUT", "/api/app/push", nil, true),
            (.removePush, "DELETE", "/api/app/push", nil, false),
        ]
        for row in cases {
            let endpoint = try #require(row.request.endpoint(at: origin, token: "credential"))
            let isAvatar = row.route == avatar.absoluteString
            let isImage = isAvatar || row.route.hasPrefix("/api/images/") || row.route.contains("/samples/")
                || row.route.hasPrefix("/api/camera/images/")
            var headers = ["Accept": isImage ? "image/*" : "application/json"]
            if !isAvatar { headers["Authorization"] = "Bearer credential" }
            if isImage { headers["Cache-Control"] = "no-store" }
            if row.hasJSON { headers["Content-Type"] = "application/json" }
            headers["X-House-Connection"] = row.connection
            #expect(endpoint.method == row.method, "\(row.route)")
            #expect(endpoint.url.absoluteString == (isAvatar ? row.route : origin.absoluteString + row.route))
            #expect(endpoint.headers == headers, "\(row.method) \(row.route)")
            #expect((endpoint.body != nil) == row.hasJSON, "\(row.method) \(row.route)")
        }
    }
}
