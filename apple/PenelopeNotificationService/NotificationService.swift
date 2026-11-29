import PenelopePush
import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
    override func didReceive(
        _ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            contentHandler(request.content)
            return
        }
        let preview = PushCrypto.payload(from: content.userInfo).flatMap { PushKeychain()?.preview($0) }
        content.title = preview?.title ?? "Penelope"
        content.body = preview?.body ?? "新しい発言があります"
        content.subtitle = ""
        contentHandler(content)
    }
}
