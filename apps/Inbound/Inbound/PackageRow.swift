import SwiftUI

/// A list row in the web app's style: tinted by carrier, a day count, and a fill that sweeps
/// left to right as the package travels. Outgoing packages sit on the right.
struct PackageRow: View {
    let s: Shipment
    /// Off in a list that holds only outgoing packages, where the tag says nothing new.
    var tagsOutgoing = true
    @AppStorage(Tint.carrierColorsKey) private var carrierColors = true

    var body: some View {
        let tint = Tint.of(s, carrierColors: carrierColors)
        HStack(spacing: 12) {
            if !s.isOutbound { badge }
            VStack(alignment: s.isOutbound ? .trailing : .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(s.title).font(.headline).lineLimit(1)
                    if s.isOutbound && tagsOutgoing { Tag(text: "outgoing") }
                    if (s.needsReview ?? 0) != 0 { Tag(text: "review") }
                }
                if carrierColors {
                    Text(Fmt.statusLine(s)).font(.subheadline)
                } else {
                    HStack(spacing: 6) {
                        StatusTag(s: s)
                        let line = Fmt.statusLine(s)
                        if line != StatusKind.of(s).label(s) { Text(line).font(.subheadline).foregroundStyle(.secondary).lineLimit(1) }
                    }
                }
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
            } else if s.isAtPickup {
                Image(systemName: "checkmark").font(.system(size: 24, weight: .semibold))
                Text("PICKUP").font(.system(size: 10, weight: .bold)).tracking(1)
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
    @AppStorage(Tint.carrierColorsKey) private var carrierColors = true
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let tint = Tint.of(s, carrierColors: carrierColors)
        let pct = s.isDelivered ? 0 : (Fmt.progress(s) ?? 0)
        let fill = tint.fg.opacity(carrierColors ? 0.16 : 0.2)
        let dark = scheme == .dark
        // The single-color rows want only a hint of it.
        let k = carrierColors ? 1.0 : 0.5
        ZStack(alignment: .leading) {
            tint.bg
            GeometryReader { g in
                fill.frame(width: g.size.width * pct)
            }
            // A little light from above and shadow below, so each row reads as its own slip.
            LinearGradient(stops: [
                .init(color: .white.opacity(k * (dark ? 0.03 : 0.25)), location: 0),
                .init(color: .clear, location: 0.25),
                .init(color: .clear, location: 0.8),
                .init(color: .black.opacity(k * (dark ? 0.1 : 0.03)), location: 1),
            ], startPoint: .top, endPoint: .bottom)
            VStack(spacing: 0) {
                Color.white.opacity(k * (dark ? 0.05 : 0.5)).frame(height: 1)
                Spacer(minLength: 0)
                Color.black.opacity(k * (dark ? 0.3 : 0.07)).frame(height: 1)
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
