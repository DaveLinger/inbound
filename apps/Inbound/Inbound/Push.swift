import Foundation
import Observation
import UserNotifications
#if os(iOS)
import UIKit
#else
import AppKit
#endif

/// Push notifications. The app gets a device token from Apple, trades it at the Inbound relay
/// for a handle (the token sealed, so the server never sees it), and gives the server that
/// handle along with the choices from Settings. The server then sends through the relay.
///
/// The device registers even with notifications off (choosing none), so the server can wake it
/// silently to read carrier tracking pages. Silent pushes need no permission and show nothing.
@Observable
final class Push {
    static let shared = Push()

    var lastError: String?
    var testing = false
    var testResult: String?

    @ObservationIgnored private weak var model: AppModel?
    @ObservationIgnored private var token: String?
    @ObservationIgnored private var syncTask: Task<Void, Never>?
    @ObservationIgnored private var lastSent: String?

    private let defaults = UserDefaults.standard
    private var enabled: Bool { defaults.bool(forKey: "notify.enabled") }

    private init() {
        // Any change to the choices (they live in UserDefaults) is sent on, a moment later.
        NotificationCenter.default.addObserver(forName: UserDefaults.didChangeNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { Push.shared.scheduleSync() }
        }
    }

    /// Call once the app is signed in, and again when that changes.
    func start(_ model: AppModel) {
        self.model = model
        lastSent = nil
        guard model.isConfigured else { return }
        register()
    }

    private func register() {
        #if os(iOS)
        UIApplication.shared.registerForRemoteNotifications()
        #else
        NSApplication.shared.registerForRemoteNotifications()
        #endif
    }

    /// Signing out: this device gets no more notifications. Apple is told to stop first, which
    /// works offline too; then the server (as the account signing out) forgets the device.
    func stop(_ api: APIClient) async {
        let pending = syncTask
        pending?.cancel()
        syncTask = nil
        token = nil
        lastSent = nil
        #if os(iOS)
        UIApplication.shared.unregisterForRemoteNotifications()
        #else
        NSApplication.shared.unregisterForRemoteNotifications()
        #endif
        // A registration already on its way to the server lands first, so this undoes it.
        await pending?.value
        guard let handle = defaults.string(forKey: "push.handle"), let body = try? JSONEncoder().encode(["handle": handle]) else { return }
        _ = try? await api.send("POST", "/api/devices/remove", body: body)
    }

    // MARK: From the app delegate

    func didRegister(_ deviceToken: Data) {
        token = deviceToken.map { String(format: "%02x", $0) }.joined()
        lastError = nil
        scheduleSync(now: true)
    }

    func didFail(_ error: Error) {
        lastError = "This device couldn't get a push token: \(error.localizedDescription)"
    }

    // MARK: Keeping the server up to date

    func scheduleSync(now: Bool = false) {
        guard model?.isConfigured == true else { return }
        if token == nil {
            register()
            return
        }
        // Nothing worth sending since last time.
        if signature() == lastSent && lastError == nil { return }
        syncTask?.cancel()
        syncTask = Task {
            if !now { try? await Task.sleep(for: .seconds(1)) }
            guard !Task.isCancelled else { return }
            await sync()
        }
    }

    private func signature() -> String {
        "\(model?.serverURL ?? "")|\(enabled)|\(token ?? "")|\(String(data: (try? JSONEncoder().encode(prefs())) ?? Data(), encoding: .utf8) ?? "")"
    }

    private func sync() async {
        guard let model, let api = try? model.serverAPI() else { return }
        let sig = signature()
        do {
            if let token {
                // Notifications off: no events, but the server can still wake the app for page reads.
                var p = prefs()
                if !enabled { p.events = [] }
                let handle = try await relayHandle(token: token, relay: model.status?.push?.relay)
                try await api.send("PUT", "/api/devices", body: try JSONEncoder().encode(DeviceBody(handle: handle, name: deviceName, prefs: p)))
            }
            lastSent = sig
            lastError = nil
        } catch {
            lastError = error.localizedDescription
        }
    }

    /// The handle for this token, from the relay the server uses (cached until either changes).
    private func relayHandle(token: String, relay: String?) async throws -> String {
        let relay = (relay ?? Self.defaultRelay).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let key = "\(relay)|\(token)"
        if defaults.string(forKey: "push.handleFor") == key, let h = defaults.string(forKey: "push.handle") { return h }
        guard let url = URL(string: relay + "/v1/register") else { throw APIError(message: "Bad relay address") }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONEncoder().encode(RegisterBody(token: token, sandbox: Self.sandbox))
        let (data, res) = try await URLSession.shared.data(for: req)
        guard (res as? HTTPURLResponse)?.statusCode == 200, let h = try? JSONDecoder().decode([String: String].self, from: data)["handle"] else {
            throw APIError(message: "The push relay didn't answer. Try again later.")
        }
        defaults.set(h, forKey: "push.handle")
        defaults.set(key, forKey: "push.handleFor")
        return h
    }

    /// Sends one notification through the whole path: server, relay, Apple, this device.
    func sendTest() async {
        guard let model, let api = try? model.serverAPI() else { return }
        testing = true
        testResult = nil
        defer { testing = false }
        await sync()
        guard let handle = defaults.string(forKey: "push.handle") else {
            testResult = lastError ?? "Still setting up. Try again in a moment."
            return
        }
        do {
            try await api.send("POST", "/api/devices/test", body: try JSONEncoder().encode(["handle": handle]))
            testResult = "Sent. It should arrive in a few seconds."
        } catch {
            testResult = error.localizedDescription
        }
    }

    // MARK: What gets sent

    static let defaultRelay = "https://push.linger.dev"

    /// Debug builds get sandbox tokens; TestFlight and App Store builds get production ones.
    static var sandbox: Bool {
        #if DEBUG
        true
        #else
        false
        #endif
    }

    private var deviceName: String {
        #if os(iOS)
        UIDevice.current.name
        #else
        Host.current().localizedName ?? "Mac"
        #endif
    }

    func prefs() -> Prefs {
        let quietOn = defaults.bool(forKey: "notify.quiet")
        let start = defaults.object(forKey: "notify.quietStart") as? Int ?? 22 * 60
        let end = defaults.object(forKey: "notify.quietEnd") as? Int ?? 7 * 60
        return Prefs(
            events: NotifyEvent.allCases.filter { defaults.object(forKey: $0.key) as? Bool ?? $0.defaultOn }.map(\.rawValue),
            known: NotifyEvent.allCases.map(\.rawValue),
            outgoing: defaults.bool(forKey: "notify.outgoing"),
            combine: defaults.object(forKey: "notify.combine") as? Bool ?? true,
            quiet: quietOn ? Prefs.Quiet(start: start, end: end) : nil,
            timeZone: TimeZone.current.identifier
        )
    }

    struct Prefs: Codable, Equatable {
        struct Quiet: Codable, Equatable { var start: Int; var end: Int }
        var events: [String]
        /// Every choice this build offers, so the server can tell "turned off" from "not offered yet".
        var known: [String]?
        var outgoing: Bool
        var combine: Bool
        var quiet: Quiet?
        var timeZone: String
    }

    private struct DeviceBody: Encodable { var handle: String; var name: String; var prefs: Prefs }
    private struct RegisterBody: Encodable { var token: String; var sandbox: Bool }
}

// MARK: App delegate: device tokens, and showing notifications while the app is open

#if os(iOS)
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        NotificationButtons.register()
        BackgroundRefresh.register()
        return true
    }
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Push.shared.didRegister(deviceToken)
    }
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        Push.shared.didFail(error)
    }
    /// A silent push from the server: packages only this app can check are due (carrier pages,
    /// Amazon orders or both). iOS allows about 30 seconds, so a page or two at most.
    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any],
                     fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
        let wake = userInfo["wake"] as? String
        let web = wake == "web"
        let amazon = wake == "amazon" || userInfo["amazon"] != nil
        guard web || amazon else { return completionHandler(.noData) }
        nonisolated(unsafe) let done = completionHandler
        Task {
            var n = 0
            if web { n = await CarrierWebChecker.shared.run(AppModel.shared, limit: amazon ? 1 : 3, deadline: amazon ? 10 : 20) }
            if amazon {
                let before = AmazonChecker.shared.lastRun
                await AmazonChecker.shared.run(AppModel.shared, limit: 1, deadline: web ? 12 : 20)
                if AmazonChecker.shared.lastRun != before { n += 1 }
            }
            done(n > 0 ? .newData : .noData)
        }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }
    /// Tapping a package's notification opens that package.
    /// The system calls this on the main thread and expects the handler back there.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        NotificationButtons.handle(response, completionHandler)
    }
}
#else
final class AppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        UNUserNotificationCenter.current().delegate = self
        NotificationButtons.register()
    }
    func application(_ application: NSApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Push.shared.didRegister(deviceToken)
    }
    func application(_ application: NSApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        Push.shared.didFail(error)
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }
    /// Tapping a package's notification opens that package.
    /// The system calls this on the main thread and expects the handler back there.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        NotificationButtons.handle(response, completionHandler)
    }
}
#endif

// MARK: Notification buttons

/// Buttons under a package's notification, by the category the server sends: a delivered package
/// can be archived from there; any other news about a package offers to open it.
enum NotificationButtons {
    static let archive = "archive"
    static let open = "open"

    static func register() {
        let archiveAction = UNNotificationAction(identifier: archive, title: "Archive", options: [],
                                                 icon: UNNotificationActionIcon(systemImageName: "archivebox"))
        let openAction = UNNotificationAction(identifier: open, title: "Open", options: [.foreground],
                                              icon: UNNotificationActionIcon(systemImageName: "shippingbox"))
        UNUserNotificationCenter.current().setNotificationCategories([
            UNNotificationCategory(identifier: "delivered", actions: [archiveAction], intentIdentifiers: []),
            UNNotificationCategory(identifier: "package", actions: [openAction], intentIdentifiers: []),
        ])
    }

    /// Called on the main thread. Archive runs in the background (the app may not be on screen)
    /// and reports back once the server has it; a tap or Open shows the package.
    nonisolated static func handle(_ response: UNNotificationResponse, _ completionHandler: @escaping () -> Void) {
        let id = response.notification.request.content.userInfo["shipmentId"] as? String
        let action = response.actionIdentifier
        nonisolated(unsafe) let done = completionHandler
        MainActor.assumeIsolated {
            guard let id else { return done() }
            if action == archive {
                Task {
                    await AppModel.shared.archive(id)
                    done()
                }
            } else {
                AppModel.shared.openPackage = id
                done()
            }
        }
    }
}
