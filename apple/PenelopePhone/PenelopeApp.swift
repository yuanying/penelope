import AppIntents
import PenelopeCore
import PenelopePush
import SwiftUI
import UserNotifications

@main
struct PenelopeApp: App {
    @UIApplicationDelegateAdaptor private var delegate: AppDelegate
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            ScreenView(model: delegate.root.model)
                .onChange(of: scenePhase, initial: true) { _, phase in
                    delegate.root.sceneActive(phase == .active)
                }
        }
    }
}

/// The only thing that holds the root, and it holds nothing else of the tree (ADR-0063). What iOS says to the app
/// arrives here and is passed to the root.
@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    let root = AppDelegate.makeRoot()

    private static func makeRoot() -> RootComponent {
        #if DEBUG
            if let scene = DemoWorld.requested {
                let demo = DemoWorld(scene: scene)
                return RootComponent(world: demo, script: demo.script, readyScript: demo.readyScript)
            }
        #endif
        return RootComponent(world: LiveWorld())
    }

    func application(
        _ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        AppDependencyManager.shared.add(dependency: OpenResidentWidgetAction { [weak root = self.root] id in
            root?.openResidentWidget(id)
        })
        UNUserNotificationCenter.current().delegate = self
        let center = NotificationCenter.default
        center.addObserver(
            self, selector: #selector(becameActive), name: UIApplication.didBecomeActiveNotification, object: nil)
        center.addObserver(
            self, selector: #selector(movedToBackground), name: UIApplication.didEnterBackgroundNotification,
            object: nil)
        center.addObserver(self, selector: #selector(significantTimeChanged), name: UIApplication.significantTimeChangeNotification, object: nil)
        center.addObserver(self, selector: #selector(significantTimeChanged), name: .NSSystemTimeZoneDidChange, object: nil)
        root.launch()
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        root.pushDeviceToken(token)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error) {
        root.pushDeviceToken(nil)
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
        withCompletionHandler complete: @escaping @Sendable (UNNotificationPresentationOptions) -> Void
    ) {
        let remote = notification.request.trigger is UNPushNotificationTrigger
        let payload = remote ? PushCrypto.payload(from: notification.request.content.userInfo) : nil
        Task { @MainActor in
            complete(remote && root.shouldPresentPush(payload) ? [.banner, .list, .sound] : [])
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler complete: @escaping @Sendable () -> Void
    ) {
        let request = response.notification.request
        let open = response.actionIdentifier == UNNotificationDefaultActionIdentifier && request.trigger is UNPushNotificationTrigger
        let payload = open ? PushCrypto.payload(from: request.content.userInfo) : nil
        Task { @MainActor in
            if open { root.tappedPush(payload) }
            // UIKit updates scene restoration state when the response completes.
            complete()
        }
    }

    @objc private func becameActive() {
        root.becameActive()
    }

    @objc private func significantTimeChanged() {
        root.significantTimeChanged()
    }

    @objc private func movedToBackground() {
        root.movedToBackground()
    }
}
