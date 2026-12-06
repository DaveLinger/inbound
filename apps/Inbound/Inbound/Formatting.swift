import Foundation

/// Date and wording rules, ported from the web UI so both read the same.
nonisolated enum Fmt {
    private static let isoFrac = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let iso = Date.ISO8601FormatStyle()

    /// USPS scan times have no zone ("2026-12-03T07:45:00"): read as this device's local time.
    private static let localTime: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
        return f
    }()

    /// Server timestamps come as "…Z", "….000Z", "…-05:00", or a carrier's zoneless local time.
    static func instant(_ s: String?) -> Date? {
        guard let s, !s.isEmpty else { return nil }
        return (try? isoFrac.parse(s)) ?? (try? iso.parse(s)) ?? localTime.date(from: s.count == 16 ? s + ":00" : String(s.prefix(19)))
    }

    /// A "YYYY-MM-DD" date at local midnight.
    static func day(_ ymd: String?) -> Date? {
        guard let ymd else { return nil }
        let p = ymd.split(separator: "-").compactMap { Int($0) }
        guard p.count == 3 else { return nil }
        return Calendar.current.date(from: DateComponents(year: p[0], month: p[1], day: p[2]))
    }

    static func ymd(_ d: Date) -> String {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
    }

    /// Whole days from `now` (today unless a widget is drawing a later moment) to the date.
    static func daysUntil(_ ymd: String?, from now: Date = .now) -> Int? {
        guard let d = day(ymd) else { return nil }
        let today = Calendar.current.startOfDay(for: now)
        return Calendar.current.dateComponents([.day], from: today, to: d).day
    }

    static func weekday(_ ymd: String) -> String {
        day(ymd)?.formatted(.dateTime.weekday(.wide)) ?? ymd
    }

    /// "Today", "Yesterday", "Tomorrow", else "Sat, Nov 28" (with the year when it isn't this one).
    static func friendlyDay(_ d: Date) -> String {
        let cal = Calendar.current
        if cal.isDateInToday(d) { return "Today" }
        if cal.isDateInYesterday(d) { return "Yesterday" }
        if cal.isDateInTomorrow(d) { return "Tomorrow" }
        let sameYear = cal.component(.year, from: d) == cal.component(.year, from: .now)
        return sameYear
            ? d.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
            : d.formatted(.dateTime.month(.abbreviated).day().year())
    }

    static func statusLine(_ s: Shipment) -> String {
        let rel = { (d: Date) -> String in
            let f = friendlyDay(d)
            return ["Today", "Yesterday", "Tomorrow"].contains(f) ? f.lowercased() : f
        }
        if s.archivedAt != nil {
            if let d = instant(s.deliveredAt) { return "Delivered " + rel(d) }
            if let d = instant(s.archivedAt) { return "Archived " + rel(d) }
        }
        if s.isDelivered { return "Delivered" }
        if s.status == "out_for_delivery" { return "Out for delivery" }
        if s.isAtPickup { return "Ready for pickup" }
        if let eta = s.etaDate { return (s.isOutbound ? "Arrives " : "Delivered by ") + weekday(eta) }
        return "Delivery date unknown"
    }

    /// "Fairmont, WV" from "FAIRMONT, WV, US" and the like.
    static func place(_ loc: String?) -> String? {
        guard let loc, !loc.isEmpty else { return nil }
        // "WV US" → "WV", and a trailing ", US" goes, like the web.
        var parts = loc.split(separator: ",").map {
            $0.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: #" (US|USA)$"#, with: "", options: .regularExpression)
        }.filter { !$0.isEmpty }
        if parts.count > 1, let last = parts.last, ["US", "USA", "United States"].contains(last) { parts.removeLast() }
        // City names come in capitals from some carriers ("FAIRMONT, WV"); state codes stay as they are.
        if parts.count > 1, parts[0] == parts[0].uppercased(), parts[0].count > 3 { parts[0] = parts[0].capitalized }
        return parts.joined(separator: ", ")
    }

    static func secondLine(_ s: Shipment) -> String {
        place(s.lastLocation) ?? s.statusText ?? untracked(s) ?? "No additional information"
    }

    /// A number with a carrier Inbound can't follow: say so, rather than "no information".
    private static func untracked(_ s: Shipment) -> String? {
        guard s.carrier == nil, s.trackingNumber != nil else { return nil }
        return "\(s.carrierName ?? "Other carrier") · not tracked"
    }

    /// A delivery window, short: "12:00–16:00" or "12:00 PM – 4:00 PM" → "12–4pm". Anything it
    /// can't read comes back as it was. Same rule as windowText on the server.
    static func window(_ w: String) -> String {
        let raw = w.trimmingCharacters(in: .whitespaces)
        let parts = raw.split(whereSeparator: { "–—-".contains($0) }).map { $0.trimmingCharacters(in: .whitespaces) }
        guard parts.count == 2 else { return raw }
        struct T { var h: Int; var m: Int; var colon: Bool; var ap: Character? }
        func parse(_ t: String) -> T? {
            guard let r = t.wholeMatch(of: #/(\d{1,2})(?::(\d{2}))?\s*(?:([apAP])\.?[mM]\.?)?/#),
                  let h = Int(r.1) else { return nil }
            let m = r.2.flatMap { Int($0) } ?? 0
            return T(h: h, m: m, colon: r.2 != nil, ap: r.3.map { Character($0.lowercased()) })
        }
        guard let a = parse(parts[0]), let b = parse(parts[1]), a.m < 60, b.m < 60 else { return raw }
        func mins(_ t: T, _ ap: Character?) -> Int { ((ap == nil ? t.h : t.h % 12 + (ap == "p" ? 12 : 0)) * 60) + t.m }
        var start: Int, end: Int
        if a.ap == nil && b.ap == nil {
            // 24-hour clock: only when written with minutes ("12:00–16:00").
            guard a.colon, b.colon, a.h < 24, b.h < 24 else { return raw }
            start = mins(a, nil); end = mins(b, nil)
        } else {
            guard (1...12).contains(a.h), (1...12).contains(b.h) else { return raw }
            end = mins(b, b.ap ?? a.ap)
            start = mins(a, a.ap ?? b.ap)
            // "11–2pm" means 11am.
            if a.ap == nil && start > end { start = mins(a, b.ap == "p" ? "a" : "p") }
        }
        func half(_ n: Int) -> String { n < 720 ? "am" : "pm" }
        func clock(_ n: Int) -> String {
            let h = (n / 60) % 12 == 0 ? 12 : (n / 60) % 12
            return n % 60 == 0 ? "\(h)" : String(format: "%d:%02d", h, n % 60)
        }
        return clock(start) + (half(start) == half(end) ? "" : half(start)) + "–" + clock(end) + half(end)
    }

    /// How far along a package is, 0–1, or nil with no ETA to measure against. Same rule as the
    /// web: starts at the first carrier scan (or when it reached Inbound); in transit fills to 85%,
    /// due today / out for delivery / late is 90%, delivered is 100%.
    static func progress(_ s: Shipment) -> Double? {
        if s.isDelivered { return 1 }
        if s.status == "out_for_delivery" { return 0.9 }
        if s.isAtPickup { return 0.95 }
        guard let eta = s.etaDate, s.status != "label_created", s.status != "exception" else { return nil }
        if let d = daysUntil(eta), d <= 0 { return 0.9 }
        guard var end = day(eta) else { return nil }
        let endClock = s.etaWindow?.split(whereSeparator: { $0 == "–" || $0 == "-" }).last.map { $0.trimmingCharacters(in: .whitespaces) }
        if let hm = endClock?.split(separator: ":").compactMap({ Int($0) }), hm.count == 2 {
            end = Calendar.current.date(bySettingHour: hm[0], minute: hm[1], second: 0, of: end) ?? end
        } else {
            end = Calendar.current.date(bySettingHour: 23, minute: 59, second: 0, of: end) ?? end
        }
        guard let start = instant(s.startedAt) ?? instant(s.createdAt), end > start else { return nil }
        let t = min(1, max(0, Date.now.timeIntervalSince(start) / end.timeIntervalSince(start)))
        return t * 0.85
    }

    /// Archive grouping: "December 2026".
    static func monthKey(_ s: Shipment) -> String {
        guard let d = instant(s.deliveredAt) ?? instant(s.archivedAt) else { return "Earlier" }
        return d.formatted(.dateTime.month(.wide).year())
    }
}
