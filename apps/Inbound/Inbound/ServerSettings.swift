import SwiftUI

/// `GET /api/settings`: which keys the server has and where they came from (never the keys), and
/// the setup values. "server" means a Cloudflare secret, which only the server's owner can change.
struct ServerSettings: Decodable {
    struct Key: Decodable {
        var source: String?
        var hint: String?
        var error: String?
        var onServer: Bool { source == "server" }
        var isSet: Bool { source != nil }
        /// Someone else on the server using the owner's key.
        var shared: Bool { source == "shared" }
        /// Their own key, saved from the apps.
        var own: Bool { source == "app" }
    }
    struct Value: Decodable {
        var value: String?
        var locked: Bool
    }
    struct Keys: Decodable {
        var fedex, ups, usps, anthropic, seventeenTrack: Key
    }
    struct Values: Decodable {
        var ownerName, forwarder, ingestAddress: Value
        /// Missing on servers from before the setting.
        var pickupIsDelivered: Value?
    }
    /// The owner's switches: which of their keys other people may use. Only the owner gets these.
    struct Shared: Decodable {
        var fedex, ups, usps, anthropic, seventeenTrack: Bool
    }
    /// Gmail's forwarding confirmation, until the first forwarded email arrives. Missing on older servers.
    struct GmailConfirmation: Decodable {
        var code: String?
        var link: String?
        var receivedAt: String
    }
    var keys: Keys
    var values: Values
    var shared: Shared?
    var gmailConfirmation: GmailConfirmation?

    func isShared(_ s: KeyService) -> Bool {
        guard let shared else { return false }
        switch s {
        case .fedex: return shared.fedex
        case .ups: return shared.ups
        case .usps: return shared.usps
        case .seventeenTrack: return shared.seventeenTrack
        case .anthropic: return shared.anthropic
        }
    }

    func key(_ s: KeyService) -> Key {
        switch s {
        case .fedex: keys.fedex
        case .ups: keys.ups
        case .usps: keys.usps
        case .seventeenTrack: keys.seventeenTrack
        case .anthropic: keys.anthropic
        }
    }

    func value(_ f: SetupField) -> Value {
        switch f {
        case .ingestAddress: values.ingestAddress
        case .forwarder: values.forwarder
        case .ownerName: values.ownerName
        }
    }
}

enum KeyService: String, CaseIterable, Identifiable {
    case fedex, ups, usps
    case seventeenTrack = "seventeen_track"
    case anthropic

    var id: String { rawValue }

    var name: String {
        switch self {
        case .fedex: "FedEx"
        case .ups: "UPS"
        case .usps: "USPS"
        case .seventeenTrack: "17TRACK"
        case .anthropic: "Anthropic"
        }
    }

    var detail: String {
        switch self {
        case .fedex, .ups, .usps: "Tracking"
        case .seventeenTrack: "Backup tracking"
        case .anthropic: "Reads shipping emails"
        }
    }

    /// Carriers hand out an ID and a secret; the others a single key.
    var paired: Bool { self == .fedex || self == .ups || self == .usps }

    var signup: (label: String, url: URL) {
        switch self {
        case .fedex: ("developer.fedex.com", URL(string: "https://developer.fedex.com")!)
        case .ups: ("developer.ups.com", URL(string: "https://developer.ups.com")!)
        case .usps: ("developers.usps.com", URL(string: "https://developers.usps.com")!)
        case .seventeenTrack: ("api.17track.net", URL(string: "https://api.17track.net")!)
        case .anthropic: ("console.anthropic.com", URL(string: "https://console.anthropic.com")!)
        }
    }
}

enum SetupField: String, Identifiable {
    case ingestAddress = "ingest_address"
    case forwarder
    case ownerName = "owner_name"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .ingestAddress: "Forward to"
        case .forwarder: "Forwarded from"
        case .ownerName: "Your name"
        }
    }

    var placeholder: String {
        switch self {
        case .ingestAddress: "pkg-…@yourdomain.com"
        case .forwarder: "you@gmail.com"
        case .ownerName: "First Last"
        }
    }

    var isEmail: Bool { self != .ownerName }
}

enum SettingEdit: Identifiable {
    case key(KeyService)
    case value(SetupField)
    var id: String {
        switch self {
        case .key(let s): "key." + s.rawValue
        case .value(let f): "value." + f.rawValue
        }
    }
}

// MARK: Rows

/// One key's row: tap to enter or change it, unless it's a Cloudflare secret.
struct KeyRow: View {
    let service: KeyService
    let state: ServerSettings.Key
    let edit: () -> Void

    var body: some View {
        let row = HStack {
            VStack(alignment: .leading, spacing: 1) {
                Text(service.name)
                Text(service.detail).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            if state.error != nil {
                Label("Enter again", systemImage: "exclamationmark.circle.fill").foregroundStyle(.orange)
            } else if state.shared {
                Label("Shared", systemImage: "person.2.fill").foregroundStyle(.green)
            } else {
                Label(state.isSet ? "Set" : "Not set", systemImage: state.isSet ? "checkmark.circle.fill" : "minus.circle")
                    .foregroundStyle(state.isSet ? .green : .secondary)
            }
        }
        .contentShape(Rectangle())
        .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }

        if state.onServer {
            row.help("Set on the server as a Cloudflare secret")
        } else {
            Button(action: edit) { row }
                .buttonStyle(.plain)
        }
    }
}

/// A setup value's row: tap to change it, unless it's set on the server.
struct SetupRow<Trailing: View>: View {
    let field: SetupField
    let state: ServerSettings.Value
    let edit: () -> Void
    @ViewBuilder var trailing: Trailing

    var body: some View {
        let row = LabeledContent(field.label) {
            HStack(spacing: 8) {
                if let v = state.value {
                    Text(v).textSelection(.enabled)
                } else {
                    Text("Not set").foregroundStyle(.secondary)
                }
                trailing
            }
        }
        .contentShape(Rectangle())
        if state.locked {
            row
        } else {
            Button(action: edit) { row }
                .buttonStyle(.plain)
        }
    }
}

// MARK: Editing

struct SettingEditor: View {
    let edit: SettingEdit
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var first = ""
    @State private var second = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                switch edit {
                case .key(let s): keyFields(s)
                case .value(let f): valueField(f)
                }
            }
            .formStyle(.grouped)
            .navigationTitle(title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if busy {
                        ProgressView().controlSize(.small)
                    } else {
                        Button("Save") { save() }.disabled(!canSave)
                    }
                }
            }
            .onAppear(perform: fill)
            .disabled(busy)
        }
        #if os(macOS)
        .frame(width: 420, height: 300)
        #else
        .presentationDetents([.medium])
        #endif
    }

    private var title: String {
        switch edit {
        case .key(let s): s.name
        case .value(let f): f.label
        }
    }

    @ViewBuilder
    private func keyFields(_ s: KeyService) -> some View {
        let state = model.settings?.key(s)
        Section {
            if s.paired {
                TextField("Client ID", text: $first, prompt: Text(state?.own == true ? state?.hint.map { "Saved: …\($0)" } ?? "Client ID" : "Client ID"))
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
                SecureField("Client secret", text: $second, prompt: Text(state?.own == true ? "Saved" : "Client secret"))
            } else {
                SecureField("API key", text: $first, prompt: Text(state?.own == true ? "Saved" : "API key"))
            }
        } footer: {
            if let error {
                Text(error).foregroundStyle(.red)
            } else if let e = state?.error {
                Text(e).foregroundStyle(.orange)
            } else if state?.shared == true {
                Text("Using a shared key. Enter your own to use it instead.")
            } else {
                Link("Get keys at \(s.signup.label)", destination: s.signup.url)
            }
        }
        if state?.own == true || state?.error != nil {
            Section {
                Button("Remove \(s.name) key", role: .destructive) { remove(s) }
            }
        }
    }

    @ViewBuilder
    private func valueField(_ f: SetupField) -> some View {
        Section {
            TextField(f.label, text: $first, prompt: Text(f.placeholder))
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(f.isEmail ? .never : .words)
                .keyboardType(f.isEmail ? .emailAddress : .default)
                #endif
                .onSubmit(save)
        } footer: {
            if let error { Text(error).foregroundStyle(.red) }
        }
    }

    private func fill() {
        if case .value(let f) = edit { first = model.settings?.value(f).value ?? "" }
    }

    private var canSave: Bool {
        switch edit {
        case .key(let s):
            let a = first.trimmingCharacters(in: .whitespaces), b = second.trimmingCharacters(in: .whitespaces)
            return s.paired ? !a.isEmpty && !b.isEmpty : !a.isEmpty
        case .value(let f):
            return first.trimmingCharacters(in: .whitespaces) != (model.settings?.value(f).value ?? "")
        }
    }

    private func save() {
        guard canSave else { return }
        let body: [String: Any]
        switch edit {
        case .key(let s):
            body = [s.rawValue: s.paired ? ["client_id": first, "client_secret": second] : ["key": first]]
        case .value(let f):
            body = [f.rawValue: first]
        }
        run(body)
    }

    private func remove(_ s: KeyService) {
        run([s.rawValue: NSNull()])
    }

    private func run(_ body: [String: Any]) {
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                try await model.saveSettings(body)
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
