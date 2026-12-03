import WidgetKit

/// The list widgets (today, three days, upcoming, Lock Screen).
struct ListProvider: TimelineProvider {
    func placeholder(in context: Context) -> InboundEntry {
        InboundEntry(date: .now, list: WidgetData.sample)
    }

    func getSnapshot(in context: Context, completion: @escaping @Sendable (InboundEntry) -> Void) {
        if context.isPreview {
            completion(placeholder(in: context))
            return
        }
        Task { completion(await entry()) }
    }

    func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<InboundEntry>) -> Void) {
        Task { completion(WidgetData.timeline(await entry())) }
    }

    private func entry() async -> InboundEntry {
        let (list, signedIn) = await WidgetData.list()
        return InboundEntry(date: .now, list: list, signedIn: signedIn)
    }
}

/// The one-package widget.
struct PackageProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> InboundEntry {
        let list = WidgetData.sample
        return InboundEntry(date: .now, list: list, package: list.first)
    }

    func snapshot(for configuration: PackageIntent, in context: Context) async -> InboundEntry {
        if context.isPreview { return placeholder(in: context) }
        return await entry(configuration)
    }

    func timeline(for configuration: PackageIntent, in context: Context) async -> Timeline<InboundEntry> {
        WidgetData.timeline(await entry(configuration))
    }

    private func entry(_ c: PackageIntent) async -> InboundEntry {
        let (list, signedIn) = await WidgetData.list()
        var e = InboundEntry(date: .now, list: list, signedIn: signedIn)
        if c.show == .package, let picked = c.package {
            e.pinned = true
            switch await WidgetData.package(picked.id, list: list) {
            case .some(let s?): e.package = s
            case .some(nil): e.missing = true
            case nil: e.package = nil
            }
        } else {
            e.package = e.days.next
        }
        return e
    }
}
