import SwiftUI
import WebKit

/// Amazon's cookies live in this app's own web storage on the device. They're never read by the
/// app, never sent to the Inbound server, and never synced anywhere.
enum AmazonWeb {
    static var store: WKWebsiteDataStore { .default() }
    static let start = URL(string: "https://www.amazon.com/gp/css/order-history")!

    /// Amazon sets these once you've signed in (and keeps them with "Keep me signed in").
    static func hasSession() async -> Bool {
        let cookies = await store.httpCookieStore.allCookies()
        return cookies.contains { $0.domain.hasSuffix("amazon.com") && ["at-main", "sess-at-main", "x-main"].contains($0.name) }
    }

    /// Forgets the Amazon session on this device.
    static func signOut() async {
        let types = WKWebsiteDataStore.allWebsiteDataTypes()
        let records = await store.dataRecords(ofTypes: types)
        await store.removeData(ofTypes: types, for: records.filter { $0.displayName.contains("amazon") })
    }

    static func configuration() -> WKWebViewConfiguration {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = store
        return c
    }
}

// MARK: Sign-in sheet

/// A visible browser on amazon.com. You type your password and any code yourself; the app only
/// watches which page you're on, to know when you've finished.
struct AmazonSignInView: View {
    var onDone: (Bool) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var signedIn = false
    @State private var url: URL?

    var body: some View {
        NavigationStack {
            AmazonBrowser(url: AmazonWeb.start) { now in
                url = now
                Task { signedIn = await AmazonWeb.hasSession() && !(now?.path().hasPrefix("/ap/") ?? true) }
            }
            .ignoresSafeArea(edges: .bottom)
            .overlay { if url == nil { ProgressView() } }
            .navigationTitle("Sign in to Amazon")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .safeAreaInset(edge: .top) {
                if signedIn {
                    Label("You're signed in. Tap Done.", systemImage: "checkmark.circle.fill")
                        .font(.callout.weight(.semibold))
                        .foregroundStyle(.green)
                        .padding(8)
                        .frame(maxWidth: .infinity)
                        .background(.green.opacity(0.12))
                }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { finish() } }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { finish() }.fontWeight(signedIn ? .semibold : .regular) }
            }
        }
        #if os(macOS)
        .frame(minWidth: 520, minHeight: 680)
        #endif
    }

    private func finish() {
        Task {
            let ok = await AmazonWeb.hasSession()
            onDone(ok)
            dismiss()
        }
    }
}

#if os(macOS)
struct AmazonBrowser: NSViewRepresentable {
    let url: URL
    var onNavigate: (URL?) -> Void
    func makeCoordinator() -> BrowserCoordinator { BrowserCoordinator(onNavigate) }
    func makeNSView(context: Context) -> WKWebView {
        let w = WKWebView(frame: .zero, configuration: AmazonWeb.configuration())
        w.navigationDelegate = context.coordinator
        w.load(URLRequest(url: url))
        return w
    }
    func updateNSView(_ nsView: WKWebView, context: Context) {}
}
#else
struct AmazonBrowser: UIViewRepresentable {
    let url: URL
    var onNavigate: (URL?) -> Void
    func makeCoordinator() -> BrowserCoordinator { BrowserCoordinator(onNavigate) }
    func makeUIView(context: Context) -> WKWebView {
        let w = WKWebView(frame: .zero, configuration: AmazonWeb.configuration())
        w.navigationDelegate = context.coordinator
        w.load(URLRequest(url: url))
        return w
    }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
#endif

final class BrowserCoordinator: NSObject, WKNavigationDelegate {
    let onNavigate: (URL?) -> Void
    init(_ f: @escaping (URL?) -> Void) { onNavigate = f }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { onNavigate(webView.url) }
}

// MARK: Hidden reader

/// Loads one Amazon page at a time in a browser nobody sees, then runs the page script.
@MainActor
final class AmazonReader: NSObject, WKNavigationDelegate {
    let webView: WKWebView
    private var loaded: CheckedContinuation<Void, Error>?

    override init() {
        webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 1024, height: 900), configuration: AmazonWeb.configuration())
        super.init()
        webView.navigationDelegate = self
    }

    struct Page {
        var finalURL: String
        var read: AmazonPageRead?
    }

    /// Loads `url`, waits for the page to settle, and reads it. Amazon draws parts of these pages
    /// with script after load, so it re-reads for a few seconds until a status shows up.
    func read(_ url: URL) async throws -> Page {
        try await load(url)
        var read: AmazonPageRead?
        for attempt in 0..<8 {
            if attempt > 0 { try await Task.sleep(for: .milliseconds(750)) }
            read = try? await extract()
            if let r = read, r.primary != nil || !r.events.isEmpty { break }
            if let r = read, AmazonParse.wall(url: r.url, text: r.text) != nil { break }
        }
        return Page(finalURL: webView.url?.absoluteString ?? url.absoluteString, read: read)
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

    private func extract() async throws -> AmazonPageRead? {
        guard let json = try await webView.evaluateJavaScript(AmazonReader.script) as? String, let data = json.data(using: .utf8) else { return nil }
        return try JSONDecoder().decode(AmazonPageRead.self, from: data)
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

    /// Every Amazon selector lives here. It returns raw strings; AmazonParse does the reading.
    /// Recommendation carousels are skipped so "Customers also bought" items don't count.
    static let script = #"""
    (() => {
      const txt = (el) => (el && el.innerText ? el.innerText.trim() : null) || null;
      const pick = (sels) => { for (const s of sels) { const t = txt(document.querySelector(s)); if (t) return t; } return null; };
      const primary = pick(['#primaryStatus', '[data-testid="primary-status"]', '.pt-promise-main-slot', '.milestone-primaryMessage', '.pt-status-main', '#shipment-top-row h1']);
      const secondary = pick(['#secondaryStatus', '[data-testid="secondary-status"]', '.pt-promise-details-slot', '.milestone-secondaryMessage']);
      const events = [];
      let day = '';
      const H = '.tracking-event-date-header, [data-testid="tracking-event-date-header"]';
      const R = '.tracking-event-row, [data-testid="tracking-event-row"]';
      document.querySelectorAll(H + ', ' + R).forEach((el) => {
        if (el.matches(H)) { day = el.innerText.trim(); return; }
        const f = (s) => txt(el.querySelector(s)) || '';
        events.push({
          day,
          time: f('.tracking-event-time, [data-testid="tracking-event-time"]'),
          message: f('.tracking-event-message, [data-testid="tracking-event-message"]'),
          location: f('.tracking-event-location, [data-testid="tracking-event-location"]') || null,
        });
      });
      const skip = /rhf|recommend|carousel|similar|sims|p13n|buy-?again|sponsored|ad-feedback|ad-placement|\bape[-_]|safeframe/i;
      const inSkipped = (el) => { for (let n = el; n && n !== document.body; n = n.parentElement) { if (skip.test((n.id || '') + ' ' + (typeof n.className === 'string' ? n.className : ''))) return true; } return false; };
      // Sponsored and "you might like" links carry these in their ref, wherever they sit.
      const adRef = /sspa|pd_rd|pf_rd|ref_?=(?:pd_|sims|rhf|psdc)/i;
      // The order page marks its own items; when it does, read only those.
      const own = [...document.querySelectorAll('[data-component="purchasedItems"]')];
      const ofOrder = (a) => !own.length || own.some((box) => box.contains(a));
      const byAsin = new Map();
      document.querySelectorAll('a[href*="/dp/"], a[href*="/gp/product/"]').forEach((a) => {
        const m = a.href.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/);
        if (!m || inSkipped(a) || adRef.test(a.href) || !ofOrder(a)) return;
        const img = a.querySelector('img');
        const it = byAsin.get(m[1]) || { name: '', asin: m[1], image: null };
        const name = (a.innerText || '').trim() || (img && img.alt ? img.alt.trim() : '') || (a.title || '').trim();
        // An ad can sit inside the order's own items, labeled rather than linked as one.
        if (/^(sponsored|advertisement|ad\b)/i.test(name) || a.closest('[aria-label^="Sponsored" i], [data-ad-placement], [class*="ad-feedback"]')) return;
        if (name.length > it.name.length) it.name = name;
        if (img && img.src && !it.image) it.image = img.src;
        byAsin.set(m[1], it);
      });
      const items = [...byAsin.values()].filter((i) => i.name);
      const track = [...document.querySelectorAll('a[href*="progress-tracker/package"]')].map((a) => a.href)[0] || null;
      return JSON.stringify({
        url: location.href, title: document.title, primary, secondary,
        text: (document.body ? document.body.innerText : '').slice(0, 20000),
        events, items, trackLink: track,
      });
    })()
    """#
}

/// Keeps the hidden reader inside the window, tiny and transparent: iOS slows down web pages
/// that aren't in a window at all.
#if os(macOS)
struct AmazonReaderHost: NSViewRepresentable {
    let reader: AmazonReader
    func makeNSView(context: Context) -> NSView {
        let v = NSView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
        v.wantsLayer = true
        v.layer?.masksToBounds = true
        v.alphaValue = 0.01
        v.addSubview(reader.webView)
        return v
    }
    func updateNSView(_ nsView: NSView, context: Context) {}
}
#else
struct AmazonReaderHost: UIViewRepresentable {
    let reader: AmazonReader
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
