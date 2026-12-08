import SwiftUI

/// Before signing in: the mark and what Inbound does, then the two ways in. Someone running their
/// own server signs in with its address and password; someone invited to another person's server
/// signs in with Apple.
struct SignInView: View {
    @Environment(AppModel.self) private var model
    @State private var step: Step = .choose
    @State private var showHelp = false

    enum Step { case choose, mine, join }

    var body: some View {
        VStack(spacing: 0) {
            if step != .choose {
                HStack {
                    Button {
                        withAnimation(.snappy) { step = .choose }
                    } label: {
                        Label("Back", systemImage: "chevron.left").fontWeight(.medium)
                    }
                    .buttonStyle(.borderless)
                    Spacer()
                }
                .padding(.horizontal)
                .padding(.top, 8)
            }
            switch step {
            case .choose: landing.transition(.move(edge: .leading).combined(with: .opacity))
            case .mine: mine.transition(.move(edge: .trailing).combined(with: .opacity))
            case .join: JoinServerForm().transition(.move(edge: .trailing).combined(with: .opacity))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .sheet(isPresented: $showHelp) { SignInHelp() }
    }

    private var landing: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 24)
            BrandGlyph().frame(height: 110)
            Text("Inbound").heading(40).padding(.top, 18)
            Text("Forward the email. Inbound tracks the package.")
                .font(.title3)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.top, 6)
            Spacer(minLength: 24)
            if model.isConfigured, model.cantReach {
                VStack(spacing: 8) {
                    Label("Couldn't reach \(URL(string: model.serverURL)?.host() ?? model.serverURL): \(model.lastError ?? "")", systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                        .multilineTextAlignment(.center)
                    Button("Try again") { Task { await model.load() } }
                        .disabled(model.loading)
                }
                .padding(.bottom, 20)
            }
            VStack(spacing: 12) {
                Button {
                    withAnimation(.snappy) { step = .mine }
                } label: {
                    Text("Sign in to my server").fontWeight(.semibold).frame(maxWidth: .infinity, minHeight: 34)
                }
                .buttonStyle(.borderedProminent)
                Button {
                    withAnimation(.snappy) { step = .join }
                } label: {
                    Text("Join someone else's server").fontWeight(.semibold).frame(maxWidth: .infinity, minHeight: 34)
                }
                .buttonStyle(.bordered)
                Button {
                    showHelp = true
                } label: {
                    Label("Which one?", systemImage: "questionmark.circle")
                }
                .buttonStyle(.borderless)
                .padding(.top, 4)
            }
            .buttonBorderShape(.capsule)
            .controlSize(.large)
            .frame(maxWidth: 360)
            Spacer(minLength: 24)
        }
        .padding(.horizontal, 28)
    }

    private var mine: some View {
        VStack(spacing: 8) {
            Text("Sign in to my server").heading(26).padding(.top, 12)
            SettingsView(full: false)
        }
        .frame(maxWidth: 460)
    }
}

/// Someone else's server: Sign in with Apple, on that person's server.
struct JoinServerForm: View {
    @State private var server = AppModel.defaultServer
    @State private var error: String?

    var body: some View {
        VStack(spacing: 8) {
            Text("Join someone else's server").heading(26).padding(.top, 12)
            Form {
                Section {
                    FieldRow("Server") {
                        TextField("Server", text: $server, prompt: Text(AppModel.defaultServer))
                            .textContentType(.URL)
                            .autocorrectionDisabled()
                            #if os(iOS)
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            #endif
                    }
                } footer: {
                    Text("New here? Open the invite link you were sent on this device.")
                }
                Section {
                    AppleSignInButton(server: server.isEmpty ? AppModel.defaultServer : server, code: nil) { error = $0 }
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                } footer: {
                    if let error { Text(error).foregroundStyle(.red) }
                }
            }
            .formStyle(.grouped)
        }
        .frame(maxWidth: 460)
    }
}

/// The "Which one?" sheet.
struct SignInHelp: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    item("Sign in to my server", "You set up Inbound yourself, on your own Cloudflare account. Use your server's address and the password you chose when you set it up.")
                    item("Join someone else's server", "Someone who runs Inbound invited you to share theirs. Open the invite link they sent you on this device the first time; after that, sign in with Apple.")
                }
                .padding(24)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .navigationTitle("Which one?")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        #if os(iOS)
        .presentationDetents([.medium])
        #else
        .frame(minWidth: 380, minHeight: 260)
        #endif
    }

    private func item(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.headline)
            Text(text).foregroundStyle(.secondary)
        }
    }
}
