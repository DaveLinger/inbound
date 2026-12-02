import SwiftUI
import UserNotifications

/// What the server may notify this device about. Each device keeps its own choices; once push is
/// switched on they're sent to the server along with the device token.
enum NotifyEvent: String, CaseIterable, Identifiable {
    case shipped, outForDelivery, delivered, problem, dateChanged, newPackage, amazon

    var id: String { rawValue }
    var key: String { "notify.\(rawValue)" }

    var title: String {
        switch self {
        case .shipped: "Shipped"
        case .outForDelivery: "Out for delivery"
        case .delivered: "Delivered"
        case .problem: "Delivery problems"
        case .dateChanged: "Delivery date changes"
        case .newPackage: "New package added"
        case .amazon: "Amazon needs you"
        }
    }

    var detail: String {
        switch self {
        case .shipped: "The carrier scans it for the first time"
        case .outForDelivery: "It's on the truck today"
        case .delivered: "The carrier marks it delivered"
        case .problem: "Exceptions, missed deliveries, returns to sender"
        case .dateChanged: "The expected day moves earlier or later"
        case .newPackage: "Inbound finds a package in a forwarded email"
        case .amazon: "Amazon signed you out or showed a robot check"
        }
    }

    var symbol: String {
        switch self {
        case .shipped: "shippingbox"
        case .outForDelivery: "truck.box"
        case .delivered: "checkmark.circle"
        case .problem: "exclamationmark.triangle"
        case .dateChanged: "calendar"
        case .newPackage: "envelope"
        case .amazon: "person.crop.circle.badge.exclamationmark"
        }
    }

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
            } else {
                Text("Your server sends these through the Inbound relay. Each device keeps its own choices.")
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
                ForEach(NotifyEvent.allCases) { EventToggle(event: $0) }
            }
            Section {
                Toggle(isOn: $outgoing) {
                    Text("Outgoing packages")
                    Text("Also notify about packages you send, like returns and sales")
                }
                Toggle(isOn: $combine) {
                    Text("Combine updates")
                    Text(combine
                         ? "Several packages changing at once send one notification, like \u{201C}3 packages out for delivery\u{201D}"
                         : "Every package sends its own notification")
                }
            } footer: {
                Text("Delivery problems always come through on their own.")
            }
            Section {
                Toggle("Quiet hours", isOn: $quiet)
                if quiet {
                    DatePicker("From", selection: minutes($quietStart), displayedComponents: .hourAndMinute)
                    DatePicker("Until", selection: minutes($quietEnd), displayedComponents: .hourAndMinute)
                }
            } footer: {
                Text(quiet ? "Notifications that arrive during quiet hours wait until they end. Delivery problems still come through." : "")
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
            Label {
                Text(event.title)
                Text(event.detail)
            } icon: {
                Image(systemName: event.symbol)
            }
        }
    }
}
