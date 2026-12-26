import Foundation

public enum ResidenceAction: Equatable, Sendable {
    case leave, join, stop, resume
}

public struct DescriptionResetTarget: Hashable, Sendable {
    let room: String
    let writtenAt: String
}

extension HouseSnapshot.Room {
    var descriptionResetTarget: DescriptionResetTarget? {
        guard canResetDescription == true, let descriptionEdit else { return nil }
        return DescriptionResetTarget(room: id, writtenAt: descriptionEdit.writtenAt)
    }
}

public enum HouseRequest: Equatable, Sendable {
    case history(ConversationRef, before: String?)
    case enter(String, connection: String)
    case leave(connection: String)
    case say(ConversationRef, connection: String, text: String, to: [String], images: [HouseImageUpload] = [])
    case read(ConversationRef, through: String)
    case reaction(ConversationRef, String, String, adding: Bool)
    case view(ConversationRef?, connection: String)
    case media(HouseMedia)
    case resetDescription(DescriptionResetTarget)
    case widgets(String, ticket: Int)
    case widgetAction(String, name: String, press: WidgetPress, connection: String)
    case widgetSeen(String, name: String, version: WidgetVersion, connection: String)
    case widgetOrder(String, ids: [String], connection: String)
    case removeWidget(String, name: String, id: String)
    case approvals(ticket: Int)
    case approval(String, ticket: Int)
    case answerApproval(String, ApprovalChoice)
    case locationReads, locationPresence
    case companion(String, together: Bool)
    case personStatus(HousePersonStatusChange, attempt: Int)
    case residence(String, ResidenceAction, attempt: Int)
    case move(String, room: String, attempt: Int)
    case sleep(String, wakeAt: String, attempt: Int)
    case wake(String, wakeAt: String, attempt: Int)
    case cameraView(CameraViewRequest, connection: String)
    case cameraShot(CameraShotNotice)
    case cameraDiscard(String, CameraFraming)
    case cameraRetry(String)
    case cameraImage(String)
    case locationSender(enabled: Bool)
    case locationUpload(HouseLocationUpload)
    case registerPush(HousePushRegistration)
    case removePush

    public struct Endpoint: Sendable {
        public let url: URL
        public let method: String
        public let headers: [String: String]
        public let body: Data?
        public let timeout: TimeInterval
    }

    public var usesHouseCredential: Bool {
        if case .media(.avatar) = self { return false }
        return true
    }

    var authorizationAttempt: Int? {
        if case .personStatus(_, let attempt) = self { return attempt }
        return nil
    }

    private var isImage: Bool {
        switch self {
        case .media, .cameraImage: true
        default: false
        }
    }

    public func endpoint(at origin: URL, token: String?) -> Endpoint? {
        var headers = ["Accept": isImage ? "image/*" : "application/json"]
        if isImage { headers["Cache-Control"] = "no-store" }
        if case .media(.avatar(let url)) = self {
            guard WebLink.url(url.absoluteString) != nil else { return nil }
            return Endpoint(url: url, method: "GET", headers: headers, body: nil, timeout: 15)
        }
        guard let token, var url = URLComponents(url: origin, resolvingAgainstBaseURL: false),
            url.scheme == "https" else { return nil }

        let body = json
        let path: [String]
        let method: String
        var query: [URLQueryItem] = []
        var timeout: TimeInterval = 10
        switch self {
        case .history(let ref, let before):
            (path, method) = (ref.path + ["history"], "GET")
            if let before { query.append(URLQueryItem(name: "before", value: before)) }
        case .enter(let id, _): (path, method) = (["api", "rooms", id, "enter"], "POST")
        case .leave: (path, method) = (["api", "room"], "DELETE")
        case .say(let ref, _, _, _, let images):
            (path, method) = (ref.path + ["say"], "POST")
            if !images.isEmpty { timeout = 120 }
        case .read(let ref, _): (path, method) = (ref.path + ["read"], "POST")
        case .reaction(let ref, let id, let name, let adding):
            (path, method) = (ref.path + ["messages", id, "reactions", name], adding ? "PUT" : "DELETE")
        case .view: (path, method) = (["api", "stream", "view"], "PUT")
        case .companion(let id, let together): (path, method) = (["api", "outing", "companions", id], together ? "PUT" : "DELETE")
        case .personStatus(let change, _):
            if case .note = change { (path, method) = (["api", "me", "status", "note"], "PUT") }
            else { (path, method) = (["api", "me", "status", "sleep"], "PUT") }
        case .residence(let id, let action, _):
            path = ["api", "agents", id, action == .leave || action == .join ? "residence" : "pause"]
            method = action == .join || action == .stop ? "PUT" : "DELETE"
        case .move(let id, let room, _): (path, method) = (["api", "agents", id, "rooms", room, "enter"], "POST")
        case .sleep(let id, _, _): (path, method) = (["api", "agents", id, "sleep"], "POST")
        case .wake(let id, _, _): (path, method) = (["api", "agents", id, "wake"], "POST")
        case .cameraView: (path, method) = (["api", "camera", "view"], "PUT")
        case .cameraShot: (path, method) = (["api", "camera", "shots"], "POST")
        case .cameraDiscard(let id, let framing):
            (path, method) = (["api", "camera", "pictures", id], "DELETE")
            query = [URLQueryItem(name: "framing", value: framing.rawValue)]
        case .cameraRetry(let id): (path, method) = (["api", "camera", "agents", id, "retry"], "POST")
        case .cameraImage(let id): (path, method) = (["api", "camera", "images", id], "GET")
        case .resetDescription(let target): (path, method) = (["api", "rooms", target.room, "description"], "DELETE")
        case .widgets(let room, _): (path, method) = (["api", "rooms", room, "widgets"], "GET")
        case .widgetAction(let room, let name, _, _):
            (path, method) = (["api", "rooms", room, "widgets", name, "actions"], "POST")
        case .widgetSeen(let room, let name, _, _):
            (path, method) = (["api", "rooms", room, "widgets", name, "seen"], "POST")
        case .widgetOrder(let room, _, _): (path, method) = (["api", "rooms", room, "widget-order"], "PUT")
        case .removeWidget(let room, let name, let id):
            (path, method) = (["api", "rooms", room, "widgets", name], "DELETE")
            query = [URLQueryItem(name: "id", value: id)]
        case .approvals: (path, method) = (["api", "approvals"], "GET")
        case .approval(let id, _): (path, method, timeout) = (["api", "approvals", id], "GET", 35)
        case .answerApproval(let id, _): (path, method, timeout) = (["api", "approvals", id, "answer"], "POST", 35)
        case .locationReads: (path, method) = (["api", "location", "reads"], "GET")
        case .locationPresence: (path, method) = (["api", "house"], "GET")
        case .media(.widgetImage(let id)): (path, method) = (["api", "widget-images", id], "GET")
        case .media(.attachment(let id)): (path, method) = (["api", "images", id], "GET")
        case .media(.sample(let agent, let digest)): (path, method) = (["api", "agents", agent, "samples", digest], "GET")
        case .media(.avatar): return nil
        case .locationSender(let enabled):
            (path, method, timeout) = (["api", "app", "location", "sender"], enabled ? "PUT" : "DELETE", 15)
        case .locationUpload:
            guard body != nil else { return nil }
            (path, method, timeout) = (["api", "app", "location"], "PUT", 15)
        case .registerPush:
            guard body != nil else { return nil }
            (path, method, timeout) = (["api", "app", "push"], "PUT", 15)
        case .removePush:
            (path, method, timeout) = (["api", "app", "push"], "DELETE", 15)
        }

        let segmentCharacters = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.~")
        guard path.allSatisfy({ $0 != "." && $0 != ".." }) else { return nil }
        url.percentEncodedPath = "/" + path.compactMap { $0.addingPercentEncoding(withAllowedCharacters: segmentCharacters) }.joined(separator: "/")
        if !query.isEmpty { url.queryItems = query }
        guard let endpoint = url.url else { return nil }
        headers["Authorization"] = "Bearer \(token)"
        headers["X-House-Connection"] = connection
        if body != nil { headers["Content-Type"] = "application/json" }
        return Endpoint(url: endpoint, method: method, headers: headers, body: body, timeout: timeout)
    }

    public func decode(status: Int, body: Data, mimeType: String? = nil) -> HouseRequestResult {
        if isImage {
            guard status == 200, mimeType?.hasPrefix("image/") == true, body.count <= 10 * 1024 * 1024 else {
                return .failed(status: status, reason: nil)
            }
            return .media(body)
        }
        do {
            switch (self, status) {
            case (.widgets, 200): return .widgets(try HouseWidget.decode(body))
            case (.widgetAction, 400):
                struct Problem: Decodable { let path: String; let message: String }
                struct Refusal: Decodable { let error: String; let problems: [Problem] }
                if let refusal = try? JSONDecoder().decode(Refusal.self, from: body), refusal.error == "invalid-widget" {
                    var errors: [String: String] = [:]
                    for problem in refusal.problems where problem.path.hasPrefix("/inputs/") {
                        errors[String(problem.path.dropFirst("/inputs/".count))] = problem.message
                    }
                    if !errors.isEmpty { return .widgetInputErrors(errors) }
                }
                return .failed(status: status, reason: AppLogin.errorCode(from: body))
            case (.widgetAction, 200):
                struct Receipt: Decodable { let rev: Int }
                _ = try JSONDecoder().decode(Receipt.self, from: body)
                return .done
            case (.resetDescription, 204), (.widgetSeen, 204), (.widgetOrder, 204), (.removeWidget, 204): return .done
            case (.approvals, 200): return .approvals(try HouseSnapshot.decoder().decode(HouseApprovals.self, from: body))
            case (.approval(let id, _), 200):
                if id.hasPrefix("access.") {
                    let detail = try HouseSnapshot.decoder().decode(HouseAccessDetail.self, from: body)
                    guard detail.row.id == id else { return .failed(status: nil, reason: nil) }
                    return .access(detail)
                }
                let detail = try HouseSnapshot.decoder().decode(HouseApprovalDetail.self, from: body)
                guard detail.row.id == id else { return .failed(status: nil, reason: nil) }
                return .approval(detail)
            case (.answerApproval(_, let choice), 202):
                let answer = try HouseSnapshot.decoder().decode(HouseApprovalAnswer.self, from: body)
                guard answer.choice == choice else { return .failed(status: nil, reason: nil) }
                return .approvalAccepted(answer)
            case (.history, 200): return .history(try HouseHistory.decode(body))
            case (.enter, 200): return .entered(try HouseSnapshot.decode(body))
            case (.say, 200): return .sent(try HouseSpeechResult.decode(body))
            case (.locationReads, 200): return .locationReads(try HouseLocationReads.decode(body))
            case (.locationPresence, 200): return .locationPresence(try HouseSnapshot.decode(body))
            case (.personStatus, 200): return .personStatus(try HousePersonStatus.decode(body))
            case (.residence(_, .stop, _), 202), (.residence(_, .resume, _), 202):
                return .pauseAccepted(expiresAt: try HouseDeadline.decode(body).expiresAt)
            case (.residence(_, .join, _), 204), (.residence(_, .leave, _), 204): return .done
            case (.move, 204): return .done
            case (.sleep, 202): return .sleepAccepted(expiresAt: try HouseDeadline.decode(body).expiresAt)
            case (.wake, 202): return .wakeAccepted(expiresAt: try HouseDeadline.decode(body).expiresAt)
            case (.cameraView, 200): return .materials(try HouseCamera.decode(body))
            case (.locationSender(true), 200): return .locationSender(try JSONDecoder().decode(HouseLocationSender.self, from: body))
            case (.locationUpload, 200), (.locationUpload, 409):
                return .locationUpload(HouseLocationUploadResult.decode(status: status, body: body))
            case (.leave, 204), (.read, 204), (.view, 204), (.companion, 204), (.reaction, 204),
                (.cameraView, 204), (.cameraShot, 204), (.cameraDiscard, 204), (.cameraRetry, 204),
                (.locationSender(false), 204), (.registerPush, 204), (.removePush, 204):
                return .done
            default:
                let reason = AppLogin.errorCode(from: body)
                // Push registration requires the house's unauthorized error before it can trigger sign-in again.
                if case .registerPush = self, status == 401, reason != HouseErrors.unauthorized {
                    return .failed(status: nil, reason: reason)
                }
                return .failed(status: status, reason: reason)
            }
        } catch {
            return .failed(status: nil, reason: nil)
        }
    }

    var connection: String? {
        switch self {
        case .widgetAction(_, _, _, let key), .widgetOrder(_, _, let key), .widgetSeen(_, _, _, let key): key
        case .enter(_, let key), .leave(let key), .say(_, let key, _, _, _), .view(_, let key), .cameraView(_, let key): key
        default: nil
        }
    }

    public var json: Data? {
        let encoder = JSONEncoder()
        switch self {
        case .say(_, _, let text, let to, let images):
            struct Speech: Encodable { let text: String; let to: [String]?; let images: [HouseImageUpload]? }
            // Escaping Base64 slashes can grow four 10 MiB images past the 54 MiB body limit.
            encoder.outputFormatting = .withoutEscapingSlashes
            return try? encoder.encode(Speech(text: text, to: to.isEmpty ? nil : to, images: images.isEmpty ? nil : images))
        case .widgetAction(_, _, let press, _): return press.body
        case .widgetSeen(_, _, let version, _): return try? encoder.encode(version)
        case .widgetOrder(_, let ids, _): return try? encoder.encode(["ids": ids])
        case .answerApproval(_, let choice):
            return try? encoder.encode(["choice": choice.rawValue])
        case .read(_, let through):
            return try? encoder.encode(["through": through])
        case .cameraView(let request, _): return try? encoder.encode(request)
        case .cameraShot(let shot): return try? shot.encodeRequest()
        case .personStatus(let change, _): return try? encoder.encode(change)
        case .locationUpload(let upload): return try? encoder.encode(upload)
        case .registerPush(let registration): return try? registration.encode()
        case .wake(_, let wakeAt, _), .sleep(_, let wakeAt, _):
            return try? encoder.encode(["wake_at": wakeAt])
        case .view(let ref, _):
            struct View: Encodable {
                let conversation: ConversationRef?
                enum CodingKeys: String, CodingKey { case conversation }
                func encode(to encoder: Encoder) throws {
                    var values = encoder.container(keyedBy: CodingKeys.self)
                    try values.encode(conversation, forKey: .conversation)
                }
            }
            return try? encoder.encode(View(conversation: ref))
        default: return nil
        }
    }
}

public enum HouseRequestResult: Equatable, Sendable {
    case widgets([HouseWidget])
    case widgetInputErrors([String: String])
    case approvals(HouseApprovals)
    indirect case approval(HouseApprovalDetail)
    indirect case access(HouseAccessDetail)
    case approvalAccepted(HouseApprovalAnswer)
    case history(HouseHistory)
    case entered(HouseSnapshot)
    case sent(HouseSpeechResult)
    case media(Data)
    case locationReads(HouseLocationReads)
    case locationPresence(HouseSnapshot)
    case locationSender(HouseLocationSender)
    case locationUpload(HouseLocationUploadResult)
    case personStatus(HousePersonStatus)
    case sleepAccepted(expiresAt: Date)
    case wakeAccepted(expiresAt: Date)
    case pauseAccepted(expiresAt: Date)
    case materials(HouseCamera)
    case done
    case failed(status: Int?, reason: String?)

    var lostAuthorization: Bool {
        if case .failed(401, _) = self { return true }
        return false
    }

    var requiresConnection: Bool {
        if case .failed(409, HouseErrors.connectionRequired) = self { return true }
        return false
    }
}
