import Foundation

public enum AppEvent: Equatable, Sendable {
    indirect case camera(CameraEvent)
    case launched, becameActive, movedToBackground
    case houseLoaded(URL?, hasCredential: Bool, imageSize: ComposerImageSize = .standard, reactionUsage: [String] = [])
    case settingsOpened, settingsClosed
    case addressChanged(String), addressSubmitted
    case houseChecked(URL, HouseProbe.Result)
    case signInRequested
    case signInFinished(URL, SignInResult)
    case houseFetched(Int, HouseSnapshot)
    case streamMessage(Int, HouseStreamMessage)
    case connectionEnded(Int, ConnectionEnd)
    case removeRequested, removeConfirmed, removeCancelled
    case houseForgotten(ForgetResult)
    case noticeDismissed, movementNoticeDismissed
    case sceneActive(Bool)
    case conversationOpened(ConversationRef), conversationClosed
    case enterRoom(String), leaveRoom(String)
    case companionChanged(String, together: Bool)
    case residentWidgetOpened(String)
    case rowsVisible(ConversationRef, Set<String>)
    case readOlder(ConversationRef), retryHistory(ConversationRef)
    case toggleReaction(ConversationRef, String, String)
    case retryReaction(ConversationRef, String)
    case dismissReactionFailure(ConversationRef, String)
    case reactionEchoExpired(ConversationRef, String, String, ticket: Int)
    case reactionPickerOpened(ConversationRef, String)
    case reactionPeopleOpened(ConversationRef, String, emoji: String?)
    case reactionSheetClosed, reactionQueryChanged(String)
    case copySpeech(ConversationRef, String)
    case messageChanged(ConversationRef, String), sendMessage(ConversationRef)
    case importImages(ConversationRef, UUID, count: Int)
    case imagesImported(ConversationRef, UUID, [ComposerImageImport])
    case removeDraftImage(ConversationRef, String)
    case composerImageSizeChanged(ConversationRef, ComposerImageSize)
    case composerImagesPrepared(ConversationRef, generation: Int, sendID: Int, Result<[HouseImageUpload], ComposerImageImport.Problem>)
    case restoreMessage(ConversationRef, Int)
    case roomResidents(Bool), toggleRecipient(ConversationRef, String)
    case ownProfileOpened, profileOpened(ResidentRef), profileClosed(ResidentRef)
    case personStatusSleepOpened, personStatusWakePlanOpened, personStatusWakePlanChanged(Bool), personStatusWakeTimeChanged(Date)
    case personStatusSleepRequested, personStatusAwakeRequested, personStatusWakePlanDeleted
    case personStatusNoteOpened, personStatusNoteChanged(String), personStatusNoteSaved, personStatusNoteDeleted
    case personStatusEditCancelled
    case personStatusClockChanged
    case wakeRequested(ResidentRef, wakeAt: String?), wakeConfirmed(Int), wakeCancelled(Int), wakeExpired(Int)
    case retryMessage(ConversationRef, Int), dismissMessageFailure(ConversationRef, Int), expandMessageFailure(ConversationRef, Int, Bool)
    case requestFinished(Int, HouseRequest, HouseRequestResult)
    case viewTick(Int)
    case locationRestored(URL, LocationCheckpoint?)
    case locationSharingChanged(Bool), locationSettingsOpened
    case locationAuthorization(LocationAuthorization)
    case locationSenderChanged(Int, LocationSenderResult)
    case locationMeasured(LocationFix), locationResolved(Int, String?)
    case locationPresenceChecked(Int, HouseRequestResult)
    case locationUploaded(Int, HouseLocationUploadResult), locationWorkExpired(Int)
    case locationReadsRequested, locationReadsExpanded(Bool)
    case pushReceived(HousePushPayload?, PushAction)
    case pushInspected(HousePushDestination?, PushAction)
    case pushAuthorization(Int, allowed: Bool)
    case pushDeviceToken(Data?)
    case pushUploaded(Int, Data, PushUploadResult)
    case mediaNeeded(HouseMedia), showImage(String?), openWebLink(URL)
}

public enum SignInResult: Equatable, Sendable {
    case success
    case cancelled
    case failed(SignInProblem)
}

public enum SignInProblem: Equatable, Sendable {
    case refused(String)
    case credentialInvalid
    case credentialStorage
    case failed
}

public enum ConnectionEnd: Equatable, Sendable {
    case unauthorized
    case failed
}

public enum ForgetResult: Equatable, Sendable {
    case revoked
    case revocationUnconfirmed
    case localDeletionFailed
}
