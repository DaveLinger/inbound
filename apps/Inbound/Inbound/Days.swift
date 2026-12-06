import Foundation

/// Packages sorted into days, counted from `now`.
nonisolated struct Days {
    let list: [Shipment]
    let now: Date

    /// Still on the way.
    var pending: [Shipment] { list.filter { !$0.isDelivered && $0.archivedAt == nil } }

    /// Days from today to the package's date; out for delivery and waiting at a pickup point count as today.
    func offset(_ s: Shipment) -> Int? {
        if s.status == "out_for_delivery" || s.isAtPickup { return 0 }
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
