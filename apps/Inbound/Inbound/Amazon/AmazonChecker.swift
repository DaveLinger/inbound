import Foundation
import Observation

/// Runs the Amazon checks: asks the server which orders need a look, reads each order's page in
/// the hidden browser, and sends back only the parsed fields. Slow on purpose: one page at a
/// time, a few seconds apart, a few pages per run.
@Observable
final class AmazonChecker {
    /// One for the app: the views and a silent wake share its session and its "running" flag.
    static let shared = AmazonChecker()
    static let perRun = 8
    static let pause: Duration = .seconds(4)
    static let minGap: TimeInterval = 30 * 60

    var hasSession = false
    var running = false
    var progress: String?
    var lastRun: Date?
    var log: [Entry] = []

    struct Entry: Identifiable {
        let id = UUID()
        var at = Date.now
        var title: String
        var result: String
        var ok: Bool
        /// The Amazon page this check read, for copying from the Debug screen.
        var url: String?
    }

    let reader = AmazonReader()

    func refreshSession() async {
        hasSession = await AmazonWeb.hasSession()
    }

    private var loop: Task<Void, Never>?

    /// On the Mac, checks keep going after the window closes, for as long as the app runs (a Mac
    /// left on with Inbound open does the Amazon reads for every device).
    func startLoop(_ model: AppModel) {
        guard loop == nil else { return }
        loop = Task {
            while !Task.isCancelled {
                await runIfDue(model)
                try? await Task.sleep(for: .seconds(5 * 60))
            }
        }
    }

    /// Called on launch, on coming back to the app and on the app's timer: runs at most every 30 minutes.
    func runIfDue(_ model: AppModel) async {
        if let last = lastRun, Date.now.timeIntervalSince(last) < Self.minGap { return }
        await run(model)
    }

    /// `limit` and `deadline` (seconds) are for a silent wake: iOS gives about 30 seconds, so one
    /// order, and no new page once the time is mostly gone.
    func run(_ model: AppModel, limit: Int = AmazonChecker.perRun, deadline: TimeInterval? = nil) async {
        let started = Date.now
        func timeLeft() -> Bool { deadline.map { Date.now.timeIntervalSince(started) < $0 / 2 } ?? true }
        guard !running, model.isConfigured else { return }
        await refreshSession()
        // Never signed in on this device: nothing to do, and nothing to report.
        guard hasSession else { return }
        running = true
        lastRun = .now
        defer { running = false; progress = nil }
        #if os(macOS)
        let activity = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "Checking Amazon orders")
        defer { ProcessInfo.processInfo.endActivity(activity) }
        #endif

        await model.loadFeaturesIfNeeded()
        if model.usesPages, await PageRunner.run(model, kind: .amazon, limit: limit, deadline: deadline,
                                                  load: { try await self.reader.load($0) },
                                                  pause: { Self.pause },
                                                  note: { self.note($0.title, $0.result, ok: $0.ok, url: $0.url) },
                                                  signedOut: { self.hasSession = false }) != nil {
            await model.load()
            await model.loadStatus()
            return
        }

        let queue: AmazonQueue
        do { queue = try await model.amazonQueue() } catch { note("Queue", error.localizedDescription, ok: false); return }
        let items = queue.items.prefix(limit)
        if items.isEmpty { note("Amazon", "Nothing to check", ok: true); return }

        for (i, item) in items.enumerated() {
            if Task.isCancelled || (i > 0 && !timeLeft()) { break }
            if i > 0 { try? await Task.sleep(for: Self.pause) }
            progress = "Checking \(i + 1) of \(items.count)"
            guard let url = URL(string: item.url) else { continue }
            do {
                var page = try await reader.read(url)
                if let wall = AmazonParse.wall(url: page.finalURL, text: page.read?.text ?? "") {
                    let reason = wall == .challenge ? "challenge" : "signed_out"
                    try? await model.amazonUpdate(item.id, .failure(reason))
                    note(item.title, wall == .challenge ? "Robot check: stopped" : "Signed out: stopped", ok: false, url: item.url)
                    if wall == .signedOut { hasSession = false }
                    break
                }
                // An order page: take its items, then follow this shipment's "Track package" link.
                var orderItems: [AmazonPageRead.RawItem] = []
                if !page.finalURL.contains("progress-tracker"), let r = page.read, let link = r.trackLink, let next = URL(string: link), timeLeft() {
                    orderItems = r.items
                    try? await Task.sleep(for: deadline == nil ? Self.pause : .seconds(1))
                    page = try await reader.read(next)
                }
                guard var read = page.read else {
                    try? await model.amazonUpdate(item.id, .failure("unreadable"))
                    note(item.title, "Couldn't read the page", ok: false, url: page.finalURL)
                    continue
                }
                // The order page marks its own items; the tracking page doesn't, and carries ads.
                if !orderItems.isEmpty { read.items = orderItems }
                let update = AmazonParse.update(from: read)
                if update.isEmpty {
                    try? await model.amazonUpdate(item.id, .failure("unreadable"))
                    note(item.title, "Page loaded, nothing recognizable", ok: false, url: page.finalURL)
                } else {
                    try await model.amazonUpdate(item.id, update)
                    note(item.title, [update.status_text, update.eta_date.map { "ETA \($0)" }, update.items.map { "\($0.count) item(s)" }]
                        .compactMap { $0 }.joined(separator: " · "), ok: true, url: page.finalURL)
                }
            } catch {
                note(item.title, error.localizedDescription, ok: false, url: item.url)
            }
        }
        await model.load()
        await model.loadStatus()
    }

    func signedIn(_ model: AppModel) async {
        await refreshSession()
        guard hasSession else { return }
        try? await model.setAmazonState("signed_in")
        await model.loadStatus()
        lastRun = nil
        await run(model)
    }

    func signOut(_ model: AppModel) async {
        await AmazonWeb.signOut()
        hasSession = false
        try? await model.setAmazonState("signed_out", detail: "Signed out in the app")
        await model.loadStatus()
    }

    private func note(_ title: String, _ result: String, ok: Bool, url: String? = nil) {
        log.insert(Entry(title: title, result: result, ok: ok, url: url), at: 0)
        if log.count > 50 { log.removeLast(log.count - 50) }
    }
}
