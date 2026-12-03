import Foundation

/// Date and wording rules, ported from the web UI so both read the same.
enum Fmt {
    private static let isoFrac = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let iso = Date.ISO8601FormatStyle()

    /// Server timestamps come as "…Z", "….000Z" or "…-05:00".
    static func instant(_ s: String?) -> Date? {
        guard let s, !s.isEmpty else { return nil }
        return (try? isoFrac.parse(s)) ?? (try? iso.parse(s))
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

    /// "11 AM–3 PM" from "11:00–15:00".
    static func window(_ w: String) -> String {
        let parts = w.split(whereSeparator: { $0 == "–" || $0 == "-" }).map { $0.trimmingCharacters(in: .whitespaces) }
        func t(_ hm: String) -> String {
            let p = hm.split(separator: ":").compactMap { Int($0) }
            guard p.count == 2 else { return hm }
            let h = p[0] % 12 == 0 ? 12 : p[0] % 12
            return (p[1] == 0 ? "\(h)" : String(format: "%d:%02d", h, p[1])) + (p[0] < 12 ? " AM" : " PM")
        }
        return parts.map(t).joined(separator: "–")
    }

    /// How far along a package is, 0–1, or nil with no ETA to measure against. Same rule as the
    /// web: starts at the first carrier scan (or when it reached Inbound); in transit fills to 85%,
    /// due today / out for delivery / late is 90%, delivered is 100%.
    static func progress(_ s: Shipment) -> Double? {
        if s.isDelivered { return 1 }
        if s.status == "out_for_delivery" { return 0.9 }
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
