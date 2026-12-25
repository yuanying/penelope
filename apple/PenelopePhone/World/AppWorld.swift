import AVFoundation
import Foundation
import PenelopeCore
import UIKit

@MainActor
protocol AppWorld {
    func loadHouse() -> (origin: URL?, hasCredential: Bool)
    func saveHouse(_ origin: URL?)
    func loadComposerImageSize() -> ComposerImageSize
    func saveComposerImageSize(_ size: ComposerImageSize)
    func loadReactionUsage() -> [String]
    func saveReactionUsage(_ names: [String])
    func checkHouse(_ origin: URL) async -> HouseProbe.Result
    func signIn(to origin: URL) async -> SignInResult
    func connect(
        to origin: URL,
        house: @MainActor (HouseSnapshot) -> Void,
        message: @MainActor (HouseStreamMessage) -> Void
    ) async -> ConnectionEnd
    func request(_ operation: HouseRequest, at origin: URL) async -> HouseRequestResult
    var cameraSession: AVCaptureSession? { get }
    var cameraViewfinder: CameraViewfinder { get }
    func startCamera(facing: CameraFacing, depth: Bool) async -> (status: CameraHardwareStatus, depthSupport: CameraDepthSupport)
    func stopCamera()
    func measureCameraDepth(at point: CameraPoint) async -> CameraDepthReading
    func takePhoto(_ capture: CameraCapture) async -> (ComposerImageImport?, Bool)
    func restoreCameraShots() -> [CameraShotNotice]
    func storeCameraShots(_ notices: [CameraShotNotice])
    func restoreCameraPreferences() -> CameraPreferences
    func storeCameraPreferences(_ preferences: CameraPreferences)
    func restoreLocation(at origin: URL) -> LocationCheckpoint?
    func saveLocation(_ checkpoint: LocationCheckpoint?, at origin: URL)
    func observeLocation(_ sink: EventSink)
    func authorizeLocation()
    func monitorLocation(_ enabled: Bool)
    func measureLocation()
    func resolveLocation(_ fix: LocationFix) async -> String?
    func cancelLocationResolution()
    func openLocationSettings()
    func checkPushScope(_ scope: HousePushScope)
    func refreshPushAvatars(_ scope: HousePushScope, sources: [HousePushAvatar: URL], residentNames: [String: String]) async
    func invalidatePush()
    func authorizePush() async -> Bool
    func requestPushDeviceToken()
    func uploadPush(_ scope: HousePushScope, token: Data) async -> HouseRequestResult
    func pushDestination(_ payload: HousePushPayload) -> HousePushDestination?
    func setPushBadge(_ count: Int)
    func openWebLink(_ url: URL)
    func forgetHouse(_ origin: URL) async -> ForgetResult
}

extension AppWorld {
    func copyText(_ text: String, announcement: String?) {
        UIPasteboard.general.string = text
        if let announcement {
            let queued = NSAttributedString(string: announcement, attributes: [.accessibilitySpeechQueueAnnouncement: true])
            UIAccessibility.post(notification: .announcement, argument: queued)
        }
    }
}
