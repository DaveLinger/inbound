import CryptoKit
import SwiftUI
#if os(iOS)
import UIKit
import WidgetKit
#endif

/// An easter egg for one person: on their devices the mark has a heart dropping into the box
/// instead of the arrow, in the app and (on iPhone) on the home screen. They're recognized by a
/// hash of their server and account number, so nobody's name or number is in this public code.
enum Sweetheart {
    private static let hashes: Set<String> = ["63f672cb1ce7d169666469b70d2e1334d8f89c464393230768449726356ffbd0"]
    static let iconName = "AppIcon-Heart"

    static func isSweetheart(server: String, id: Int) -> Bool {
        #if DEBUG
        // To see it in a debug build: launch with INBOUND_SWEETHEART=1.
        if ProcessInfo.processInfo.environment["INBOUND_SWEETHEART"] == "1" { return true }
        #endif
        guard let host = URL(string: server)?.host()?.lowercased() else { return false }
        let digest = SHA256.hash(data: Data("\(host)#\(id)".utf8))
        return hashes.contains(digest.map { String(format: "%02x", $0) }.joined())
    }

    /// After finding out who's signed in (or that nobody is): the mark and the home screen icon follow.
    @MainActor
    static func update(_ model: AppModel) {
        let on = model.me.map { isSweetheart(server: model.serverURL, id: $0.id) } ?? false
        if Shared.defaults.bool(forKey: Brand.heartKey) != on {
            Shared.defaults.set(on, forKey: Brand.heartKey)
            #if os(iOS)
            WidgetCenter.shared.reloadAllTimelines()
            #endif
        }
        #if os(iOS)
        let app = UIApplication.shared
        let want = on ? iconName : nil
        guard app.supportsAlternateIcons, app.alternateIconName != want, app.applicationState == .active else { return }
        app.setAlternateIconName(want) { error in
            if let error { print("icon", error.localizedDescription) }
        }
        #endif
    }
}
