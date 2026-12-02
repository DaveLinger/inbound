import SwiftUI

struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var phase

    var body: some View {
        Group {
            if model.isConfigured {
                MainTabs()
            } else {
                SignInView()
            }
        }
        // Fresh on launch, on coming back to the app, and every five minutes while it's open.
        .task(id: model.isConfigured) {
            guard model.isConfigured else { return }
            await model.load()
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(300))
                await model.load()
            }
        }
        .onChange(of: phase) { _, now in
            if now == .active, model.isConfigured { Task { await model.load() } }
        }
    }
}

struct MainTabs: View {
    var body: some View {
        TabView {
            Tab("Packages", systemImage: "shippingbox") { PackagesScreen() }
            Tab("Archive", systemImage: "archivebox") { ArchiveScreen() }
            #if os(iOS)
            Tab("Settings", systemImage: "gearshape") {
                NavigationStack { SettingsView().navigationTitle("Settings") }
            }
            #endif
        }
        .tabViewStyle(.sidebarAdaptable)
    }
}

struct SignInView: View {
    var body: some View {
        VStack(spacing: 20) {
            Image(systemName: "shippingbox.fill")
                .font(.system(size: 48))
                .foregroundStyle(.tint)
            Text("Inbound").font(.largeTitle.bold())
            Text("Sign in to your Inbound server to see your packages.")
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            SettingsView()
                .frame(maxWidth: 420)
        }
        .padding()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var server = ""
    @State private var password = ""
    @State private var busy = false
    @State private var error: String?
    @State private var saved = false

    var body: some View {
        Form {
            Section {
                TextField("Server", text: $server, prompt: Text(AppModel.defaultServer))
                    .textContentType(.URL)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    #endif
                SecureField("Password", text: $password, prompt: Text(model.hasPassword ? "Saved in Keychain" : "Password"))
                    .onSubmit(connect)
            } footer: {
                if let error {
                    Text(error).foregroundStyle(.red)
                } else if saved {
                    Text("Connected.").foregroundStyle(.secondary)
                }
            }
            Section {
                Button(action: connect) {
                    HStack {
                        Text(model.hasPassword ? "Save and reconnect" : "Connect")
                        if busy { Spacer(); ProgressView().controlSize(.small) }
                    }
                }
                .disabled(busy || password.isEmpty)
                if model.hasPassword {
                    Button("Sign out", role: .destructive) { model.signOut() }
                }
            }
        }
        .formStyle(.grouped)
        .onAppear { if server.isEmpty { server = model.serverURL } }
    }

    private func connect() {
        guard !password.isEmpty else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                try await model.connect(server: server.isEmpty ? AppModel.defaultServer : server, password: password)
                password = ""
                saved = true
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
