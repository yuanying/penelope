import Foundation

public enum AppEvent: Equatable, Sendable {
    case launched, becameActive, movedToBackground
    case houseLoaded(URL?, hasCredential: Bool)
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
    case noticeDismissed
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
