// Renders the app icon PNGs from Brand.swift's shapes.
//   swiftc -parse-as-library scripts/render-icon.swift scripts/render-icon-stubs.swift Inbound/Brand/Brand.swift -o build/render-icon && build/render-icon
import AppKit
import CoreImage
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

        // One person's alternate iPhone icon (Sweetheart.swift): a heart drops in instead of the arrow.
        let heartDir = URL(fileURLWithPath: "Inbound/Assets.xcassets/AppIcon-Heart.appiconset")
        try FileManager.default.createDirectory(at: heartDir, withIntermediateDirectories: true)
        func write(_ cg: CGImage, _ name: String) throws {
            try NSBitmapImageRep(cgImage: cg).representation(using: .png, properties: [:])!.write(to: heartDir.appendingPathComponent(name))
            print("wrote", name)
        }
        func opaque(_ view: some View, gray: Bool = false) -> CGImage {
            let r = ImageRenderer(content: view.environment(\.colorScheme, .dark))
            r.scale = 1
            var cg = r.cgImage!
            if gray {
                let ci = CIImage(cgImage: cg).applyingFilter("CIColorControls", parameters: [kCIInputSaturationKey: 0])
                cg = CIContext().createCGImage(ci, from: ci.extent)!
            }
            let ctx = CGContext(data: nil, width: cg.width, height: cg.height, bitsPerComponent: 8, bytesPerRow: 0,
                                space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
            ctx.setFillColor(.black)
            ctx.fill(CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
            return ctx.makeImage()!
        }
        // Dark: the mark alone on a clear background. iOS draws its own near-black backdrop behind it,
        // as for its own apps; the charcoal tile came out grey under the dark Home Screen's glass.
        func clearMark(heart: Bool) throws -> CGImage {
            let mark = Canvas { ctx, size in
                let s = size.width / 912
                ctx.translateBy(x: size.width / 2 - 512 * s, y: size.height / 2 - 512 * s)
                ctx.scaleBy(x: s, y: s)
                Brand.drawGlyph(&ctx, arrow: Brand.cream, heart: heart)
            }.frame(width: 1024, height: 1024)
            let r = ImageRenderer(content: mark.environment(\.colorScheme, .dark))
            r.scale = 1
            return r.cgImage!
        }
        try NSBitmapImageRep(cgImage: try clearMark(heart: false)).representation(using: .png, properties: [:])!
            .write(to: dir.appendingPathComponent("icon-dark.png"))
        print("wrote icon-dark.png")

        let full = opaque(AppIconArt(mac: false, heart: true))
        try write(full, "icon-heart.png")
        try write(try clearMark(heart: true), "icon-heart-dark.png")
        // Tinted: the mark alone in grays on black, like icon-tinted.png.
        let glyph = Canvas { ctx, size in
            let s = size.width / 912
            ctx.translateBy(x: size.width / 2 - 512 * s, y: size.height / 2 - 512 * s)
            ctx.scaleBy(x: s, y: s)
            Brand.drawGlyph(&ctx, arrow: Brand.cream, heart: true, heartColor: Brand.cream)
        }.frame(width: 1024, height: 1024)
        try write(opaque(glyph, gray: true), "icon-heart-tinted.png")
    }
}
