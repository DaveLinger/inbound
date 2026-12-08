import SwiftUI

/// Inbound's mark: a kraft box with an arrow dropping in. Drawn here (not an image) so it stays
/// sharp at any size, adapts to light and dark, and the app icon is rendered from the same shapes
/// (scripts/render-icon.swift).
enum Brand {
    static let kraftLight = Color(red: 0.898, green: 0.745, blue: 0.502)   // #E5BE80
    static let kraftDark = Color(red: 0.769, green: 0.557, blue: 0.318)    // #C48E51
    static let kraftInside = Color(red: 0.573, green: 0.416, blue: 0.235)  // #926A3C
    static let cream = Color(red: 0.980, green: 0.949, blue: 0.894)        // #FAF2E4
    static let charcoal = Color(red: 0.165, green: 0.153, blue: 0.133)     // #2A2722
    static let tileTop = Color(red: 0.204, green: 0.192, blue: 0.169)      // #34312B
    static let tileBottom = Color(red: 0.122, green: 0.114, blue: 0.094)   // #1F1D18

    static let heartRed = Color(red: 0.882, green: 0.282, blue: 0.341)    // #E14857
    /// Set on one person's devices only (Sweetheart.swift): their mark has a heart dropping in.
    static let heartKey = "brandHeart"

    /// The mark's own box in its 1024-point drawing space.
    static let glyphBounds = CGRect(x: 196, y: 160, width: 632, height: 712)

    /// Draws the mark into `ctx`, whose coordinates are the 1024-point drawing space.
    static func drawGlyph(_ ctx: inout GraphicsContext, arrow: Color, heart: Bool = false, heartColor: Color = heartRed) {
        ctx.fill(polygon([(240, 510, 0), (350, 451, 4), (512, 530, 3), (674, 451, 4), (784, 510, 0), (512, 641, 0)]), with: .color(kraftInside))
        ctx.fill(polygon([(220, 497, 18), (512, 636, 0), (512, 858, 0), (220, 718, 44)]), with: .color(kraftLight))
        ctx.fill(polygon([(512, 636, 0), (804, 497, 18), (804, 718, 44), (512, 858, 0)]), with: .color(kraftDark))
        if heart {
            ctx.fill(heartPath(cx: 512, cy: 352, side: 150), with: .color(heartColor))
            return
        }
        var a = Path()
        a.move(to: CGPoint(x: 512, y: 200))
        a.addLine(to: CGPoint(x: 512, y: 470))
        a.move(to: CGPoint(x: 397, y: 355))
        a.addLine(to: CGPoint(x: 512, y: 470))
        a.addLine(to: CGPoint(x: 627, y: 355))
        ctx.stroke(a, with: .color(arrow), style: StrokeStyle(lineWidth: 64, lineCap: .round, lineJoin: .round))
    }

    /// A heart: a square turned 45° with a circle on each upper edge.
    private static func heartPath(cx: CGFloat, cy: CGFloat, side s: CGFloat) -> Path {
        var p = Path()
        let d = s / 2.squareRoot()
        p.move(to: CGPoint(x: cx, y: cy - d))
        p.addLine(to: CGPoint(x: cx + d, y: cy))
        p.addLine(to: CGPoint(x: cx, y: cy + d))
        p.addLine(to: CGPoint(x: cx - d, y: cy))
        p.closeSubpath()
        for side in [-1.0, 1.0] {
            let c = CGPoint(x: cx + side * d / 2, y: cy - d / 2)
            p.addEllipse(in: CGRect(x: c.x - s / 2, y: c.y - s / 2, width: s, height: s))
        }
        return p
    }

    /// A closed polygon with each corner rounded by its own radius.
    private static func polygon(_ pts: [(CGFloat, CGFloat, CGFloat)]) -> Path {
        var p = Path()
        let n = pts.count
        let mid = { (i: Int) -> CGPoint in
            let a = pts[i], b = pts[(i + 1) % n]
            return CGPoint(x: (a.0 + b.0) / 2, y: (a.1 + b.1) / 2)
        }
        p.move(to: mid(n - 1))
        for i in 0..<n {
            let v = CGPoint(x: pts[i].0, y: pts[i].1)
            if pts[i].2 > 0 { p.addArc(tangent1End: v, tangent2End: mid(i), radius: pts[i].2) } else { p.addLine(to: v) }
            p.addLine(to: mid(i))
        }
        p.closeSubpath()
        return p
    }
}

/// The mark on its own, sized by its frame. The arrow is cream on dark backgrounds, charcoal on light.
struct BrandGlyph: View {
    @Environment(\.colorScheme) private var scheme
    // In the App Group, so the widgets show it too.
    @AppStorage(Brand.heartKey, store: Shared.defaults) private var heart = false
    var arrow: Color?

    var body: some View {
        Canvas { ctx, size in
            let b = Brand.glyphBounds
            let s = min(size.width / b.width, size.height / b.height)
            ctx.translateBy(x: (size.width - b.width * s) / 2 - b.minX * s, y: (size.height - b.height * s) / 2 - b.minY * s)
            ctx.scaleBy(x: s, y: s)
            Brand.drawGlyph(&ctx, arrow: arrow ?? (scheme == .dark ? Brand.cream : Brand.charcoal), heart: heart)
        }
        .aspectRatio(Brand.glyphBounds.width / Brand.glyphBounds.height, contentMode: .fit)
        .accessibilityHidden(true)
    }
}

/// The mark and the name, as at the top of the Mac sidebar.
struct Wordmark: View {
    var size: CGFloat = 22

    var body: some View {
        HStack(spacing: size * 0.32) {
            BrandGlyph().frame(height: size * 1.15)
            Text("Inbound").heading(size)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Inbound")
    }
}

/// The app icon's artwork: the mark on a warm charcoal tile. `inset` leaves the Mac's margin.
struct AppIconArt: View {
    var mac = false
    var heart = false

    var body: some View {
        let side: CGFloat = 1024
        let body = mac ? 824.0 : side
        let tile = LinearGradient(colors: [Brand.tileTop, Brand.tileBottom], startPoint: .topLeading, endPoint: .bottomTrailing)
        ZStack {
            if mac {
                RoundedRectangle(cornerRadius: 185, style: .continuous).fill(tile)
                    .overlay(RoundedRectangle(cornerRadius: 185, style: .continuous).strokeBorder(.white.opacity(0.14), lineWidth: 3))
                    .frame(width: body, height: body)
                    .shadow(color: .black.opacity(0.35), radius: 14, y: 8)
            } else {
                Rectangle().fill(tile)
            }
            Canvas { ctx, size in
                // The mark keeps the proportions of the original 912-point tile.
                let s = body / 912
                ctx.translateBy(x: size.width / 2 - 512 * s, y: size.height / 2 - 512 * s)
                ctx.scaleBy(x: s, y: s)
                Brand.drawGlyph(&ctx, arrow: Brand.cream, heart: heart)
            }
        }
        .frame(width: side, height: side)
    }
}

extension View {
    /// Headings: heavier and tighter than body text.
    func heading(_ size: CGFloat) -> some View {
        font(.system(size: size, weight: .bold)).tracking(-0.025 * size)
    }
}

/// A toolbar button in a rounded square instead of the system's circle.
struct SquareToolbarItem<Content: View>: ToolbarContent {
    var placement: ToolbarItemPlacement = .automatic
    @ViewBuilder var content: Content

    var body: some ToolbarContent {
        #if os(macOS)
        // Not glass on the Mac: it tints itself from whatever is behind the window, so the same
        // button turned frosted gray depending on where the window sat and how big it was.
        if #available(macOS 26.0, *) {
            ToolbarItem(placement: placement) {
                content.buttonStyle(SquareButtonStyle()).menuStyle(.button).menuIndicator(.hidden)
                    .labelStyle(.iconOnly)
            }
            .sharedBackgroundVisibility(.hidden)
        } else {
            ToolbarItem(placement: placement) {
                content.buttonStyle(.bordered).menuStyle(.button).menuIndicator(.hidden)
                    .buttonBorderShape(.roundedRectangle(radius: 8))
            }
        }
        #else
        if #available(iOS 26.0, *) {
            ToolbarItem(placement: placement) {
                content.buttonStyle(.plain).menuStyle(.button).menuIndicator(.hidden)
                    .labelStyle(.iconOnly)
                    .font(.system(size: 15, weight: .medium))
                    .frame(width: 34, height: 30)
                    .contentShape(.rect(cornerRadius: 9))
                    // Clear rather than regular glass: regular reads as frosted gray over the dark toolbar.
                    .glassEffect(.clear.interactive(), in: .rect(cornerRadius: 9))
            }
            .sharedBackgroundVisibility(.hidden)
        } else {
            ToolbarItem(placement: placement) {
                content.buttonStyle(.bordered).menuStyle(.button).menuIndicator(.hidden)
                    .buttonBorderShape(.roundedRectangle(radius: 8))
            }
        }
        #endif
    }
}

#if os(macOS)
/// The Mac's square toolbar button: a faint fill with a hairline edge, the look of dark glass
/// without glass's habit of changing with the background. Plain colors rather than .primary and
/// friends, which the toolbar turns into dim vibrant shades.
struct SquareButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: 9, style: .continuous)
        configuration.label
            .font(.system(size: 15, weight: .medium))
            .foregroundStyle(Color(nsColor: .labelColor).opacity(enabled ? 1 : 0.35))
            .frame(width: 34, height: 30)
            .background(Color(nsColor: .labelColor).opacity(configuration.isPressed ? 0.2 : 0.1), in: shape)
            .overlay(shape.strokeBorder(.white.opacity(0.1), lineWidth: 0.5))
            .contentShape(shape)
    }
}
#endif
