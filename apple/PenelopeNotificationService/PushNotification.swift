import CryptoKit
import Foundation
import Intents
import PenelopeCore
import PenelopePush
import UserNotifications

enum PushNotification {
    static func prepare(
        _ original: UNNotificationContent, preview: HousePushPreview?, avatars: PushAvatarCache?
    ) -> (UNNotificationContent, INSendMessageIntent?) {
        guard let content = original.mutableCopy() as? UNMutableNotificationContent else { return (original, nil) }
        content.title = preview?.title ?? "Penelope"
        let approval = original.userInfo["kind"] as? String == "approval"
        content.body = preview?.body ?? (approval ? "承認待ちがあります" : "新しい発言があります")
        content.subtitle = ""
        guard let preview, let message = preview.communication, let face = avatars?.face(for: preview) else {
            return (content, nil)
        }

        let scope = preview.destination.scope
        let senderID = identity(scope, "resident", message.speakerID)
        let avatar = INImage(imageData: face)
        let sender = INPerson(
            personHandle: INPersonHandle(value: senderID, type: .unknown),
            nameComponents: nil, displayName: message.speakerName, image: avatar,
            contactIdentifier: nil, customIdentifier: senderID)
        let conversationID = switch message.conversation {
        case .room(let id, _): identity(scope, "room", id)
        case .direct(let id): identity(scope, "dm", id)
        case .outing: identity(scope, "outing", "")
        }
        let intent = INSendMessageIntent(
            recipients: nil, outgoingMessageType: .outgoingMessageText, content: nil,
            speakableGroupName: message.conversation.groupName.map { INSpeakableString(spokenPhrase: $0) },
            conversationIdentifier: conversationID, serviceName: nil, sender: sender, attachments: nil)
        if message.conversation.groupName != nil {
            let metadata = INSendMessageIntentDonationMetadata()
            // A named room alone renders as a DM on iOS. This push has one known recipient.
            metadata.recipientCount = 1
            intent.donationMetadata = metadata
            intent.setImage(avatar, forParameterNamed: \INSendMessageIntent.speakableGroupName)
        }
        return (content, intent)
    }

    private static func identity(_ scope: HousePushScope, _ kind: String, _ id: String) -> String {
        let key = [scope.origin.absoluteString, scope.recipientID, kind, id].map { "\($0.utf8.count):\($0)" }.joined()
        return SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}
