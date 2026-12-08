import Foundation
import WebKit

/// Page profiles (docs/page-profiles.md): the server says what to pull off each kind of page, as
/// selectors and patterns, and reads the result itself. The reader here is fixed code that applies
/// a profile; nothing from the server ever runs as script. Servers from before profiles get the
/// old built-in readers (CarrierWebReader.script, AmazonReader.script) and the old routes.

// MARK: Profiles

/// The parts of a profile the app itself needs. The whole profile goes to the page script as is.
struct PageProfileInfo: Decodable {
    struct Match: Decodable { var host: String; var path: String? }
    var id: String
    var version: Int
    var parser: String
    var match: Match
    var follow: String?

    func matches(_ url: URL) -> Bool {
        guard let host = url.host()?.lowercased() else { return false }
        let h = match.host.lowercased()
        guard host == h || host.hasSuffix("." + h) else { return false }
        guard let path = match.path else { return true }
        let target = url.path() + (url.query().map { "?" + $0 } ?? "")
        return target.range(of: path, options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// Signed-in sites: the reader never presses anything there and never sends page text.
    var signedIn: Bool { PageProfiles.signedInHosts.contains { match.host.lowercased().hasSuffix($0) } }
}

/// The server's profiles, kept on the device and refreshed about daily (or sooner when a job names
/// one the device doesn't have). An ETag keeps the refresh to a "nothing changed" most days.
@MainActor
final class PageProfiles {
    static let shared = PageProfiles()
    static let signedInHosts = ["amazon.com"]
    private static let key = "pageProfiles"

    private struct Saved: Codable { var server: String; var etag: String?; var data: Data; var fetched: Date }
    private var saved: Saved?
    private(set) var infos: [PageProfileInfo] = []
    private var raw: [String: Any] = [:]

    init() {
        if let d = UserDefaults.standard.data(forKey: Self.key), let s = try? JSONDecoder().decode(Saved.self, from: d) { adopt(s) }
    }

    func info(_ id: String) -> PageProfileInfo? { infos.first { $0.id == id } }
    func profile(_ id: String) -> [String: Any]? { raw[id] as? [String: Any] }
    func forURL(_ url: URL) -> PageProfileInfo? { infos.first { $0.matches(url) } }

    /// Refreshes when the copy is a day old, from another server, or missing `need`.
    func refresh(_ model: AppModel, need: [String] = []) async {
        let fresh = saved.map { $0.server == model.serverURL && Date.now.timeIntervalSince($0.fetched) < 24 * 60 * 60 } ?? false
        if fresh && need.allSatisfy({ info($0) != nil }) { return }
        guard let api = try? model.serverAPI(), let url = URL(string: "/api/client/profiles", relativeTo: api.base) else { return }
        var req = URLRequest(url: url)
        req.timeoutInterval = 30
        api.authorize(&req)
        if let s = saved, s.server == model.serverURL, let tag = s.etag { req.setValue(tag, forHTTPHeaderField: "If-None-Match") }
        guard let (data, response) = try? await URLSession.shared.data(for: req), let http = response as? HTTPURLResponse else { return }
        if http.statusCode == 304, var s = saved {
            s.fetched = .now
            store(s)
        } else if http.statusCode == 200 {
            store(Saved(server: model.serverURL, etag: http.value(forHTTPHeaderField: "ETag"), data: data, fetched: .now))
        }
    }

    private func store(_ s: Saved) {
        adopt(s)
        if let d = try? JSONEncoder().encode(s) { UserDefaults.standard.set(d, forKey: Self.key) }
    }

    private func adopt(_ s: Saved) {
        struct List: Decodable { var profiles: [PageProfileInfo] }
        guard let list = try? JSONDecoder().decode(List.self, from: s.data),
              let obj = try? JSONSerialization.jsonObject(with: s.data) as? [String: Any],
              let all = obj["profiles"] as? [[String: Any]] else { return }
        saved = s
        infos = list.profiles
        raw = Dictionary(all.compactMap { p in (p["id"] as? String).map { ($0, p as Any) } }, uniquingKeysWith: { a, _ in a })
    }
}

// MARK: Server messages

struct PageQueue: Decodable {
    struct Job: Decodable, Identifiable {
        var id: String
        var title: String
        var kind: String
        var url: String
        var profile: String
    }
    var carriersPausedUntil: String?
    var jobs: [Job]
}

struct PageReadResult: Decodable {
    var ok: Bool?
    var error: String?
    var wall: String?
    var stop: Bool?
    var statusText: String?
    var etaDate: String?
    var items: Int?
}

// MARK: Reading a page

enum PageReader {
    struct Outcome {
        /// The read, as JSON for the server.
        var read: [String: Any]
        var wall: String?
        var finalURL: URL?
        var links: [String: String]
    }

    /// Reads the page `webView` has loaded with `profile`, re-reading while the page draws itself
    /// until the profile's "ready" test passes or a wall (sign-in, robot check) shows.
    @MainActor
    static func read(_ webView: WKWebView, profile: [String: Any], info: PageProfileInfo, attempts: Int, every: Duration) async throws -> Outcome {
        // Belt and braces: whatever the profile says, nothing is pressed on a signed-in site.
        let host = webView.url?.host()?.lowercased() ?? ""
        let signedIn = info.signedIn || PageProfiles.signedInHosts.contains { host == $0 || host.hasSuffix("." + $0) }
        var last: [String: Any]?
        for attempt in 0..<attempts {
            try await Task.sleep(for: attempt == 0 ? .milliseconds(1200) : every)
            guard let json = try? await webView.callAsyncJavaScript(script, arguments: ["profile": profile, "allowPress": !signedIn], contentWorld: .defaultClient) as? String,
                  let obj = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any] else { continue }
            last = obj
            if obj["wall"] is String { break }
            if obj["ready"] as? Bool == true && obj["pressed"] as? Bool != true { break }
        }
        guard let last, let read = last["read"] as? [String: Any] else { throw APIError(message: "The page didn't load") }
        return Outcome(read: read, wall: read["wall"] as? String, finalURL: webView.url, links: read["links"] as? [String: String] ?? [:])
    }

    /// Applies a profile. Runs in its own content world, so the page's scripts can't see or change
    /// it. Returns raw strings only; the server does all the reading.
    static let script = #"""
    const P = profile;
    const body = document.body ? (document.body.innerText || '') : '';
    const clean = (s) => (s == null ? null : (String(s).replace(/\s+/g, ' ').trim() || null));
    const rx = (src, flags) => { try { return new RegExp(src, flags || ''); } catch (e) { return null; } };
    const sub = (s, i) => (i == null ? s : s.split('{i}').join(String(i)));
    const q = (root, sel) => { try { return root.querySelector(sel); } catch (e) { return null; } };
    const qa = (root, sel) => { try { return [...root.querySelectorAll(sel)]; } catch (e) { return []; } };

    const one = (spec, root, i) => {
      if (typeof spec === 'string') { const el = q(root, sub(spec, i)); return el ? clean(el.innerText) : null; }
      if (!spec || typeof spec !== 'object') return null;
      if (spec.match) {
        const r = rx(spec.match, spec.flags); if (!r) return null;
        const m = r.exec(body); if (!m) return null;
        return clean(body.slice(Math.max(0, m.index - (spec.before || 0)), m.index + m[0].length));
      }
      if (spec.lineMatch) {
        const r = rx(spec.lineMatch, spec.flags); if (!r) return null;
        const max = spec.maxLen || 200;
        for (const line of body.split('\n')) { const t = line.trim(); if (t && t.length < max && r.test(t)) return t; }
        return null;
      }
      let el = spec.sel ? q(root, sub(spec.sel, i)) : root;
      if (el && spec.parent) el = el.parentElement;
      if (!el || el === document) return null;
      if (spec.attr) return clean(el.getAttribute(spec.attr));
      if (spec.line != null) {
        const lines = (el.innerText || '').split('\n').map((x) => x.trim()).filter(Boolean);
        return lines[spec.line] || null;
      }
      return clean(el.innerText);
    };
    const field = (f, root, i) => {
      for (const spec of (Array.isArray(f) ? f : [f])) { const v = one(spec, root, i); if (v) return v; }
      return null;
    };
    const fieldsOf = (fs, root, i) => { const o = {}; for (const k of Object.keys(fs || {})) o[k] = field(fs[k], root, i); return o; };

    const rowsOf = (spec, root, inherit) => {
      if (!spec) return [];
      const out = [];
      if (spec.indexed) {
        const x = spec.indexed;
        for (let i = x.from; i < x.from + x.max; i++) {
          if (!q(document, sub(x.exists, i))) break;
          out.push(Object.assign({}, inherit, fieldsOf(spec.fields, document, i)));
        }
        return out;
      }
      let header = {};
      for (const el of qa(root, spec.sel)) {
        if (spec.not && el.matches(spec.not)) continue;
        if (spec.header && el.matches(spec.header)) { header = { [spec.headerField || 'day']: clean(el.innerText) }; continue; }
        const row = Object.assign({}, inherit, header, fieldsOf(spec.fields, el));
        if (spec.rows) out.push(...rowsOf(spec.rows, el, row)); else out.push(row);
      }
      return out;
    };

    const itemsOf = (s) => {
      if (!s) return [];
      const skipA = s.skipAncestors ? rx(s.skipAncestors, 'i') : null;
      const skipH = s.skipHref ? rx(s.skipHref, 'i') : null;
      const skipN = s.skipName ? rx(s.skipName, 'i') : null;
      const asinRx = rx(s.asin);
      const own = s.within ? qa(document, s.within) : [];
      const skipped = (el) => {
        if (!skipA) return false;
        for (let n = el; n && n !== document.body; n = n.parentElement) {
          if (skipA.test((n.id || '') + ' ' + (typeof n.className === 'string' ? n.className : ''))) return true;
        }
        return false;
      };
      const byId = new Map();
      for (const a of qa(document, s.links)) {
        const m = asinRx ? (a.href || '').match(asinRx) : null;
        if (!m || skipped(a) || (skipH && skipH.test(a.href)) || (own.length && !own.some((b) => b.contains(a)))) continue;
        const img = a.querySelector('img');
        const name = (a.innerText || '').trim() || (img && img.alt ? img.alt.trim() : '') || (a.title || '').trim();
        if ((skipN && skipN.test(name)) || (s.skipClosest && (() => { try { return a.closest(s.skipClosest); } catch (e) { return null; } })())) continue;
        const it = byId.get(m[1]) || { name: '', asin: m[1], image: null };
        if (name.length > it.name.length) it.name = name.replace(/\s+/g, ' ');
        if (img && img.src && !it.image) it.image = img.src;
        byId.set(m[1], it);
      }
      return [...byId.values()].filter((i) => i.name);
    };

    let wall = null;
    for (const w of (P.walls || [])) {
      const byUrl = w.url ? rx(w.url, w.flags) : null, byText = w.text ? rx(w.text, w.flags) : null;
      if ((byUrl && byUrl.test(location.href)) || (byText && byText.test(body))) { wall = w.kind; break; }
    }

    let pressed = false;
    if (allowPress && !wall) {
      for (const p of (P.press || [])) {
        if (p.unless && q(document, p.unless)) continue;
        const r = p.text ? rx(p.text, 'i') : null;
        const el = p.sel ? q(document, p.sel) : (r ? qa(document, p.among || 'button, a').find((e) => r.test(e.innerText || '')) : null);
        if (el) { el.click(); pressed = true; }
      }
    }

    const fields = fieldsOf(P.fields, document);
    const rows = wall ? [] : rowsOf(P.rows, document, {});
    const items = wall ? [] : itemsOf(P.items);
    const links = {};
    for (const k of Object.keys(P.links || {})) { const a = q(document, P.links[k]); if (a && a.href) links[k] = a.href; }

    const rd = P.ready;
    let ready = !rd;
    if (rd) {
      if (rd.rows && rows.length) ready = true;
      if ((rd.fields || []).some((k) => fields[k])) ready = true;
      if (rd.text) { const r = rx(rd.text, 'i'); if (r && r.test(body)) ready = true; }
    }
    const text = allowPress && P.textWhenNoRows && !rows.length ? body.slice(0, P.textWhenNoRows) : null;
    return JSON.stringify({
      read: {
        profile: P.id, version: P.version,
        url: P.parser === 'amazon' ? location.href : location.origin + location.pathname,
        title: document.title, fields, rows, items, links, wall, text,
      },
      ready: ready || !!wall, pressed, wall,
    });
    """#
}

// MARK: Running the queue

/// One pass through the server's page queue for one kind of page, with the reader that kind
/// already uses (its web view stays in the window, so iOS doesn't slow it down).
@MainActor
enum PageRunner {
    struct Note { var title: String; var result: String; var ok: Bool; var url: String? }

    enum Kind { case carrier, amazon }

    /// Returns how many pages were read, or nil when the server doesn't have the page routes (an
    /// older server): the caller then falls back to its old route.
    static func run(_ model: AppModel, kind: Kind, limit: Int, deadline: TimeInterval?, load: (URL) async throws -> WKWebView,
                    pause: () -> Duration, note: (Note) -> Void, signedOut: () -> Void = {}) async -> Int? {
        let started = Date.now
        func timeLeft() -> Bool { deadline.map { Date.now.timeIntervalSince(started) < $0 / 2 } ?? true }
        let queue: PageQueue
        do {
            queue = try await model.pageQueue(amazon: kind == .amazon, carriers: kind == .carrier, limit: limit)
        } catch let e as APIError where e.status == 404 {
            model.pagesMissing = true
            return nil
        } catch {
            note(Note(title: "Queue", result: error.localizedDescription, ok: false))
            return 0
        }
        if kind == .carrier, queue.carriersPausedUntil != nil { note(Note(title: "Carrier sites", result: "Paused after a robot check", ok: false)); return 0 }
        let jobs = queue.jobs.filter { $0.kind == (kind == .amazon ? "amazon" : "carrier") }.prefix(limit)
        if jobs.isEmpty {
            if kind == .amazon { note(Note(title: "Amazon", result: "Nothing to check", ok: true)) }
            return 0
        }
        await PageProfiles.shared.refresh(model, need: jobs.map(\.profile))
        let profiles = PageProfiles.shared
        let attempts = kind == .amazon ? 8 : 20
        let every: Duration = kind == .amazon ? .milliseconds(750) : .milliseconds(800)

        var done = 0
        for (i, job) in jobs.enumerated() {
            if Task.isCancelled || (i > 0 && !timeLeft()) { break }
            if i > 0 { try? await Task.sleep(for: pause()) }
            // Only pages a profile is for: the queue can't send the reader anywhere else.
            guard let url = URL(string: job.url), let info = profiles.forURL(url), info.id == job.profile || info.parser == profiles.info(job.profile)?.parser,
                  let profile = profiles.profile(info.id) else {
                note(Note(title: job.title, result: "No page profile for this page", ok: false, url: job.url))
                continue
            }
            do {
                var web = try await load(url)
                // A redirect (an order page to its box's page, or to sign-in) reads with the page's own profile.
                var cur = web.url.flatMap { profiles.forURL($0) }.flatMap { i in profiles.profile(i.id).map { (i, $0) } } ?? (info, profile)
                var out = try await PageReader.read(web, profile: cur.1, info: cur.0, attempts: attempts, every: every)
                var reads = [out.read]
                if out.wall == nil, let follow = cur.0.follow, let link = out.links[follow], let next = URL(string: link),
                   let nextInfo = profiles.forURL(next), let nextProfile = profiles.profile(nextInfo.id), timeLeft() {
                    try? await Task.sleep(for: deadline == nil ? pause() : .seconds(1))
                    web = try await load(next)
                    cur = (nextInfo, nextProfile)
                    out = try await PageReader.read(web, profile: nextProfile, info: nextInfo, attempts: attempts, every: every)
                    reads.append(out.read)
                }
                let r = try await model.pageRead(job.id, reads: reads)
                done += 1
                let page = out.finalURL?.absoluteString ?? job.url
                if r.ok == true {
                    note(Note(title: job.title, result: [r.statusText, r.etaDate.map { "ETA \($0)" }, (r.items ?? 0) > 0 ? "\(r.items!) item(s)" : nil]
                        .compactMap { $0 }.joined(separator: " · "), ok: true, url: page))
                } else {
                    let why = switch r.wall ?? r.error {
                    case "signed_out": "Signed out: stopped"
                    case "challenge": "Robot check: stopped"
                    case "unreadable": "Page loaded, nothing recognizable"
                    case let e?: e.replacingOccurrences(of: "_", with: " ")
                    case nil: "Couldn't read the page"
                    }
                    note(Note(title: job.title, result: why, ok: false, url: page))
                }
                if r.wall == "signed_out" { signedOut() }
                if r.stop == true { break }
            } catch {
                note(Note(title: job.title, result: error.localizedDescription, ok: false, url: job.url))
            }
        }
        return done
    }
}
