import Foundation
import PenelopeCore

@MainActor
protocol AppWorld {
    func loadHouse() -> (origin: URL?, hasCredential: Bool)
    func saveHouse(_ origin: URL?)
    func checkHouse(_ origin: URL) async -> HouseProbe.Result
    func signIn(to origin: URL) async -> SignInResult
    func connect(
        to origin: URL,
        house: @MainActor (HouseSnapshot) -> Void,
        message: @MainActor (HouseStreamMessage) -> Void
    ) async -> ConnectionEnd
    func request(_ operation: HouseRequest, at origin: URL) async -> HouseRequestResult
    func checkPushScope(_ scope: HousePushScope)
    func refreshPushAvatars(_ scope: HousePushScope, sources: [HousePushAvatar: URL], residentNames: [String: String]) async
    func invalidatePush()
    func authorizePush() async -> Bool
    func requestPushDeviceToken()
    func uploadPush(_ scope: HousePushScope, token: Data) async -> PushUploadResult
    func pushDestination(_ payload: HousePushPayload) -> HousePushDestination?
    func setPushBadge(_ count: Int)
    func openWebLink(_ url: URL)
    func forgetHouse(_ origin: URL) async -> ForgetResult
}
