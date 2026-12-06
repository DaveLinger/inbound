import SwiftUI
import WidgetKit

/// Small: how many packages arrive today, and the first two by name.
struct TodayView: View {
    let e: InboundEntry

    var body: some View {
        let d = e.days
        let today = d.today
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 5) {
                Image(systemName: "shippingbox.fill").foregroundStyle(Brand.kraftLight)
                Text("TODAY").font(.caption2.weight(.bold)).tracking(1).foregroundStyle(.secondary)
            }
            Text("\(today.count)")
                .font(.system(size: 48, weight: .semibold, design: .rounded))
                .padding(.top, -2)
            Text(today.isEmpty ? "nothing arriving" : "arriving")
                .font(.subheadline).foregroundStyle(.secondary)
                .padding(.top, -6)
            Spacer(minLength: 4)
            if today.isEmpty, let n = d.later.first, let k = d.offset(n) {
                // Day first: a long name gets cut off, never the day.
                Text("Next: \(k == 1 ? "Tomorrow" : d.shortDay(k)) · \(n.title)")
                    .font(.caption).foregroundStyle(.secondary).lineLimit(2)
            } else {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(today.prefix(2)) { s in
                        HStack(spacing: 6) {
                            Circle().fill(Tint.of(s).fg).frame(width: 7, height: 7)
                            Text(s.title).font(.caption.weight(.medium)).lineLimit(1)
                        }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// Small: one package on its carrier's color, the next to arrive or one picked in Edit Widget.
struct PackageView: View {
    let e: InboundEntry

    var body: some View {
        let tint = e.package.map { Tint.of($0) }
        content
            .padding(14)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .foregroundStyle(tint?.fg ?? Color.primary)
            .containerBackground(for: .widget) { tint?.bg ?? Color(light: 0xfaf8f4, dark: 0x1c1b19) }
            .widgetURL(e.package?.link)
    }

    @ViewBuilder
    private var content: some View {
        if !e.signedIn {
            SignedOut()
        } else if let s = e.package {
            card(s)
        } else {
            VStack(alignment: .leading, spacing: 6) {
                corner
                Spacer()
                BrandGlyph().frame(height: 28)
                Text(e.missing ? "This package is gone. Edit the widget to pick another."
                     : e.pinned ? "Couldn't load this package."
                     : "Nothing on the way")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    /// "NEXT", or a pin for a picked package.
    private var corner: some View {
        HStack {
            Spacer()
            if e.pinned {
                Image(systemName: "pin.fill").font(.caption2)
            } else {
                Text("NEXT").font(.caption2.weight(.bold)).tracking(1)
            }
        }
    }

    private func card(_ s: Shipment) -> some View {
        let d = e.days
        return VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text(s.isOutbound ? "OUTGOING" : (Carrier.label(s) ?? s.merchant ?? "PACKAGE").uppercased())
                    .font(.caption2.weight(.bold)).tracking(1).lineLimit(1)
                Spacer(minLength: 4)
                corner.fixedSize()
            }
            Text(s.title).font(.headline).lineLimit(2).padding(.top, 2)
            Text(Fmt.statusLine(s)).font(.caption).lineLimit(1).opacity(0.85)
            Spacer(minLength: 2)
            if s.isDelivered {
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Image(systemName: "checkmark.circle.fill").font(.title2)
                    if let at = Fmt.instant(s.deliveredAt) {
                        Text(at.formatted(.dateTime.month(.abbreviated).day())).font(.subheadline.weight(.semibold))
                    }
                }
            } else if s.isAtPickup {
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Image(systemName: "checkmark.circle.fill").font(.title2)
                    Text("Pick up").font(.subheadline.weight(.semibold))
                }
            } else {
                let n = d.offset(s)
                HStack(alignment: .lastTextBaseline, spacing: 4) {
                    Text(n.map { $0 < 0 ? "!" : "\($0)" } ?? "–")
                        .font(.system(size: 34, weight: .semibold, design: .rounded))
                    if let n {
                        Text(n < 0 ? "LATE" : n == 0 ? "TODAY" : n == 1 ? "DAY" : "DAYS")
                            .font(.caption2.weight(.bold)).tracking(1)
                    }
                }
                if let pct = Fmt.progress(s) { Bar(value: pct) }
            }
        }
    }
}

/// A thin progress bar in the text color.
struct Bar: View {
    let value: Double

    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(.foreground.opacity(0.2))
                Capsule().fill(.foreground).frame(width: max(5, g.size.width * value))
            }
        }
        .frame(height: 5)
    }
}

/// Medium: today and the next two days side by side, each package a chip in its carrier's color.
struct DaysView: View {
    let e: InboundEntry

    var body: some View {
        let d = e.days
        HStack(alignment: .top, spacing: 8) {
            ForEach(0..<3, id: \.self) { k in column(d, k) }
        }
    }

    private func column(_ d: Days, _ k: Int) -> some View {
        let list = d.on(k)
        // Four fit; past that, three and a chip for the rest.
        let shown = list.count > 4 ? Array(list.prefix(3)) : list
        return VStack(alignment: .leading, spacing: 5) {
            Text(k == 0 ? "TODAY" : d.shortDay(k).uppercased())
                .font(.caption2.weight(.bold)).tracking(1)
                .foregroundStyle(k == 0 ? AnyShapeStyle(.primary) : AnyShapeStyle(.secondary))
                .padding(.bottom, 1)
            if list.isEmpty {
                Text("Nothing").font(.caption).foregroundStyle(.tertiary)
            }
            ForEach(shown) { s in
                Link(destination: s.link) { Chip(s: s) }
            }
            if list.count > 4 { MoreChip(rest: Array(list.dropFirst(3))) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

struct Chip: View {
    let s: Shipment
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        let tint = Tint.of(s)
        let full = mode == .fullColor
        Text(s.title)
            .font(.system(size: 12, weight: .semibold))
            .lineLimit(1)
            .padding(.horizontal, 7)
            .padding(.vertical, 4)
            .frame(maxWidth: .infinity, alignment: .leading)
            .foregroundStyle(full ? tint.fg : Color.primary)
            .background(full ? tint.bg : Color.primary.opacity(0.15), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
    }
}

/// "+2 more", outlined, with a dot in each hidden package's color.
struct MoreChip: View {
    let rest: [Shipment]

    var body: some View {
        HStack(spacing: 5) {
            Text("+\(rest.count) more").font(.system(size: 12, weight: .semibold))
            HStack(spacing: 2) {
                ForEach(rest.prefix(4)) { s in Circle().fill(Tint.of(s).fg).frame(width: 5, height: 5) }
            }
        }
        .foregroundStyle(.secondary)
        .padding(.horizontal, 7)
        .padding(.vertical, 3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(.secondary.opacity(0.5), lineWidth: 1))
    }
}

/// Large: today's packages as full rows, then what's coming later with a day count.
struct UpcomingView: View {
    let e: InboundEntry

    var body: some View {
        let d = e.days
        let today = d.today
        let todayShown = today.count > 4 ? Array(today.prefix(3)) : today
        // Rows that fit under today's (each today row takes about two); the "+N more" line takes one.
        let later = d.later
        let room = [10, 8, 7, 5, 3][min(todayShown.count, 4)]
        let laterRoom = later.count > room ? room - 1 : room
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Wordmark(size: 17)
                Spacer()
                Text(e.date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day()))
                    .font(.caption).foregroundStyle(.secondary)
            }
            .padding(.bottom, 4)
            header("TODAY")
            if today.isEmpty {
                Text("Nothing arriving today").font(.subheadline).foregroundStyle(.secondary)
            }
            ForEach(todayShown) { s in Link(destination: s.link) { TodayRow(s: s) } }
            if today.count > todayShown.count {
                Text("+\(today.count - todayShown.count) more today").font(.caption).foregroundStyle(.secondary)
            }
            if !later.isEmpty {
                header("LATER").padding(.top, 6)
                ForEach(later.prefix(laterRoom)) { s in Link(destination: s.link) { LaterRow(s: s, days: d.offset(s) ?? 0) } }
                if later.count > laterRoom {
                    Text("+\(later.count - laterRoom) more").font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func header(_ t: String) -> some View {
        Text(t).font(.caption2.weight(.bold)).tracking(1).foregroundStyle(.secondary)
    }
}

struct TodayRow: View {
    let s: Shipment
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        let tint = Tint.of(s)
        let full = mode == .fullColor
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 1) {
                Text(s.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                Text(s.isAtPickup ? "Ready for pickup" : (s.status == "out_for_delivery" ? "Out for delivery" : "Arriving today") + (s.etaWindow.map { " · " + Fmt.window($0) } ?? ""))
                    .font(.caption).lineLimit(1).opacity(0.85)
            }
            Spacer(minLength: 4)
            if s.status == "out_for_delivery" { Image(systemName: "truck.box.fill") }
        }
        .foregroundStyle(full ? tint.fg : Color.primary)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(full ? tint.bg : Color.primary.opacity(0.15), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
    }
}

struct LaterRow: View {
    let s: Shipment
    let days: Int

    var body: some View {
        HStack(spacing: 8) {
            Circle().fill(Tint.of(s).fg).frame(width: 7, height: 7)
            Text(s.title).font(.subheadline).lineLimit(1)
            Spacer(minLength: 4)
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text("\(days)").font(.system(.subheadline, design: .rounded).weight(.semibold)).monospacedDigit()
                Text(days == 1 ? "DAY" : "DAYS").font(.system(size: 9, weight: .bold)).tracking(0.8)
            }
            .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 2)
    }
}

/// Small: the next three packages as colored rows, like the app's list. Late ones first.
struct NextThreeView: View {
    let e: InboundEntry

    var body: some View {
        let d = e.days
        let late = d.pending.filter { (d.offset($0) ?? 0) < 0 }.sorted { (d.offset($0) ?? 0) < (d.offset($1) ?? 0) }
        let next = Array((late + d.today + d.later).prefix(3))
        VStack(alignment: .leading, spacing: 4) {
            if next.isEmpty {
                Spacer()
                BrandGlyph().frame(height: 28)
                Text("Nothing on the way").font(.caption).foregroundStyle(.secondary)
                Spacer()
            } else {
                // Three rows share the height; fewer keep their own size at the top.
                ForEach(next) { s in
                    Link(destination: s.link) { SmallRow(s: s, when: when(s, d), fill: next.count == 3) }
                }
                if next.count < 3 { Spacer(minLength: 0) }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    /// "Out for delivery", "Today · 12–2pm", "Tomorrow", "Wed", "In 9 days", "Late".
    private func when(_ s: Shipment, _ d: Days) -> String {
        if s.isAtPickup { return "Ready for pickup" }
        if s.status == "out_for_delivery" { return "Out for delivery" + (s.etaWindow.map { " · " + Fmt.window($0) } ?? "") }
        guard let k = d.offset(s) else { return "No date yet" }
        if k < 0 { return "Late" }
        if k == 0 { return "Today" + (s.etaWindow.map { " · " + Fmt.window($0) } ?? "") }
        if k == 1 { return "Tomorrow" }
        return k < 7 ? d.longDay(k) : "In \(k) days"
    }
}

/// A compact colored row: name, then when.
struct SmallRow: View {
    let s: Shipment
    let when: String
    var fill = false
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        let tint = Tint.of(s)
        let full = mode == .fullColor
        VStack(alignment: .leading, spacing: 0) {
            Text(s.title).font(.system(size: 13, weight: .semibold)).lineLimit(1)
            Text(when).font(.system(size: 11)).lineLimit(1).opacity(0.85)
        }
        .frame(maxWidth: .infinity, maxHeight: fill ? .infinity : nil, alignment: .leading)
        .foregroundStyle(full ? tint.fg : Color.primary)
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
        .background(full ? tint.bg : Color.primary.opacity(0.15), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}
