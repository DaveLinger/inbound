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

    static func of(_ s: Shipment) -> Tint {
        if s.isOutbound { return .out }
        switch s.carrier {
        case "ups": return .ups
        case "fedex": return .fedex
        case "usps": return .usps
        default: return .other
        }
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
