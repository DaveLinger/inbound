import SwiftUI
import WebKit
#if os(iOS)
import BackgroundTasks
#endif

/// Carrier tracking pages, read in a hidden browser for packages neither the carrier's API nor
/// 17TRACK can track (USPS only tracks your own labels for free; UPS refuses personal accounts).
/// The page script only collects the page's raw strings; the server reads them, so a wording
/// change on a carrier's site is fixed without an app update.
///
/// Order of preference: the carrier's API, then 17TRACK (both on the server), then the Mac app
/// (it can check whenever it's running), then the iPhone (when it's open, or when iOS gives it a
/// moment in the background). The server hands out a package only when it's due, so devices
/// don't double up.
struct WebQueue: Decodable {
    struct Item: Decodable, Identifiable {
        var id: String
        var title: String
        var carrier: String
        var trackingNumber: String
        var url: String
    }
    var pausedUntil: String?
    var items: [Item]
}

struct WebReadResult: Decodable {
    var ok: Bool
    var error: String?
    var stop: Bool?
    var statusText: String?
    var etaDate: String?
}

@Observable
final class CarrierWebChecker {
    static let shared = CarrierWebChecker()

    /// At most this many pages per run, a few seconds apart.
    static let perRun = 6
    /// Runs start about every 30 minutes, give or take, so the visits don't look like a clock.
    static let gap: ClosedRange<TimeInterval> = 25 * 60 ... 40 * 60

    var running = false
    var progress: String?
    var lastRun: Date?
    private var nextGap = CarrierWebChecker.gap.lowerBound
    var log: [Entry] = []

    struct Entry: Identifiable {
        let id = UUID()
        var at = Date.now
        var title: String
        var result: String
        var ok: Bool
    }

    let reader = CarrierWebReader()
    private var loop: Task<Void, Never>?

    /// On the Mac, checks keep going after the window closes, for as long as the app runs.
    func startLoop(_ model: AppModel) {
        guard loop == nil else { return }
        loop = Task {
            while !Task.isCancelled {
                await runIfDue(model)
                try? await Task.sleep(for: .seconds(5 * 60))
            }
        }
    }

    func runIfDue(_ model: AppModel) async {
        if let last = lastRun, Date.now.timeIntervalSince(last) < nextGap { return }
        await run(model)
    }

    /// One pass through what the server says is due. Returns how many pages were read. With a
    /// `deadline` (seconds; a background wake), no new page starts after it and pages follow
    /// each other faster.
    @discardableResult
    func run(_ model: AppModel, limit: Int = CarrierWebChecker.perRun, deadline: TimeInterval? = nil) async -> Int {
        let started = Date.now
        guard !running, model.isConfigured else { return 0 }
        running = true
        lastRun = .now
        nextGap = .random(in: Self.gap)
        defer { running = false; progress = nil }
        #if os(macOS)
        let activity = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "Checking carrier tracking pages")
        defer { ProcessInfo.processInfo.endActivity(activity) }
        #endif

        await model.loadFeaturesIfNeeded()
        if model.usesPages, let n = await PageRunner.run(model, kind: .carrier, limit: limit, deadline: deadline,
                                                         load: { try await self.reader.load($0) },
                                                         pause: { deadline == nil ? .seconds(Double.random(in: 6...15)) : .seconds(Double.random(in: 2...4)) },
                                                         note: { self.note($0.title, $0.result, ok: $0.ok) }) {
            if n > 0 { await model.load() }
            return n
        }

        let queue: WebQueue
        do { queue = try await model.webQueue() } catch { note("Queue", error.localizedDescription, ok: false); return 0 }
        if queue.pausedUntil != nil { note("Carrier sites", "Paused after a robot check", ok: false); return 0 }
        let items = queue.items.prefix(limit)
        if items.isEmpty { return 0 }

        var read = 0
        for (i, item) in items.enumerated() {
            if Task.isCancelled { break }
            if let deadline, i > 0, Date.now.timeIntervalSince(started) > deadline / 2 { break }
            // A person moving between tabs, not a script.
            if i > 0 { try? await Task.sleep(for: .seconds(deadline == nil ? Double.random(in: 6...15) : Double.random(in: 2...4))) }
            progress = "Checking \(i + 1) of \(items.count)"
            guard let url = URL(string: item.url) else { continue }
            do {
                let page = try await reader.read(url)
                let r = try await model.webRead(item.id, page)
                read += 1
                if r.ok {
                    note(item.title, [r.statusText, r.etaDate.map { "ETA \($0)" }].compactMap { $0 }.joined(separator: " · "), ok: true)
                } else {
                    note(item.title, r.error.map { $0.replacingOccurrences(of: "_", with: " ") } ?? "Couldn't read the page", ok: false)
                }
                if r.stop == true { break }
            } catch {
                note(item.title, error.localizedDescription, ok: false)
            }
        }
        if read > 0 { await model.load() }
        return read
    }

    private func note(_ title: String, _ result: String, ok: Bool) {
        log.insert(Entry(title: title, result: result, ok: ok), at: 0)
        if log.count > 50 { log.removeLast(log.count - 50) }
    }
}

// MARK: iPhone background refresh

#if os(iOS)
enum BackgroundRefresh {
    static let id = "dev.linger.inbound.refresh"

    /// Must run before the app finishes launching. The handler is main-actor code (the app's
    /// default), so iOS has to call it on the main queue: with `using: nil` it runs on a background
    /// queue and Swift stops the app (the 0.4 TestFlight crash).
    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: id, using: .main) { task in
            guard let task = task as? BGAppRefreshTask else { return }
            schedule()
            let work = Task { @MainActor in
                // A short window: a couple of pages at most.
                let n = await CarrierWebChecker.shared.run(AppModel.shared, limit: 2)
                task.setTaskCompleted(success: n >= 0)
            }
            // iOS may call this from any queue; @Sendable keeps it off the main actor (cancel is thread-safe).
            task.expirationHandler = { @Sendable in work.cancel() }
        }
    }

    /// Asks iOS for a moment in the background, no sooner than an hour from now. iOS decides when.
    static func schedule() {
        let r = BGAppRefreshTaskRequest(identifier: id)
        r.earliestBeginDate = Date(timeIntervalSinceNow: 60 * 60)
        try? BGTaskScheduler.shared.submit(r)
    }
}
#endif

// MARK: Hidden reader

/// Loads one tracking page at a time in a browser nobody sees and collects its raw strings.
/// It identifies as Safari, which it is underneath, and keeps cookies like a browser would.
@MainActor
final class CarrierWebReader: NSObject, WKNavigationDelegate {
    let webView: WKWebView
    private var loaded: CheckedContinuation<Void, Error>?

    override init() {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .default()
        // WebKit leaves the Safari part off its user agent; add it so the visit looks like Safari's.
        #if os(iOS)
        c.applicationNameForUserAgent = "Version/\(CarrierWebReader.osVersion) Mobile/15E148 Safari/604.1"
        #else
        c.applicationNameForUserAgent = "Version/\(CarrierWebReader.osVersion) Safari/605.1.15"
        #endif
        webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 1024, height: 900), configuration: c)
        super.init()
        webView.navigationDelegate = self
    }

    private static var osVersion: String {
        let v = ProcessInfo.processInfo.operatingSystemVersion
        return "\(v.majorVersion).\(v.minorVersion)"
    }

    /// Loads `url` and returns what the page script found, as JSON for the server. These pages
    /// draw themselves with script (USPS also shows a short check page first), so it re-reads for
    /// up to about 16 seconds until the scan rows appear, or a robot check or "not found" page is
    /// clearly what's there.
    func read(_ url: URL) async throws -> Data {
        try await load(url)
        var last: String?
        for attempt in 0..<20 {
            try await Task.sleep(for: .milliseconds(attempt == 0 ? 1200 : 800))
            guard let json = try? await webView.evaluateJavaScript(Self.script) as? String else { continue }
            last = json
            if json.contains("\"ready\":true") { break }
        }
        guard let last, let data = last.data(using: .utf8) else { throw APIError(message: "The page didn't load") }
        return data
    }

    /// Loads `url` and waits for it to finish loading. The page reader (profiles) reads it after.
    @discardableResult
    func load(_ url: URL) async throws -> WKWebView {
        webView.stopLoading()
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
            loaded = c
            webView.load(URLRequest(url: url, timeoutInterval: 30))
        }
        return webView
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded?.resume()
        loaded = nil
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        loaded?.resume(throwing: error)
        loaded = nil
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        loaded?.resume(throwing: error)
        loaded = nil
    }

    /// Raw strings only, per carrier. `ready` means there's something worth sending: scan rows, or
    /// a page that clearly isn't going to have any. UPS and FedEx keep the history behind a
    /// "details" button, so the first pass presses it and reports not ready. The page's full text
    /// goes along only when no rows were found (to tell a robot check from "not found"), so a
    /// signed-in page's name and address never leave the device.
    static let script = #"""
    (() => {
      const t = (el) => (el && el.innerText ? el.innerText.replace(/\s+/g, ' ').trim() : '') || null;
      const host = location.hostname;
      const body = (document.body ? document.body.innerText : '');
      const done = /status not available|not yet in system|could not locate|unable to retrieve|not found|access denied|request unsuccessful|captcha/i.test(body);
      let steps = [], eta = null, headline = null, summary = null, pressed = false;
      if (/ups\.com$/.test(host)) {
        const more = document.getElementById('showDetailButton');
        if (more && !document.getElementById('shipProg_act_Date0')) { more.click(); pressed = true; }
        for (let i = 0; i < 200; i++) {
          const g = (k) => t(document.getElementById('shipProg_act_' + k + i));
          if (!document.getElementById('shipProg_act_Date' + i)) break;
          steps.push({ date: [g('Date'), g('Time')].filter(Boolean).join(' '), status: g('Milestone'), detail: g('ActivityScan'), location: g('Location') });
        }
        headline = t(document.getElementById('stApp_nameKey'));
        const est = document.getElementById('estimatedDeliverySection') || (document.getElementById('st_App_EstDelLabel') || {}).parentElement;
        eta = t(est);
      } else if (/fedex\.com$/.test(host)) {
        const rows = document.querySelectorAll('tr.travel-history-table__row');
        const more = [...document.querySelectorAll('button, a')].find((e) => /view more details/i.test(e.innerText || ''));
        if (!rows.length && more) { more.click(); pressed = true; }
        rows.forEach((tr) => {
          const day = t(tr.querySelector('.travel-history-table__scan-event-date')) || '';
          tr.querySelectorAll('.travel-history__scan-event').forEach((ev) => {
            const lines = (ev.innerText || '').split('\n').map((x) => x.trim()).filter(Boolean);
            steps.push({ date: day + ' ' + (lines[0] || ''), detail: lines[1] || null, location: lines[2] || null });
          });
        });
        const m = body.match(/Shipment overview[\s\S]{0,600}/);
        eta = m ? m[0].replace(/\s+/g, ' ') : null;
      } else {
        steps = [...document.querySelectorAll('.tb-step')]
          .filter((s) => !s.classList.contains('toggle-history-container'))
          .map((s) => ({ status: t(s.querySelector('.tb-status')), detail: t(s.querySelector('.tb-status-detail')), location: t(s.querySelector('.tb-location')), date: t(s.querySelector('.tb-date')) }));
        eta = t(document.querySelector('.eta_wrap')) || t(document.querySelector('.expected_delivery'));
        summary = t(document.querySelector('.statusSummaryText'));
      }
      const found = steps.some((s) => s.date);
      return JSON.stringify({
        url: location.origin + location.pathname, title: document.title, steps, eta, headline, summary,
        text: found ? null : body.slice(0, 3000),
        ready: !pressed && (found || done),
      });
    })()
    """#
}

/// Keeps the hidden reader inside the window on iPhone: iOS slows down web pages that aren't in
/// one. The Mac doesn't need it, which is what lets checks run with the window closed.
#if os(iOS)
struct CarrierWebReaderHost: UIViewRepresentable {
    let reader: CarrierWebReader
    func makeUIView(context: Context) -> UIView {
        let v = UIView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
        v.clipsToBounds = true
        v.alpha = 0.01
        v.isUserInteractionEnabled = false
        v.addSubview(reader.webView)
        return v
    }
    func updateUIView(_ uiView: UIView, context: Context) {}
}
#endif
