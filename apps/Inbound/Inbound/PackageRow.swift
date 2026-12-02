import SwiftUI

/// A list row in the web app's style: tinted by carrier, a day count, and a fill that sweeps
/// left to right as the package travels. Outgoing packages sit on the right.
struct PackageRow: View {
    let s: Shipment

    var body: some View {
        let tint = Tint.of(s)
        HStack(spacing: 12) {
            if !s.isOutbound { badge }
            VStack(alignment: s.isOutbound ? .trailing : .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(s.title).font(.headline).lineLimit(1)
                    if s.isOutbound { Tag(text: "outgoing") }
                    if (s.needsReview ?? 0) != 0 { Tag(text: "review") }
                }
                Text(Fmt.statusLine(s)).font(.subheadline)
                Text(Fmt.secondLine(s)).font(.subheadline).lineLimit(1).opacity(0.85)
            }
            .frame(maxWidth: .infinity, alignment: s.isOutbound ? .trailing : .leading)
            if s.isOutbound { badge }
        }
        .foregroundStyle(tint.fg)
        .padding(.vertical, 10)
        .padding(.horizontal, 14)
        .opacity(s.isDelivered && s.archivedAt == nil ? 0.6 : 1)
        .contentShape(Rectangle())
    }

    private var badge: some View {
        let d = Fmt.daysUntil(s.etaDate)
        return VStack(spacing: 0) {
            if s.isDelivered {
                Image(systemName: "checkmark").font(.system(size: 24, weight: .semibold))
            } else if let d {
                Text(d < 0 ? "!" : "\(d)").font(.system(size: 30, weight: .regular, design: .rounded))
                Text(d < 0 ? "LATE" : d == 0 ? "TODAY" : d == 1 ? "DAY" : "DAYS")
                    .font(.system(size: 10, weight: .bold)).tracking(1)
            } else {
                Text("–").font(.system(size: 30, weight: .regular, design: .rounded))
            }
        }
        .frame(width: 52)
        .accessibilityElement(children: .combine)
    }
}

struct RowBackground: View {
    let s: Shipment
    var selected = false

    var body: some View {
        let tint = Tint.of(s)
        let pct = s.isDelivered ? 0 : (Fmt.progress(s) ?? 0)
        ZStack(alignment: .leading) {
            tint.bg
            GeometryReader { g in
                tint.fg.opacity(0.16).frame(width: g.size.width * pct)
            }
            // The custom tint hides the list's own highlight, so mark the open package like the web does.
            if selected { Rectangle().strokeBorder(tint.fg, lineWidth: 2) }
        }
    }
}

struct Tag: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.caption.weight(.semibold))
            .padding(.horizontal, 7)
            .padding(.vertical, 1)
            .overlay(Capsule().stroke(lineWidth: 1))
    }
}
