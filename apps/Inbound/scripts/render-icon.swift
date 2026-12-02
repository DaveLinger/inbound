// Renders the app icon PNGs from Brand.swift's shapes.
//   swiftc -parse-as-library scripts/render-icon.swift Inbound/Brand/Brand.swift -o build/render-icon && build/render-icon
import AppKit
import SwiftUI

@main
struct RenderIcon {
    @MainActor static func main() throws {
        let dir = URL(fileURLWithPath: "Inbound/Assets.xcassets/AppIcon.appiconset")
        func save(_ view: some View, _ px: Int, _ name: String, opaque: Bool = false) throws {
            let r = ImageRenderer(content: view.environment(\.colorScheme, .dark))
            r.scale = CGFloat(px) / 1024
            guard var cg = r.cgImage else { throw NSError(domain: "render", code: 1) }
            if opaque {
                // The App Store refuses an iPhone icon with an alpha channel.
                let ctx = CGContext(data: nil, width: cg.width, height: cg.height, bitsPerComponent: 8, bytesPerRow: 0,
                                    space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
                ctx.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
                cg = ctx.makeImage()!
            }
            let rep = NSBitmapImageRep(cgImage: cg)
            try rep.representation(using: .png, properties: [:])!.write(to: dir.appendingPathComponent(name))
            print("wrote", name, cg.width, "x", cg.height)
        }
        try save(AppIconArt(mac: false), 1024, "icon.png", opaque: true)
        for px in [16, 32, 64, 128, 256, 512, 1024] { try save(AppIconArt(mac: true), px, "mac-\(px).png") }
    }
}
