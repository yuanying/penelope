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
    func openWebLink(_ url: URL)
    func forgetHouse(_ origin: URL) async -> ForgetResult
}
