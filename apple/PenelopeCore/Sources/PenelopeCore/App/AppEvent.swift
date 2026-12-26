import Foundation

public indirect enum AppEvent: Equatable, Sendable {
    case camera(CameraEvent)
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
    case tabSelected(AppTab)
    case residenceRequested(String, ResidenceAction), residenceConfirmed(Int), residenceCancelled(Int), residenceTick
    case conversationOpened(ConversationRef), conversationClosed(ConversationRef)
    case enterRoom(String), leaveRoom(String)
    case companionChanged(String, together: Bool)
    case residentWidgetOpened(String)
    case widgets(RoomWidgetEvent)
    case askDescriptionReset, cancelDescriptionReset, confirmDescriptionReset(room: String, writtenAt: String)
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
    case profileOpened(ResidentRef), profileClosed(ResidentRef)
    case personStatusSleepOpened, personStatusWakePlanOpened, personStatusWakePlanChanged(Bool), personStatusWakeTimeChanged(Date)
    case personStatusSleepRequested, personStatusAwakeRequested, personStatusWakePlanDeleted
    case personStatusNoteOpened, personStatusNoteChanged(String), personStatusNoteSaved, personStatusNoteDeleted
    case personStatusEditCancelled
    case clockChanged
    case approval(ApprovalEvent)
    case moveOpened(String), moveSelected(Int, room: String), moveConfirmed(Int), moveCancelled(Int)
    case sleepRequested(String), sleepTimeChanged(Int, Date), sleepConfirmed(Int), sleepCancelled(Int)
    case wakeRequested(ResidentRef, wakeAt: String?), wakeConfirmed(Int), wakeCancelled(Int), wakeExpired(Int)
    case retryMessage(ConversationRef, Int), dismissMessageFailure(ConversationRef, Int), expandMessageFailure(ConversationRef, Int, Bool)
    case requestFinished(Int, HouseRequest, HouseRequestResult)
    case viewTick(Int)
    case locationRestored(URL, LocationCheckpoint?)
    case locationSharingChanged(Bool), locationSettingsOpened
    case locationAuthorization(LocationAuthorization)
    case locationSenderChanged(Int, HouseRequestResult)
    case locationMeasured(LocationFix), locationResolved(Int, String?)
    case locationPresenceChecked(Int, HouseRequestResult)
    case locationUploaded(Int, HouseRequestResult), locationWorkExpired(Int)
    case locationReadsRequested, locationReadsExpanded(Bool)
    case pushReceived(HousePushPayload?, PushAction)
    case pushInspected(HousePushDestination?, PushAction)
    case pushAuthorization(Int, allowed: Bool)
    case pushDeviceToken(Data?)
    case pushUploaded(Int, Data, HouseRequestResult)
    case mediaNeeded(HouseMedia), showImage(String?), openWebLink(URL)
}

extension AppEvent {
    func connectionEnd(in state: AppState) -> ConnectionEnd? {
        let current = !state.inBackground
        let result: HouseRequestResult
        var connection: String?
        switch self {
        case .connectionEnded(let generation, let end) where current && generation == state.generation:
            return end
        case .requestFinished(let generation, let request, let reply) where current && request.usesHouseCredential:
            if reply.lostAuthorization, let attempt = request.authorizationAttempt {
                guard state.personStatusEditor.saving == attempt else { return nil }
            } else {
                guard generation == state.generation else { return nil }
            }
            result = reply
            connection = request.connection
        case .camera(.viewReply(let generation, let key, _, _, let reply))
            where current && generation == state.generation && key == state.connection:
            result = reply
            connection = key
        case .camera(.shotReply(let generation, _, let reply)) where current && generation == state.generation:
            result = reply
        case .locationSenderChanged(let ticket, let reply) where state.location.change?.ticket == ticket,
            .locationUploaded(let ticket, let reply) where state.location.sample?.ticket == ticket,
            .locationPresenceChecked(let ticket, let reply) where state.location.sample?.ticket == ticket:
            result = reply
        case .pushUploaded(let generation, let token, let reply)
            where generation == state.generation && state.push.attemptedToken == token:
            result = reply
        default:
            return nil
        }
        if result.lostAuthorization { return .unauthorized }
        if result.requiresConnection, let connection, connection == state.connection { return .failed }
        return nil
    }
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
