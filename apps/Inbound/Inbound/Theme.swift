import SwiftUI

/// Row colors match the web app: each carrier tints its rows, outgoing packages are green.
struct Tint {
    var fg: Color
    var bg: Color

    static let ups = Tint(fg: Color(light: 0x7a4a1e, dark: 0xd9a877), bg: Color(light: 0xf5ece2, dark: 0x33251a))
    static let fedex = Tint(fg: Color(light: 0x4d148c, dark: 0xb99cf0), bg: Color(light: 0xefe7fa, dark: 0x2a1f40))
    static let usps = Tint(fg: Color(light: 0x1f4f9c, dark: 0x8fb4f2), bg: Color(light: 0xe6eefb, dark: 0x18243a))
    static let out = Tint(fg: Color(light: 0x2f7d4f, dark: 0x7fd3a0), bg: Color(light: 0xe5f4ea, dark: 0x16301f))
    static let other = Tint(fg: Color(light: 0x4a4842, dark: 0xc9c5bd), bg: Color(light: 0xefede8, dark: 0x262422))

    /// With carrier colors off: every row on the same kraft-paper surface, from the brand's box colors.
    static let neutral = Tint(fg: Color(light: 0x5a3f1f, dark: 0xe5be80), bg: Color(light: 0xf3e6cf, dark: 0x2e2619))

    /// The setting's key; on unless turned off.
    static let carrierColorsKey = "carrierColors"

    static func of(_ s: Shipment, carrierColors: Bool = true) -> Tint {
        if !carrierColors { return .neutral }
        if s.isOutbound { return .out }
        switch s.carrier {
        case "ups": return .ups
        case "fedex": return .fedex
        case "usps": return .usps
        default: return .other
        }
    }
}

/// Where a package stands, for the status tag shown when carrier colors are off.
enum StatusKind {
    case label, transit, outForDelivery, pickup, delivered, problem

    static func of(_ s: Shipment) -> StatusKind {
        if s.isDelivered { return .delivered }
        if s.status == "exception" { return .problem }
        if s.status == "out_for_delivery" { return .outForDelivery }
        if s.isAtPickup { return .pickup }
        if let d = Fmt.daysUntil(s.etaDate), d < 0 { return .problem }
        if s.status == "label_created" { return .label }
        return .transit
    }

    func label(_ s: Shipment) -> String {
        switch self {
        case .label: "Label created"
        case .transit: "In transit"
        case .outForDelivery: "Out for delivery"
        case .pickup: "Ready for pickup"
        case .delivered: "Delivered"
        case .problem: s.status == "exception" ? "Exception" : "Late"
        }
    }

    var color: Color {
        switch self {
        case .label: Color(light: 0x5c5850, dark: 0xb8b0a5)
        case .transit: Color(light: 0x2e5c70, dark: 0xb0ccd8)
        case .outForDelivery: Color(light: 0x8a5a00, dark: 0xf3c577)
        case .pickup: Color(light: 0x1f6660, dark: 0xa6d6cf)
        case .delivered: Color(light: 0x2f6b3a, dark: 0xafceae)
        case .problem: Color(light: 0xa1352b, dark: 0xf1afa9)
        }
    }
}

/// A colored pill for the status, like "• Out for delivery".
struct StatusTag: View {
    let s: Shipment

    var body: some View {
        let k = StatusKind.of(s)
        HStack(spacing: 5) {
            Circle().frame(width: 5, height: 5)
            Text(k.label(s))
        }
        .font(.caption.weight(.semibold))
        .foregroundStyle(k.color)
        .padding(.horizontal, 7)
        .padding(.vertical, 2)
        .background(k.color.opacity(0.16), in: RoundedRectangle(cornerRadius: 5))
    }
}

extension Color {
    init(light: UInt32, dark: UInt32) {
        #if os(macOS)
        self.init(nsColor: NSColor(name: nil) { appearance in
            appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? NSColor(hex: dark) : NSColor(hex: light)
        })
        #else
        self.init(uiColor: UIColor { traits in
            traits.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light)
        })
        #endif
    }
}

#if os(macOS)
extension NSColor {
    convenience init(hex: UInt32) {
        self.init(srgbRed: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255, alpha: 1)
    }
}
#else
extension UIColor {
    convenience init(hex: UInt32) {
        self.init(red: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255, alpha: 1)
    }
}
#endif
