import SwiftUI
import WidgetKit

@main
struct InboundWidgets: WidgetBundle {
    var body: some Widget {
        TodayWidget()
        PackageWidget()
        NextThreeWidget()
        DaysWidget()
        UpcomingWidget()
        LockTodayWidget()
        LockNextWidget()
    }
}

struct TodayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "today", provider: ListProvider()) { e in
            WidgetFrame(e) { TodayView(e: e) }
        }
        .configurationDisplayName("Today")
        .description("How many packages arrive today.")
        .supportedFamilies([.systemSmall])
    }
}

struct PackageWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "package", intent: PackageIntent.self, provider: PackageProvider()) { e in
            PackageView(e: e)
        }
        .configurationDisplayName("Package")
        .description("The next package to arrive, or one you pick.")
        .supportedFamilies([.systemSmall])
        .contentMarginsDisabled()
    }
}

struct NextThreeWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "next-three", provider: ListProvider()) { e in
            WidgetFrame(e) { NextThreeView(e: e).padding(10) }
        }
        .configurationDisplayName("Next Three")
        .description("The next three packages, in their carrier colors.")
        .supportedFamilies([.systemSmall])
        .contentMarginsDisabled()
    }
}

struct DaysWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "days", provider: ListProvider()) { e in
            WidgetFrame(e) { DaysView(e: e) }
        }
        .configurationDisplayName("Next Three Days")
        .description("What arrives today, tomorrow and the day after.")
        .supportedFamilies([.systemMedium])
    }
}

struct UpcomingWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "upcoming", provider: ListProvider()) { e in
            WidgetFrame(e) { UpcomingView(e: e) }
        }
        .configurationDisplayName("Upcoming")
        .description("Today's packages, then what's coming later.")
        .supportedFamilies([.systemLarge])
    }
}

struct LockTodayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "lock-today", provider: ListProvider()) { e in
            LockTodayView(e: e).containerBackground(for: .widget) { Color.clear }
        }
        .configurationDisplayName("Arriving Today")
        .description("Today's packages and the next day's.")
        .supportedFamilies([.accessoryRectangular])
    }
}

struct LockNextWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "lock-next", provider: ListProvider()) { e in
            LockNextView(e: e).containerBackground(for: .widget) { Color.clear }
        }
        .configurationDisplayName("Next Package")
        .description("The next package, above the clock.")
        .supportedFamilies([.accessoryInline])
    }
}

/// The plain widget background, and a sign-in note in place of the content when signed out.
struct WidgetFrame<Content: View>: View {
    let e: InboundEntry
    let content: Content

    init(_ e: InboundEntry, @ViewBuilder content: () -> Content) {
        self.e = e
        self.content = content()
    }

    var body: some View {
        Group {
            if e.signedIn { content } else { SignedOut() }
        }
        .containerBackground(for: .widget) { Color(light: 0xfaf8f4, dark: 0x1c1b19) }
    }
}

struct SignedOut: View {
    var body: some View {
        VStack(spacing: 8) {
            BrandGlyph().frame(height: 30)
            Text("Open Inbound to sign in").font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

extension Shipment {
    /// Opens this package in the app.
    var link: URL { URL(string: "inbound://package/\(id)")! }
}
