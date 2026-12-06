import Foundation

/// What the page script pulls off an Amazon tracking or order page: raw strings only. The
/// parsing below turns them into the fields `/api/shipments/:id/client-update` accepts.
nonisolated struct AmazonPageRead: Codable, Sendable {
    struct RawEvent: Codable, Sendable {
        var day: String      // "Monday, December 1" (the date header above the row)
        var time: String     // "7:12 AM"
        var message: String
        var location: String?
    }
    struct RawItem: Codable, Sendable {
        var name: String
        var asin: String?
        var image: String?
    }
    var url: String
    var title: String
    var primary: String?     // "Arriving Thursday", "Delivered today", "Out for delivery"
    var secondary: String?   // "Between 11 AM and 3 PM", "Your package was left near the front door."
    var text: String         // the page's visible text, trimmed, for fallbacks
    var events: [RawEvent]
    var items: [RawItem]
    var trackLink: String?   // an order page's "Track package" link for this shipment
}

/// The body of `POST /api/shipments/:id/client-update`.
nonisolated struct AmazonUpdate: Encodable, Equatable, Sendable {
    struct Item: Encodable, Equatable, Sendable {
        var name: String
        var quantity: Int = 1
        var asin: String?
        var image_url: String?
    }
    struct Event: Encodable, Equatable, Sendable {
        var timestamp: String
        var status: String?
        var description: String
        var location: String?
    }
    var source = "amazon"
    var error: String?
    var status: String?
    var status_text: String?
    var eta_date: String?
    var eta_window: String?
    var delivered_at: String?
    var tracking_number: String?
    var carrier: String?
    var track_url: String?
    var items: [Item]?
    var events: [Event]?

    static func failure(_ reason: String) -> AmazonUpdate { AmazonUpdate(error: reason) }

    /// True when the read found nothing worth sending.
    var isEmpty: Bool { status == nil && eta_date == nil && (items ?? []).isEmpty && (events ?? []).isEmpty && tracking_number == nil }
}

nonisolated enum AmazonParse {
    /// Where a page load ended up, before reading it.
    enum Wall { case signedOut, challenge }

    static func wall(url: String, text: String) -> Wall? {
        let u = url.lowercased()
        if u.contains("/errors/validatecaptcha") || u.contains("/ap/cvf") || u.contains("/ap/challenge") { return .challenge }
        if u.contains("/ap/signin") || u.contains("/ap/mfa") { return .signedOut }
        let t = text.lowercased()
        if t.contains("enter the characters you see below") || t.contains("solve this puzzle") || (t.contains("verify it's you") && t.contains("puzzle")) { return .challenge }
        return nil
    }

    static func update(from r: AmazonPageRead, now: Date = .now, calendar: Calendar = .current) -> AmazonUpdate {
        var u = AmazonUpdate()
        let headline = [r.primary, r.secondary].compactMap { $0 }.joined(separator: " ")
        let statusSource = r.primary ?? firstStatusLine(in: r.text) ?? ""

        u.status = status(statusSource)
        u.status_text = r.primary.map(clean) ?? firstStatusLine(in: r.text)

        let events = r.events.compactMap { event($0, now: now, calendar: calendar) }
        if !events.isEmpty { u.events = events }

        if u.status == "delivered" {
            // The delivered event's own time beats the headline's day.
            if let ev = events.first(where: { $0.status == "delivered" }) {
                u.delivered_at = ev.timestamp
            } else if let day = dayIn(statusSource, now: now, calendar: calendar, preferPast: true) {
                u.delivered_at = iso(calendar.date(bySettingHour: 12, minute: 0, second: 0, of: day) ?? day)
            }
        } else if let day = dayIn(statusSource, now: now, calendar: calendar, preferPast: false) {
            u.eta_date = ymd(day, calendar: calendar)
            u.eta_window = window(in: headline)
        }

        if let (carrier, number) = handoff(in: r.text) {
            u.carrier = carrier
            u.tracking_number = number
        }

        let items = r.items.compactMap(item)
        if !items.isEmpty { u.items = Array(items.prefix(50)) }

        if r.url.contains("/progress-tracker/package"), let clean = trimTrackURL(r.url) { u.track_url = clean }
        return u
    }

    // MARK: Pieces

    static func clean(_ s: String) -> String {
        s.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static let statusLead = #"^(Arriving|Now arriving|Now expected|Expected|Delivered|Out for delivery|Shipped|Ordered|Not yet shipped|Preparing for shipment|Delayed|Running late|Delivery attempted|Undeliverable|Package was damaged|In transit)\b"#

    static func firstStatusLine(in text: String) -> String? {
        for line in text.split(separator: "\n") {
            let l = clean(String(line))
            if l.count < 80, l.range(of: statusLead, options: [.regularExpression, .caseInsensitive]) != nil { return l }
        }
        return nil
    }

    static func status(_ s: String) -> String? {
        let t = s.lowercased()
        if t.isEmpty { return nil }
        if t.hasPrefix("delivered") || t.contains("was delivered") { return "delivered" }
        if t.contains("out for delivery") { return "out_for_delivery" }
        if t.contains("attempted") || t.contains("undeliverable") || t.contains("damaged") || t.contains("returning to sender") { return "exception" }
        if t.hasPrefix("ordered") || t.contains("not yet shipped") || t.contains("preparing for shipment") { return "label_created" }
        if t.contains("arriving") || t.contains("expected") || t.contains("shipped") || t.contains("in transit") || t.contains("running late") || t.contains("delayed") { return "in_transit" }
        return nil
    }

    private static let months = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"]
    private static let weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]

    /// The day a headline names: today, tomorrow, yesterday, a weekday, or "December 3" / "Dec 3".
    /// Weekdays and month-days without a year go forward for ETAs and back for deliveries.
    static func dayIn(_ s: String, now: Date, calendar: Calendar, preferPast: Bool) -> Date? {
        let t = s.lowercased()
        let today = calendar.startOfDay(for: now)
        if t.range(of: #"\btoday\b"#, options: .regularExpression) != nil { return today }
        if t.range(of: #"\btomorrow\b"#, options: .regularExpression) != nil { return calendar.date(byAdding: .day, value: 1, to: today) }
        if t.range(of: #"\byesterday\b"#, options: .regularExpression) != nil { return calendar.date(byAdding: .day, value: -1, to: today) }

        // "December 3", "Dec 3", "Dec. 3, 2026"
        if let m = t.firstMatch(of: /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?\b/) {
            guard let mi = months.firstIndex(where: { $0.hasPrefix(String(m.1).prefix(3)) }), let d = Int(m.2) else { return nil }
            if let y = m.3.flatMap({ Int($0) }) { return calendar.date(from: DateComponents(year: y, month: mi + 1, day: d)) }
            let y = calendar.component(.year, from: today)
            guard let guess = calendar.date(from: DateComponents(year: y, month: mi + 1, day: d)) else { return nil }
            // Around New Year a date can belong to the next (or last) year.
            let days = calendar.dateComponents([.day], from: today, to: guess).day ?? 0
            if !preferPast, days < -60 { return calendar.date(byAdding: .year, value: 1, to: guess) }
            if preferPast, days > 60 { return calendar.date(byAdding: .year, value: -1, to: guess) }
            return guess
        }

        // "Thursday" (also "Thu"): the next one for ETAs, the last one for deliveries.
        for (i, name) in weekdays.enumerated() where t.range(of: "\\b\(name.prefix(3))[a-z]*\\b", options: .regularExpression) != nil {
            let todayIdx = calendar.component(.weekday, from: today) - 1
            var diff = (i - todayIdx + 7) % 7
            if preferPast { diff = diff == 0 ? 0 : diff - 7 }
            return calendar.date(byAdding: .day, value: diff, to: today)
        }
        return nil
    }

    /// "11:00–15:00" from "between 11 AM and 3 PM", "11am - 3pm" or "7:30 AM – 11 AM".
    static func window(in s: String) -> String? {
        let pattern = /(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?\s*(?:-|–|to|and)\s*(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?/
        guard let m = s.lowercased().firstMatch(of: pattern) else { return nil }
        func hm(_ h: Substring, _ mm: Substring?, _ ap: Substring) -> String? {
            guard var hour = Int(h), hour >= 1, hour <= 12 else { return nil }
            if ap == "p" && hour != 12 { hour += 12 }
            if ap == "a" && hour == 12 { hour = 0 }
            return String(format: "%02d:%02d", hour, Int(mm ?? "0") ?? 0)
        }
        guard let a = hm(m.1, m.2, m.3), let b = hm(m.4, m.5, m.6) else { return nil }
        return "\(a)–\(b)"
    }

    /// A box Amazon handed to UPS, FedEx or USPS: "Shipped with UPS … Tracking ID: 1Z…".
    /// Amazon's own TBA numbers aren't carrier numbers, so they're left alone.
    static func handoff(in text: String) -> (String, String)? {
        guard let m = text.firstMatch(of: /(?i)tracking (?:id|number)\s*:?\s*([A-Z0-9]{8,34})/) else { return nil }
        let number = String(m.1).uppercased()
        if number.hasPrefix("TBA") { return nil }
        // The carrier is named near the number ("Shipped with UPS", "Delivery by USPS").
        let start = text.index(m.range.lowerBound, offsetBy: -200, limitedBy: text.startIndex) ?? text.startIndex
        let near = String(text[start..<m.range.upperBound])
        func says(_ word: String) -> Bool { near.range(of: "\\b\(word)\\b", options: [.regularExpression, .caseInsensitive]) != nil }
        let carrier: String? =
            number.hasPrefix("1Z") ? "ups"
            : says("USPS") || says("Postal Service") ? "usps"
            : says("FedEx") ? "fedex"
            : says("UPS") ? "ups"
            : nil
        guard let carrier else { return nil }
        return (carrier, number)
    }

    /// One tracking row with an ISO timestamp, or nil when its date can't be read.
    static func event(_ e: AmazonPageRead.RawEvent, now: Date, calendar: Calendar) -> AmazonUpdate.Event? {
        let message = clean(e.message)
        guard !message.isEmpty, let day = dayIn(e.day, now: now, calendar: calendar, preferPast: true) else { return nil }
        var when = day
        if let m = e.time.lowercased().firstMatch(of: /(\d{1,2}):(\d{2})\s*([ap])\.?m/), var h = Int(m.1), let mm = Int(m.2) {
            if m.3 == "p" && h != 12 { h += 12 }
            if m.3 == "a" && h == 12 { h = 0 }
            when = calendar.date(bySettingHour: h, minute: mm, second: 0, of: day) ?? day
        }
        let loc = e.location.map(clean).flatMap { $0.isEmpty ? nil : $0 }
        return AmazonUpdate.Event(timestamp: iso(when, calendar: calendar), status: status(message), description: message, location: loc)
    }

    static func item(_ i: AmazonPageRead.RawItem) -> AmazonUpdate.Item? {
        let name = clean(i.name)
        guard name.count >= 3, !["buy it again", "view your item", "write a product review"].contains(name.lowercased()),
              name.range(of: #"^(sponsored|advertisement|ad\b)"#, options: [.regularExpression, .caseInsensitive]) == nil else { return nil }
        let asin = i.asin.flatMap { $0.count == 10 ? $0 : nil }
        let image = i.image.flatMap { src -> String? in
            guard let host = URL(string: src)?.host(), ["m.media-amazon.com", "images-na.ssl-images-amazon.com"].contains(host), src.hasPrefix("https://") else { return nil }
            return src
        }
        return AmazonUpdate.Item(name: String(name.prefix(300)), asin: asin, image_url: image)
    }

    static func trimTrackURL(_ url: String) -> String? {
        guard let c = URLComponents(string: url) else { return nil }
        let q = Dictionary((c.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { a, _ in a })
        guard let order = q["orderId"], let ship = q["shipmentId"] else { return nil }
        return "https://www.amazon.com/progress-tracker/package?orderId=\(order)&shipmentId=\(ship)&packageIndex=\(q["packageIndex"] ?? "0")"
    }

    static func ymd(_ d: Date, calendar: Calendar) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
    }

    /// UTC ("2026-12-01T12:12:00Z"), which the server's Date.parse reads without doubt.
    static func iso(_ d: Date, calendar: Calendar = .current) -> String {
        d.formatted(Date.ISO8601FormatStyle())
    }
}
