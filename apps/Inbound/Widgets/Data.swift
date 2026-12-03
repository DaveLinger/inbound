import Foundation
import WidgetKit

/// What every widget draws from: the package list at one moment.
struct InboundEntry: TimelineEntry {
    var date: Date
    var list: [Shipment]
    /// False when the app has no server or password saved.
    var signedIn = true
    /// For the one-package widget: the package and whether it was picked or is just the next one.
    var package: Shipment?
    var pinned = false
    /// A picked package the server no longer has.
    var missing = false

    var days: Days { Days(list: list, now: date) }
}

/// Packages sorted into days, counted from `now`.
struct Days {
    let list: [Shipment]
    let now: Date

    /// Still on the way.
    var pending: [Shipment] { list.filter { !$0.isDelivered && $0.archivedAt == nil } }

    /// Days from today to the package's date; out for delivery always counts as today.
    func offset(_ s: Shipment) -> Int? {
        if s.status == "out_for_delivery" { return 0 }
        return Fmt.daysUntil(s.etaDate, from: now)
    }

    /// Out for delivery first, then by delivery window, then by name.
    private func ordered(_ a: [Shipment]) -> [Shipment] {
        a.sorted {
            let ao = $0.status == "out_for_delivery", bo = $1.status == "out_for_delivery"
            if ao != bo { return ao }
            let aw = $0.etaWindow ?? "~", bw = $1.etaWindow ?? "~"
            if aw != bw { return aw < bw }
            return $0.title.localizedCompare($1.title) == .orderedAscending
        }
    }

    func on(_ day: Int) -> [Shipment] { ordered(pending.filter { offset($0) == day }) }

    var today: [Shipment] { on(0) }

    /// Everything after today with a date, soonest first.
    var later: [Shipment] {
        pending.filter { (offset($0) ?? -1) > 0 }
            .sorted { (offset($0) ?? 0, $0.title) < (offset($1) ?? 0, $1.title) }
    }

    /// The package the "Next arriving" widget shows.
    var next: Shipment? { today.first ?? later.first }

    /// The next days after today that have packages, as (days from today, packages).
    func upcoming(_ n: Int) -> [(Int, [Shipment])] {
        let groups = Dictionary(grouping: later) { offset($0) ?? 0 }
        return groups.keys.sorted().prefix(n).map { ($0, ordered(groups[$0]!)) }
    }

    func date(_ offset: Int) -> Date {
        Calendar.current.date(byAdding: .day, value: offset, to: Calendar.current.startOfDay(for: now)) ?? now
    }

    /// "Fri", or "Tomorrow" when `tomorrow` is allowed.
    func shortDay(_ offset: Int) -> String {
        date(offset).formatted(.dateTime.weekday(.abbreviated))
    }

    func longDay(_ offset: Int) -> String {
        offset == 1 ? "Tomorrow" : date(offset).formatted(.dateTime.weekday(.wide))
    }
}

/// Fetching for the widgets: the server first, the app's last saved list when it can't be reached.
enum WidgetData {
    static func list() async -> (list: [Shipment], signedIn: Bool) {
        guard let c = Shared.client() else { return ([], false) }
        if let fresh: [Shipment] = try? await c.get("/api/shipments") {
            Shared.saveSnapshot(fresh)
            return (fresh, true)
        }
        return (Shared.loadSnapshot() ?? [], true)
    }

    /// A picked package, fetched on its own so it still shows once delivered and archived. The last
    /// copy is kept for when the server can't be reached. Nil only when the server says it's gone.
    static func package(_ id: String, list: [Shipment]) async -> Shipment?? {
        let key = "pinned.\(id)"
        if let c = Shared.client() {
            do {
                let s: Shipment = try await c.get("/api/shipments/\(id)")
                if let data = try? JSONEncoder().encode(s) { Shared.defaults.set(data, forKey: key) }
                return .some(s)
            } catch let e as APIError where e.status == 404 {
                return .some(nil)
            } catch {}
        }
        if let s = list.first(where: { $0.id == id }) { return .some(s) }
        if let data = Shared.defaults.data(forKey: key), let s = try? JSONDecoder().decode(Shipment.self, from: data) { return .some(s) }
        return nil
    }

    /// Now, and again at midnight when "today" moves; the list itself is refetched every 30 minutes
    /// (WidgetKit may stretch that), and straight away when the app sees a change.
    static func timeline(_ entry: InboundEntry) -> Timeline<InboundEntry> {
        let cal = Calendar.current
        let midnight = cal.startOfDay(for: cal.date(byAdding: .day, value: 1, to: entry.date) ?? entry.date)
        var later = entry
        later.date = midnight
        return Timeline(entries: [entry, later], policy: .after(min(midnight, entry.date.addingTimeInterval(30 * 60))))
    }

    /// Made-up packages for the widget gallery. Never real data.
    static var sample: [Shipment] {
        func s(_ id: String, _ title: String, _ carrier: String?, _ status: String, day: Int, out: Bool = false) -> Shipment {
            let eta = Fmt.ymd(Calendar.current.date(byAdding: .day, value: day, to: .now)!)
            return Shipment(id: id, title: title, carrier: carrier, direction: out ? "outbound" : "inbound", status: status,
                            etaDate: eta, createdAt: ISO8601DateFormatter().string(from: .now.addingTimeInterval(-3 * 86400)))
        }
        return [
            s("1", "Skillet", "fedex", "out_for_delivery", day: 0),
            s("2", "Running shoes", "ups", "in_transit", day: 0),
            s("3", "Phone case", "usps", "in_transit", day: 1),
            s("4", "Return to Target", "ups", "in_transit", day: 2, out: true),
            s("5", "Desk lamp", nil, "in_transit", day: 2),
            s("6", "Garden hose", "fedex", "in_transit", day: 5),
        ]
    }
}
