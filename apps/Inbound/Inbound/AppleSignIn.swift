import AuthenticationServices
import CryptoKit
import SwiftUI

/// Apple's Sign in with Apple button, wired to the server. `code` is an invite, for the first sign-in.
struct AppleSignInButton: View {
    var server: String
    var code: String?
    var onError: (String) -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.colorScheme) private var scheme
    /// Sent to the server as is; Apple gets its SHA-256, so a token only works with this sign-in.
    @State private var nonce = ""
    @State private var busy = false

    var body: some View {
        SignInWithAppleButton(.signIn) { request in
            nonce = Self.randomNonce()
            request.nonce = SHA256.hash(data: Data(nonce.utf8)).map { String(format: "%02x", $0) }.joined()
            request.requestedScopes = []
        } onCompletion: { result in
            switch result {
            case .failure(let e):
                // Closing Apple's sheet isn't an error worth showing; Apple's own messages are codes.
                switch (e as? ASAuthorizationError)?.code {
                case .canceled: break
                case .unknown: onError("Sign in to your Apple Account in Settings, then try again.")
                default: onError("Sign in with Apple didn't work. Try again.")
                }
            case .success(let auth):
                guard let cred = auth.credential as? ASAuthorizationAppleIDCredential,
                      let data = cred.identityToken, let token = String(data: data, encoding: .utf8)
                else { return onError("Sign in with Apple didn't return a token.") }
                busy = true
                Task {
                    defer { busy = false }
                    do { try await model.signInWithApple(server: server, identityToken: token, nonce: nonce, code: code) }
                    catch { onError(error.localizedDescription) }
                }
            }
        }
        .signInWithAppleButtonStyle(scheme == .dark ? .white : .black)
        .frame(height: 44)
        // Rounded to match the Settings form it sits under.
        .clipShape(Capsule())
        .disabled(busy)
        .opacity(busy ? 0.5 : 1)
    }

    static func randomNonce() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return bytes.map { String(format: "%02x", $0) }.joined()
    }
}

/// Opened from an invite link: whose server it is, then Sign in with Apple.
struct JoinView: View {
    var join: AppModel.Join
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var invite: Invite?
    @State private var error: String?

    struct Invite: Decodable { var name: String; var ownerName: String? }

    var body: some View {
        VStack(spacing: 20) {
            Wordmark(size: 34)
            if let invite {
                Text("\(invite.ownerName ?? "The owner") runs this server and can see your packages.")
                    .multilineTextAlignment(.center)
                Text(host).foregroundStyle(.secondary)
                AppleSignInButton(server: join.server, code: join.code) { error = $0 }
                    .frame(maxWidth: 320)
            } else if error == nil {
                ProgressView()
            }
            if let error {
                Text(error).foregroundStyle(.red).multilineTextAlignment(.center)
            }
            Button("Cancel") { dismiss() }
        }
        .padding(32)
        .frame(minWidth: 320, minHeight: 300)
        #if os(iOS)
        .presentationDetents([.medium])
        #endif
        .task {
            guard let url = URL(string: join.server) else { error = "This invite link is broken."; return }
            let code = join.code.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
            do { invite = try await APIClient(base: url, password: "").get("/api/auth/invite?code=\(code)") }
            catch { self.error = error.localizedDescription }
        }
        // Signed in: the main screen takes over.
        .onChange(of: model.serverURL) { if model.hasPassword && model.serverURL == join.server { dismiss() } }
    }

    private var host: String { URL(string: join.server)?.host() ?? join.server }
}
