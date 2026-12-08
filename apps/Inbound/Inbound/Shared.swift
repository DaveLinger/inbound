import Foundation

/// What the app and its widgets share through the App Group: the server address, and the last
/// package list the app saw (so a widget has something to show when the server can't be reached).
/// iPhone only: the Mac app has no widgets or App Group, and reaching into another app's group
/// container there asks the user for permission.
enum Shared {
    static let appGroup = "group.dev.linger.inbound"

    #if os(iOS)
    static var defaults: UserDefaults { UserDefaults(suiteName: appGroup) ?? .standard }

    static var serverURL: String? {
        get { defaults.string(forKey: "serverURL") }
        set { defaults.set(newValue, forKey: "serverURL") }
    }

    private static var snapshotURL: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)?.appendingPathComponent("shipments.json")
    }

    static func saveSnapshot(_ list: [Shipment]) {
        guard let url = snapshotURL, let data = try? JSONEncoder().encode(list) else { return }
        try? data.write(to: url, options: .atomic)
    }

    static func loadSnapshot() -> [Shipment]? {
        guard let url = snapshotURL, let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode([Shipment].self, from: data)
    }

    static func clearSnapshot() {
        guard let url = snapshotURL else { return }
        try? FileManager.default.removeItem(at: url)
    }
    #else
    static var defaults: UserDefaults { .standard }
    static var serverURL: String? { get { nil } set {} }
    static func saveSnapshot(_ list: [Shipment]) {}
    static func loadSnapshot() -> [Shipment]? { nil }
    static func clearSnapshot() {}
    #endif

    /// The signed-in server, or nil when signed out.
    static func client() -> APIClient? {
        guard let s = serverURL, let url = URL(string: s), let pw = Keychain.read("password") else { return nil }
        return APIClient(base: url, password: pw)
    }
}
