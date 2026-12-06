import SwiftUI
import UserNotifications

/// What the server may notify this device about. Each device keeps its own choices; once push is
/// switched on they're sent to the server along with the device token.
enum NotifyEvent: String, CaseIterable, Identifiable {
    case newPackage, shipped, outForDelivery, pickup, delivered, problem, dateChanged, amazon

    var id: String { rawValue }
    var key: String { "notify.\(rawValue)" }

    var title: String {
        switch self {
        case .shipped: "Shipped"
        case .outForDelivery: "Out for delivery"
        case .pickup: "Ready for pickup"
        case .delivered: "Delivered"
        case .problem: "Delivery problems"
        case .dateChanged: "Delivery date changes"
        case .newPackage: "New package added"
        case .amazon: "Amazon login needed"
        }
    }

    var symbol: String {
        switch self {
        case .shipped: "shippingbox"
        case .outForDelivery: "truck.box"
        case .pickup: "mappin.and.ellipse"
        case .delivered: "checkmark.circle"
        case .problem: "exclamationmark.triangle"
        case .dateChanged: "calendar"
        case .newPackage: "envelope"
        case .amazon: "person.crop.circle.badge.exclamationmark"
        }
    }

    /// Something went wrong, as opposed to a package's ordinary progress. Shown in their own section.
    var isAlert: Bool { self == .problem || self == .amazon }

    /// Off by default: the noisier ones.
    var defaultOn: Bool { self != .shipped && self != .newPackage }
}

/// Settings entry point. On iPhone it's one row that opens its own screen; the Mac's Settings
/// window has room to show the choices in place.
struct NotificationSettingsSection: View {
    @AppStorage("notify.enabled") private var enabled = false

    var body: some View {
        #if os(iOS)
        Section {
            NavigationLink {
                NotificationSettingsScreen()
                    .navigationTitle("Notifications")
                    .navigationBarTitleDisplayMode(.inline)
            } label: {
                LabeledContent("Notifications") { Text(NotificationSummary.text(enabled: enabled)) }
            }
        }
        #else
        NotificationSettingsForm()
        #endif
    }
}

enum NotificationSummary {
    static func text(enabled: Bool) -> String {
        guard enabled else { return "Off" }
        let on = NotifyEvent.allCases.filter { UserDefaults.standard.object(forKey: $0.key) as? Bool ?? $0.defaultOn }.count
        return "\(on) of \(NotifyEvent.allCases.count) on"
    }
}

#if os(iOS)
struct NotificationSettingsScreen: View {
    var body: some View {
        Form { NotificationSettingsForm() }.formStyle(.grouped)
    }
}
#endif

/// The choices themselves, as Form sections.
struct NotificationSettingsForm: View {
    @AppStorage("notify.enabled") private var enabled = false
    @AppStorage("notify.outgoing") private var outgoing = false
    /// One summary per check instead of one per package. The server groups what changed in the
    /// same poll or email.
    @AppStorage("notify.combine") private var combine = true
    @AppStorage("notify.quiet") private var quiet = false
    @AppStorage("notify.quietStart") private var quietStart = 22 * 60
    @AppStorage("notify.quietEnd") private var quietEnd = 7 * 60
    @State private var denied = false
    private let push = Push.shared

    var body: some View {
        Section {
            Toggle("Allow notifications", isOn: Binding(get: { enabled && !denied }, set: setEnabled))
                .task {
                    // Turned off in the system settings since we last asked?
                    let s = await UNUserNotificationCenter.current().notificationSettings()
                    denied = enabled && s.authorizationStatus == .denied
                }
        } header: {
            // On iPhone the screen's title already says it.
            #if os(macOS)
            Text("Notifications")
            #endif
        } footer: {
            if denied {
                Text("Notifications for Inbound are turned off in \(systemSettingsName). Turn them on there first.")
                    .foregroundStyle(.orange)
            }
        }

        if enabled && !denied {
            Section {
                Button {
                    Task { await push.sendTest() }
                } label: {
                    HStack {
                        Text("Send a test notification")
                        if push.testing { Spacer(); ProgressView().controlSize(.small) }
                    }
                }
                .disabled(push.testing)
            } footer: {
                if let msg = push.testResult ?? push.lastError {
                    Text(msg)
                }
            }
            Section("Notify me when") {
                ForEach(NotifyEvent.allCases.filter { !$0.isAlert }) { EventToggle(event: $0) }
            }
            Section("Alerts") {
                ForEach(NotifyEvent.allCases.filter(\.isAlert)) { EventToggle(event: $0) }
            }
            Section {
                Toggle(isOn: $outgoing) {
                    Text("Include outgoing packages")
                    Text("Packages you send, like returns and sales")
                }
                Toggle(isOn: $combine) {
                    Text("Combine updates")
                    Text(combine
                         ? "Several packages changing at once send one notification, like \u{201C}3 packages out for delivery\u{201D}"
                         : "Every package sends its own notification")
                }
            }
            Section {
                Toggle("Quiet hours", isOn: $quiet)
                if quiet {
                    DatePicker("From", selection: minutes($quietStart), displayedComponents: .hourAndMinute)
                    DatePicker("Until", selection: minutes($quietEnd), displayedComponents: .hourAndMinute)
                }
            } footer: {
                Text(quiet ? "Notifications that arrive during quiet hours wait until they end." : "")
            }
        }
    }

    private var systemSettingsName: String {
        #if os(iOS)
        "the Settings app"
        #else
        "System Settings"
        #endif
    }

    private func setEnabled(_ on: Bool) {
        guard on else { enabled = false; return }
        Task {
            let center = UNUserNotificationCenter.current()
            let granted = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
            denied = !granted
            enabled = granted
        }
    }

    /// Minutes after midnight ↔ a Date today, for the time pickers.
    private func minutes(_ value: Binding<Int>) -> Binding<Date> {
        Binding(
            get: { Calendar.current.startOfDay(for: .now).addingTimeInterval(TimeInterval(value.wrappedValue * 60)) },
            set: { d in
                let c = Calendar.current.dateComponents([.hour, .minute], from: d)
                value.wrappedValue = (c.hour ?? 0) * 60 + (c.minute ?? 0)
            }
        )
    }
}

private struct EventToggle: View {
    let event: NotifyEvent
    @AppStorage private var on: Bool

    init(event: NotifyEvent) {
        self.event = event
        _on = AppStorage(wrappedValue: event.defaultOn, event.key)
    }

    var body: some View {
        Toggle(isOn: $on) {
            Label(event.title, systemImage: event.symbol)
        }
    }
}
