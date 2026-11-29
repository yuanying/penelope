import Foundation
import Intents
import PenelopePush
import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
    private let lock = NSLock()
    private var pending: PendingNotification?

    override func didReceive(
        _ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        let preview = PushCrypto.payload(from: request.content.userInfo).flatMap { PushKeychain()?.preview($0) }
        let (content, intent) = PushNotification.prepare(request.content, preview: preview, avatars: PushAvatarCache())
        guard let intent else {
            contentHandler(content)
            return
        }

        let delivery = PendingNotification(fallback: content, intent: intent, handler: contentHandler)
        lock.withLock { pending = delivery }
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .incoming
        interaction.donate { _ in
            // A Siri indexing error does not prevent UserNotifications from using the intent.
            delivery.finish(updating: true)
        }
    }

    override func serviceExtensionTimeWillExpire() {
        let delivery = lock.withLock { pending }
        delivery?.finish()
    }
}

// The content and intent are never mutated after initialization; the lock protects the handler.
private final class PendingNotification: @unchecked Sendable {
    private let fallback: UNNotificationContent
    private let intent: INSendMessageIntent
    private let lock = NSLock()
    private var handler: ((UNNotificationContent) -> Void)?

    init(fallback: UNNotificationContent, intent: INSendMessageIntent, handler: @escaping (UNNotificationContent) -> Void) {
        self.fallback = fallback
        self.intent = intent
        self.handler = handler
    }

    func finish(updating: Bool = false) {
        let content = updating ? try? fallback.updating(from: intent) : nil
        let deliver = lock.withLock {
            let deliver = handler
            handler = nil
            return deliver
        }
        deliver?(content ?? fallback)
    }
}
