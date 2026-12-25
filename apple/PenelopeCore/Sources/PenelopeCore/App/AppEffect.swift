import Foundation

public enum AppEffect: Equatable, Sendable {
    /// Returns houseLoaded.
    case loadHouse
    case saveHouse(URL?)
    /// Returns houseChecked.
    case checkHouse(URL)
    /// Returns signInFinished.
    case signIn(URL)
    /// Returns houseFetched, then streamMessage events and connectionEnded.
    case connect(URL, generation: Int, after: Int)
    case closeConnection
    /// Returns requestFinished with the same generation and request.
    case houseRequest(URL, generation: Int, HouseRequest)
    /// Returns wakeExpired for this attempt at the house's deadline.
    case waitForWake(Int, until: Date)
    /// Returns residenceTick at a pause deadline or when returning home is safe.
    case waitForResidence(until: Date)
    /// Returns imagesImported with the same conversation and ticket.
    case readComposerImages(ConversationRef, UUID, limit: Int)
    /// Returns composerImagesPrepared for this send.
    case prepareComposerImages(ConversationRef, generation: Int, sendID: Int, [ComposerImageEncoding])
    case saveComposerImageSize(ComposerImageSize)
    /// Returns viewTick unless a subsequent view update cancels it.
    case refreshView(generation: Int)
    case openWebLink(URL), copyText(String, announcement: String? = nil)
    /// Returns reactionEchoExpired if a successful edit has not settled on the stream.
    case waitForReactionEcho(ConversationRef, String, String, ticket: Int)
    case saveReactionUsage([String])
    /// Returns locationRestored and starts observing locationAuthorization.
    case restoreLocation(URL)
    case saveLocation(URL, LocationCheckpoint?)
    /// Returns locationAuthorization through the platform observer.
    case authorizeLocation
    case openLocationSettings
    /// Location updates return as locationMeasured.
    case monitorLocation(Bool), measureLocation
    /// Returns locationPresenceChecked for this ticket without sending a fix.
    case checkLocationPresence(URL, Int)
    /// Returns locationResolved for this ticket.
    case resolveLocation(Int, LocationFix)
    /// Returns locationSenderChanged for this ticket.
    case changeLocationSender(URL, Int, enabled: Bool)
    /// Returns locationUploaded for this ticket.
    case locationUpload(URL, Int, HouseLocationUpload)
    case cancelLocationWork
    case checkPushScope(HousePushScope)
    /// Best effort; no result event.
    case refreshPushAvatars(HousePushScope, [HousePushAvatar: URL], residentNames: [String: String])
    case invalidatePush
    /// Returns pushAuthorization for this generation.
    case authorizePush(generation: Int)
    /// AppDelegate returns pushDeviceToken, including failure.
    case requestPushDeviceToken
    /// Returns pushUploaded for this generation and token.
    case uploadPush(HousePushScope, generation: Int, token: Data)
    /// Returns pushInspected without exposing the preview text to the mediator.
    case inspectPush(HousePushPayload?, PushAction)
    case presentPush(Bool)
    case setPushBadge(Int)
    /// Returns houseForgotten.
    case forgetHouse(URL)
    /// Returns camera.hardware for an open view.
    case cameraHardware(UUID?, facing: CameraFacing = .back, depth: Bool)
    /// Returns camera.measured with the same view and probe number.
    case measureCameraDepth(UUID, Int, CameraPoint)
    case storeCameraPreferences(CameraPreferences)
    /// Returns camera.viewReply with the monotonic time when the request started.
    case updateCameraView(URL, Int, String, CameraViewRequest)
    /// Returns camera.image for this view and connection generation.
    case fetchCameraImage(URL, UUID, Int, String)
    /// Returns camera.saved for this capture.
    case takeCameraPhoto(CameraCapture)
    case storeCameraShots([CameraShotNotice])
    /// Returns camera.shotReply for this connection generation and notice ID.
    case submitCameraShot(CameraShotNotice, generation: Int)
    /// Returns camera.tick for an open view or a pending upload.
    case cameraTick(after: TimeInterval)
}
