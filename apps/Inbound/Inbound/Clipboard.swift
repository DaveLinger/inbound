#if os(iOS)
import UIKit

/// Like Deliveries: a tracking number copied elsewhere is offered as a new package when the app
/// opens. iOS's own detector spots it without reading the clipboard (so there's no paste prompt
/// just for opening the app); the number itself is read only after you tap Add. Each copy is
/// offered once.
enum ClipboardCheck {
    private static let seenKey = "clipboardSeenChange"

    /// Offers the copied number if iOS says the clipboard holds one.
    static func run(_ model: AppModel) async {
        let pb = UIPasteboard.general
        let change = pb.changeCount
        guard pb.hasStrings, change != UserDefaults.standard.integer(forKey: seenKey) else { return }
        UserDefaults.standard.set(change, forKey: seenKey)
        guard let found = try? await pb.detectedPatterns(for: [\.shipmentTrackingNumbers]), !found.isEmpty else { return }
        model.clipboardOffer = .init(change: change)
    }

    /// After Add: the number, or nil if the clipboard changed or doesn't hold just one number.
    static func number() async -> String? {
        let pb = UIPasteboard.general
        guard let matches = try? await pb.detectedValues(for: [\.shipmentTrackingNumbers]).shipmentTrackingNumbers,
              matches.count == 1 else { return nil }
        let n = matches[0].trackingNumber.replacingOccurrences(of: " ", with: "").uppercased()
        return n.range(of: "^[A-Z0-9]{8,40}$", options: .regularExpression) != nil ? n : nil
    }

    /// Opens the package if it's already in Inbound, otherwise the Add sheet with the number filled in.
    static func add(_ model: AppModel) async {
        // Without paste access (denied, or the Simulator) the sheet still opens, to paste into by hand.
        guard let n = await number() else { model.showingAdd = true; return }
        if !model.archiveLoaded { await model.loadArchive() }
        if let s = (model.active + model.archived).first(where: { $0.trackingNumber?.replacingOccurrences(of: " ", with: "").uppercased() == n }) {
            model.openPackage = s.id
        } else {
            model.addPrefill = n
            model.showingAdd = true
        }
    }
}
#endif
