import SwiftUI

@main
struct InboundApp: App {
    @State private var model = AppModel()
    @State private var amazon = AmazonChecker()
    #if os(iOS)
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    #else
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    #endif

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .environment(amazon)
                #if os(macOS)
                .frame(minWidth: 940, minHeight: 560)
                #endif
        }
        #if os(macOS)
        .defaultSize(width: 1000, height: 700)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("New Package…") { model.showingAdd = true }
                    .keyboardShortcut("n")
                    .disabled(!model.isConfigured)
            }
            CommandGroup(after: .toolbar) {
                Button("Refresh") { Task { await model.load() } }
                    .keyboardShortcut("r")
                    .disabled(!model.isConfigured)
            }
        }
        #endif

        #if os(macOS)
        Settings {
            SettingsView()
                .environment(model)
                .environment(amazon)
                .frame(width: 440)
                .padding()
        }
        #endif
    }
}
