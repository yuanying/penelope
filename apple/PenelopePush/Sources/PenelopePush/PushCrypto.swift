import CryptoKit
import Foundation
import PenelopeCore

public enum PushCrypto {
    public static func preview(
        _ payload: HousePushPayload, for scope: HousePushScope, using privateKey: P256.KeyAgreement.PrivateKey
    ) -> HousePushPreview? {
        do {
            let envelope = payload.e
            let ephemeral = try P256.KeyAgreement.PublicKey(x963Representation: envelope.epk)
            let secret = try privateKey.sharedSecretFromKeyAgreement(with: ephemeral)
            let key = secret.hkdfDerivedSymmetricKey(using: SHA256.self,
                salt: envelope.epk + privateKey.publicKey.x963Representation,
                sharedInfo: Data("natsumi-push-v1".utf8), outputByteCount: 32)
            let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: envelope.nonce),
                ciphertext: envelope.ct.dropLast(16), tag: envelope.ct.suffix(16))
            let plaintext = try AES.GCM.open(box, using: key, authenticating: Data(payload.messageId.utf8))
            return HousePushPreview.decode(plaintext, for: scope, kind: payload.kind)
        } catch {
            return nil
        }
    }

    public static func payload(from userInfo: [AnyHashable: Any]) -> HousePushPayload? {
        guard let bytes = try? JSONSerialization.data(withJSONObject: userInfo) else { return nil }
        return HousePushPayload.decode(bytes)
    }
}
