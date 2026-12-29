import Foundation
import Observation
import WidgetKit
#if os(iOS)
import UIKit
#endif

/// Everything the screens share: the server connection, both lists, and the actions.
@Observable
final class AppModel {
    static let defaultServer = "https://inbound.linger.dev"
    /// The one model, also reachable from background refresh.
    static let shared = AppModel()

    var serverURL: String = UserDefaults.standard.string(forKey: "serverURL") ?? AppModel.defaultServer
    private(set) var hasPassword = Keychain.read("password") != nil

    var active: [Shipment] = []
    var archived: [Shipment] = []
    /// Each opened package's history and source email, from its last fetch.
    var details: [String: ShipmentDetail] = [:]
    /// Why a package's history didn't load, until a later load works.
    var detailErrors: [String: String] = [:]
    private var detailsLoading: Set<String> = []
    var archiveLoaded = false
    var loading = false
    var lastError: String?
    var lastLoaded: Date?
    /// Set by the empty list's button: Settings opens at the forwarding address.
    var jumpToForwarding = false
    var showingAdd = false
    /// The package being edited from a list's right-click menu.
    var editing: Shipment?
    /// A package a widget was tapped for; the Packages screen opens it.
    var openPackage: String?
    /// A copied tracking number, offered as a new package (identified by the clipboard's change count).
    struct ClipboardOffer: Identifiable { var change: Int; var id: Int { change } }
    var clipboardOffer: ClipboardOffer?
    /// A number for the Add sheet to start with.
    var addPrefill: String?

    var isConfigured: Bool { hasPassword && URL(string: serverURL) != nil }
    /// Signed in, but the server hasn't answered once since launch: show sign-in instead of empty lists.
    var cantReach: Bool { lastLoaded == nil && lastError != nil }

    init() {
        #if DEBUG
        // Local testing: `open --env INBOUND_SERVER=… --env INBOUND_PASSWORD=… Inbound.app` signs in
        // without typing. Debug builds only.
        let env = ProcessInfo.processInfo.environment
        if let server = env["INBOUND_SERVER"], let pw = env["INBOUND_PASSWORD"] {
            UserDefaults.standard.set(server, forKey: "serverURL")
            Keychain.write("password", pw)
            serverURL = server
            hasPassword = true
        }
        #endif
        // The widgets read the address from the App Group and the password from the shared Keychain group.
        Shared.serverURL = serverURL
        Keychain.shareIfNeeded("password")
    }

    private var client: APIClient? {
        guard let url = URL(string: serverURL), let pw = Keychain.read("password") else { return nil }
        return APIClient(base: url, password: pw)
    }

    /// For Push: the signed-in server.
    func serverAPI() throws -> APIClient { try api() }

    private func api() throws -> APIClient {
        guard let c = client else { throw APIError(message: "Sign in to your Inbound server first") }
        return c
    }

    /// Checks the address and password against the server before keeping them.
    func connect(server: String, password: String) async throws {
        let trimmed = server.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: trimmed), url.scheme == "https" || url.host == "localhost" else {
            throw APIError(message: "Enter an https:// address")
        }
        let _: [Shipment] = try await APIClient(base: url, password: password).get("/api/shipments")
        UserDefaults.standard.set(trimmed, forKey: "serverURL")
        Keychain.write("password", password)
        serverURL = trimmed
        Shared.serverURL = trimmed
        hasPassword = true
        await load()
    }

    /// Signs in with Apple's identity token. `code` is the invite, the first time on this server.
    func signInWithApple(server: String, identityToken: String, nonce: String, code: String?) async throws {
        let trimmed = server.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: trimmed), url.scheme == "https" || url.host == "localhost" else {
            throw APIError(message: "Enter an https:// address")
        }
        struct Body: Encodable { var identity_token: String; var nonce: String; var code: String?; var label: String }
        struct Reply: Decodable { var token: String }
        let reply: Reply = try await APIClient(base: url, password: "").send(
            "POST", "/api/auth/apple", json: Body(identity_token: identityToken, nonce: nonce, code: code, label: Self.deviceName))
        UserDefaults.standard.set(trimmed, forKey: "serverURL")
        Keychain.write("password", reply.token)
        serverURL = trimmed
        Shared.serverURL = trimmed
        hasPassword = true
        lastError = nil
        pendingJoin = nil  // closes the invite sheet
        await load()
    }

    /// Opened from an invite link: inbound://join?server=…&code=…
    struct Join: Identifiable, Equatable {
        var server: String
        var code: String
        var id: String { server + code }
    }
    var pendingJoin: Join?

    /// What the server calls this device in its list of sign-ins.
    static var deviceName: String {
        #if os(iOS)
        UIDevice.current.model
        #else
        Host.current().localizedName ?? "Mac"
        #endif
    }

    /// Signed in with Apple (a session token) rather than the server password.
    var signedInWithToken: Bool { Keychain.read("password")?.hasPrefix("inb_") == true }

    func signOut() {
        if let c = client {
            Task {
                await Push.shared.stop(c)
                // A session token is signed out on the server too, so it stops working anywhere it was copied.
                if c.password.hasPrefix("inb_") { _ = try? await c.send("POST", "/api/auth/logout") }
            }
        }
        Keychain.delete("password")
        UserDefaults.standard.removeObject(forKey: "serverFeatures")
        hasPassword = false
        me = nil
        Sweetheart.update(self)
        people = []
        active = []
        archived = []
        archiveLoaded = false
        details = [:]
        detailErrors = [:]
        Shared.clearSnapshot()
        WidgetCenter.shared.reloadAllTimelines()
        indexed = []
        IntentData.index([])
    }

    // MARK: Loading

    /// A request SwiftUI dropped (the view went away, or a newer refresh replaced it) isn't an
    /// error worth showing; macOS words it as "cancelled".
    private func report(_ error: Error) {
        if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
        lastError = error.localizedDescription
    }

    func load() async {
        guard let c = client else { return }
        loading = true
        defer { loading = false }
        do {
            active = try await c.get("/api/shipments")
            shareWithWidgets()
            shareWithSpotlight()
            if archiveLoaded { archived = try await c.get("/api/shipments?archived=1") }
            lastError = nil
            lastLoaded = .now
        } catch {
            report(error)
        }
    }

    /// Saves the list for the widgets and asks them to redraw, only when something changed so
    /// background refreshes don't spend the widgets' daily reload budget.
    private func shareWithWidgets() {
        #if os(iOS)
        guard Shared.loadSnapshot() != active else { return }
        Shared.saveSnapshot(active)
        WidgetCenter.shared.reloadAllTimelines()
        #endif
    }

    /// Spotlight and Siri's package names, redone only when the list changes.
    private var indexed: [Shipment] = []
    private func shareWithSpotlight() {
        guard indexed != active else { return }
        indexed = active
        IntentData.index(active)
    }

    func loadArchive() async {
        guard let c = client else { return }
        do {
            archived = try await c.get("/api/shipments?archived=1")
            archiveLoaded = true
        } catch {
            report(error)
        }
    }

    func shipment(_ id: String) -> Shipment? {
        active.first { $0.id == id } ?? archived.first { $0.id == id }
    }

    /// Loads a package's history into `details`. A failure is retried once (a phone back from sleep
    /// can drop the first request), then kept in `detailErrors` so the view says so.
    func loadDetail(_ id: String) async {
        guard !detailsLoading.contains(id) else { return }
        detailsLoading.insert(id)
        defer { detailsLoading.remove(id) }
        for attempt in 0..<2 {
            do {
                _ = try await detail(id)
                detailErrors[id] = nil
                return
            } catch {
                if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
                detailErrors[id] = error.localizedDescription
                if attempt == 0 { try? await Task.sleep(for: .seconds(1)) }
            }
        }
    }

    func detail(_ id: String) async throws -> ShipmentDetail {
        let data = try await api().send("GET", "/api/shipments/\(id)")
        let s = try JSONDecoder.api.decode(Shipment.self, from: data)
        let extra = try JSONDecoder.api.decode(ShipmentExtras.self, from: data)
        replace(s)
        let d = ShipmentDetail(shipment: s, events: extra.events, sourceEmail: extra.sourceEmail, tracking: extra.tracking)
        details[id] = d
        return d
    }

    private func replace(_ s: Shipment) {
        if let i = active.firstIndex(where: { $0.id == s.id }) {
            // The list has started_at; a single fetch doesn't.
            var merged = s
            merged.startedAt = active[i].startedAt
            active[i] = merged
        }
        if let i = archived.firstIndex(where: { $0.id == s.id }) { archived[i] = s }
    }

    // MARK: Settings and Debug

    var status: ServerStatus?
    var emails: [InboundEmailLog] = []

    func loadStatus() async {
        guard let c = client else { return }
        do {
            status = try await c.get("/api/status")
            // Kept for a wake in the background, which reads pages before it has the status.
            UserDefaults.standard.set(status?.features ?? [], forKey: "serverFeatures")
            pagesMissing = false
        } catch { report(error) }
        if latestServerVersion == nil { await loadLatestServerVersion() }
    }

    /// The oldest server this build works with. Raise it only when the app needs something new
    /// from the server; Settings then says the server must be updated rather than that it can be.
    static let minServerVersion = 0

    /// The newest server version, from server-version.json in the public repo.
    var latestServerVersion: Int?

    private func loadLatestServerVersion() async {
        struct File: Decodable { var version: Int }
        let url = URL(string: "https://raw.githubusercontent.com/DaveLinger/inbound/main/server-version.json")!
        guard let (data, _) = try? await URLSession.shared.data(from: url) else { return }
        latestServerVersion = (try? JSONDecoder().decode(File.self, from: data))?.version
    }

    enum ServerUpdate { case available, required }

    /// Whether the connected server is behind: nil when it's current (or it can't be told).
    var serverUpdate: ServerUpdate? {
        guard let st = status else { return nil }
        let v = st.serverVersion ?? 0
        if v < Self.minServerVersion { return .required }
        if let latest = latestServerVersion, v < latest { return .available }
        return nil
    }

    var settings: ServerSettings?
    /// Who's signed in; nil on servers from before people could share one.
    var me: Me?
    /// Everyone on the server, for its owner.
    var people: [Person] = []

    /// Who's signed in. A server from before people answers 404 and `me` stays nil.
    func loadMe() async {
        guard let c = client else { return }
        // Offline, nothing changes (the heart stays where it was).
        guard let m: Me = try? await c.get("/api/me") else { return }
        me = m
        Sweetheart.update(self)
    }

    func loadSettings() async {
        guard let c = client else { return }
        await loadMe()
        if me?.isOwner == true { await loadPeople() }
        // Servers from before settings could be entered in the app answer 404; Settings then
        // shows the keys from /api/status, read-only.
        settings = try? await c.get("/api/settings")
    }

    /// Sends a change to `PUT /api/settings`. The server tries new keys first and refuses ones
    /// the service rejects, with a message to show.
    func saveSettings(_ body: [String: Any]) async throws {
        guard let c = client else { throw APIError(message: "Not signed in") }
        let data = try await c.send("PUT", "/api/settings", body: try JSONSerialization.data(withJSONObject: body))
        settings = try JSONDecoder.api.decode(ServerSettings.self, from: data)
        await loadStatus()
    }

    func loadEmails() async {
        guard let c = client else { return }
        do { emails = try await c.get("/api/emails") } catch { report(error) }
    }

    // MARK: Amazon (read on this device; only parsed fields go to the server)

    func amazonQueue() async throws -> AmazonQueue {
        try await api().get("/api/client/amazon/queue")
    }

    func amazonUpdate(_ id: String, _ u: AmazonUpdate) async throws {
        try await api().send("POST", "/api/shipments/\(id)/client-update", body: try JSONEncoder().encode(u))
    }

    func webQueue() async throws -> WebQueue {
        try await api().get("/api/client/web/queue")
    }

    func webRead(_ id: String, _ page: Data) async throws -> WebReadResult {
        try JSONDecoder.api.decode(WebReadResult.self, from: try await api().send("POST", "/api/shipments/\(id)/web-read", body: page))
    }

    // MARK: Page profiles (servers with the "pages" feature)

    /// Set when the server answered the page routes with "not found": an older server, whatever its status said.
    var pagesMissing = false

    /// Read pages with the server's profiles and send them to the page routes, rather than the old
    /// built-in readers and routes. Developer mode can force the old way, to test it against a new server.
    var usesPages: Bool {
        guard !pagesMissing, !UserDefaults.standard.bool(forKey: "forceOldRoutes") else { return false }
        let features = status?.features ?? UserDefaults.standard.stringArray(forKey: "serverFeatures") ?? []
        return features.contains("pages")
    }

    /// Before a run: the status (and so what the server can do), if this launch hasn't loaded it yet.
    func loadFeaturesIfNeeded() async {
        if status == nil { await loadStatus() }
    }

    func pageQueue(amazon: Bool, carriers: Bool, limit: Int) async throws -> PageQueue {
        try await api().get("/api/client/pages/queue?amazon=\(amazon ? 1 : 0)&carriers=\(carriers ? 1 : 0)&limit=\(limit)")
    }

    func pageRead(_ id: String, reads: [[String: Any]]) async throws -> PageReadResult {
        var body: [String: Any] = reads.count == 1 ? reads[0] : ["reads": reads]
        body["tz"] = TimeZone.current.identifier
        let data = try JSONSerialization.data(withJSONObject: body)
        return try JSONDecoder.api.decode(PageReadResult.self, from: try await api().send("POST", "/api/shipments/\(id)/page-read", body: data))
    }

    func setAmazonState(_ state: String, detail: String? = nil) async throws {
        try await api().send("POST", "/api/client/amazon/state", body: try JSONEncoder().encode(["state": state, "detail": detail]))
    }

    // MARK: Actions

    struct NewPackage: Encodable {
        var tracking_number: String?
        var title: String?
        var direction: String
        var merchant: String?
        var counterparty: String?
        var eta_date: String?
        /// "other" for a carrier Inbound can't track, named in carrier_name.
        var carrier: String?
        var carrier_name: String?
    }

    private struct Created: Decodable { var shipment: Shipment }

    func add(_ p: NewPackage) async throws -> Shipment {
        let created: Created = try await api().send("POST", "/api/shipments", json: p)
        await load()
        return created.shipment
    }

    func detect(_ number: String) async -> CarrierGuess? {
        // Everything encoded: a pasted link has its own "&" and "=".
        guard let q = number.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else { return nil }
        return try? await client?.get("/api/detect?n=\(q)")
    }

    /// Fields to change; a nil value clears the field.
    func update(_ id: String, _ patch: [String: String?]) async throws {
        let s: Shipment = try await api().send("PATCH", "/api/shipments/\(id)", json: patch)
        replace(s)
    }

    func markDelivered(_ id: String) async {
        await act { try await $0.send("POST", "/api/shipments/\(id)/delivered") }
    }

    func archive(_ id: String) async {
        await act { try await $0.send("POST", "/api/shipments/\(id)/archive") }
    }

    func delete(_ id: String) async {
        await act { try await $0.send("DELETE", "/api/shipments/\(id)") }
    }

    func refresh(_ id: String) async {
        await act { try await $0.send("POST", "/api/shipments/\(id)/refresh") }
    }

    private func act(_ f: (APIClient) async throws -> Data) async {
        do {
            _ = try await f(try api())
            lastError = nil
        } catch {
            report(error)
        }
        await load()
    }
}
