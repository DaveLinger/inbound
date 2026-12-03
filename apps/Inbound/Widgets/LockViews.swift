import SwiftUI
import WidgetKit

/// Lock Screen, rectangular: today's packages, then the next day that has any.
struct LockTodayView: View {
    let e: InboundEntry

    var body: some View {
        let d = e.days
        VStack(alignment: .leading, spacing: 0) {
            if !e.signedIn {
                Text("Inbound").font(.headline)
                Text("Open the app to sign in").foregroundStyle(.secondary)
            } else if !d.today.isEmpty {
                Text("Arriving today").font(.headline).widgetAccentable()
                Names(list: d.today)
                if let (k, list) = d.upcoming(1).first {
                    Names(list: list, prefix: d.shortDay(k) + ": ").foregroundStyle(.secondary)
                }
            } else {
                Text("Nothing today").font(.headline).widgetAccentable()
                let next = d.upcoming(2)
                if next.isEmpty { Text("Nothing on the way").foregroundStyle(.secondary) }
                ForEach(next, id: \.0) { k, list in Names(list: list, prefix: d.shortDay(k) + ": ") }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Names joined with " · " on one line; when they don't fit, as many as do and "+N more".
struct Names: View {
    let list: [Shipment]
    var prefix = ""

    var body: some View {
        ViewThatFits(in: .horizontal) {
            ForEach(Array(stride(from: list.count, through: 1, by: -1)), id: \.self) { n in
                let names = list.prefix(n).map(\.title).joined(separator: " · ")
                Text(prefix + names + (n < list.count ? " +\(list.count - n) more" : "")).lineLimit(1)
            }
            // Not even one whole name fits: shorten it, and keep the count of the rest.
            HStack(spacing: 4) {
                Text(prefix + (list.first?.title ?? "")).lineLimit(1).truncationMode(.tail)
                if list.count > 1 { Text("+\(list.count - 1) more").lineLimit(1).fixedSize() }
            }
        }
    }
}

/// Lock Screen, the line above the clock: the next package's news.
struct LockNextView: View {
    let e: InboundEntry

    var body: some View {
        let d = e.days
        if !e.signedIn {
            Label("Open Inbound to sign in", systemImage: "shippingbox")
        } else if let s = d.today.first(where: { $0.status == "out_for_delivery" }) {
            Label("\(s.title) out for delivery", systemImage: "truck.box")
        } else if let s = d.today.first {
            Label("\(s.title) arriving today", systemImage: "shippingbox")
        } else if let s = d.later.first, let k = d.offset(s) {
            Label("\(s.title) \(k == 1 ? "tomorrow" : d.longDay(k))", systemImage: "shippingbox")
        } else {
            Label("Nothing on the way", systemImage: "shippingbox")
        }
    }
}
