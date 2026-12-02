#if os(macOS)
import ServiceManagement
import SwiftUI

/// Starts Inbound when you log in, so USPS website checks carry on after a restart.
struct OpenAtLoginToggle: View {
    @State private var on = SMAppService.mainApp.status == .enabled
    @State private var needsApproval = SMAppService.mainApp.status == .requiresApproval
    @State private var error: String?

    var body: some View {
        Toggle("Open at login", isOn: Binding(get: { on }, set: set))
        if needsApproval {
            Button("Allow in System Settings") { SMAppService.openSystemSettingsLoginItems() }
        }
        if let error {
            Text(error).font(.caption).foregroundStyle(.red)
        }
    }

    private func set(_ want: Bool) {
        error = nil
        do {
            if want { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
        } catch {
            self.error = error.localizedDescription
        }
        let status = SMAppService.mainApp.status
        on = status == .enabled
        needsApproval = status == .requiresApproval
    }
}
#endif
