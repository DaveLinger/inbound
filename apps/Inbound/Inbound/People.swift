import SwiftUI

/// `GET /api/me`.
struct Me: Decodable {
    var id: Int
    var name: String
    var isOwner: Bool
    var ingestAddress: String?
}

/// Someone on the server, as its owner sees them (`GET /api/users`).
struct Person: Decodable, Identifiable, Hashable {
    var id: Int
    var name: String
    var isOwner: Bool
    var ingestAddress: String?
    var disabledAt: String?
    var deleteAfter: String?
    var lastSeenAt: String?
    var signsInWithApple: Bool
    var hasPassword: Bool
    var packages: Int
    var monthUsd: Double
}

/// One signed-in device (`GET /api/auth/sessions`).
struct SignIn: Decodable, Identifiable {
    var id: String
    var label: String?
    var createdAt: String
    var lastUsedAt: String?
    var current: Bool
}

extension AppModel {
    func loadPeople() async {
        guard let c = try? serverAPI() else { return }
        if let list: [Person] = try? await c.get("/api/users") { people = list }
    }

    func addPerson(name: String) async throws -> Person {
        struct Body: Encodable { var name: String }
        let p: Person = try await serverAPI().send("POST", "/api/users", json: Body(name: name))
        await loadPeople()
        return p
    }

    func renamePerson(_ id: Int, name: String) async throws {
        struct Body: Encodable { var name: String }
        let _: Person = try await serverAPI().send("PATCH", "/api/users/\(id)", json: Body(name: name))
        await loadPeople()
    }

    struct Invite: Decodable { var link: URL; var expiresAt: String }
    func invite(_ id: Int) async throws -> Invite {
        try JSONDecoder.api.decode(Invite.self, from: try await serverAPI().send("POST", "/api/users/\(id)/invite"))
    }

    /// A new password for them, shown once; `on: false` takes it away.
    func setPassword(_ id: Int, on: Bool) async throws -> String? {
        struct Body: Encodable { var on: Bool }
        struct Reply: Decodable { var password: String? }
        let r: Reply = try await serverAPI().send("POST", "/api/users/\(id)/password", json: Body(on: on))
        await loadPeople()
        return r.password
    }

    func removePerson(_ id: Int) async throws {
        try await serverAPI().send("POST", "/api/users/\(id)/remove")
        await loadPeople()
    }

    func restorePerson(_ id: Int) async throws {
        try await serverAPI().send("POST", "/api/users/\(id)/restore")
        await loadPeople()
    }

    func signIns() async throws -> [SignIn] {
        try await serverAPI().get("/api/auth/sessions")
    }

    func endSignIn(_ id: String) async throws {
        try await serverAPI().send("DELETE", "/api/auth/sessions/\(id)")
    }
}

// MARK: People (the owner's)

/// Settings → People: who else uses this server.
struct PeopleView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var newName = ""
    @State private var adding = false
    @State private var error: String?
    @State private var path: [Person] = []

    private var others: [Person] { model.people.filter { !$0.isOwner } }

    var body: some View {
        NavigationStack(path: $path) {
            Form {
                if !others.isEmpty {
                    Section {
                        ForEach(others) { p in
                            NavigationLink(value: p) { PersonRow(person: p) }
                        }
                    }
                }
                Section {
                    TextField("Name", text: $newName)
                        .onSubmit(add)
                    Button(adding ? "Adding…" : "Add") { add() }
                        .disabled(newName.trimmingCharacters(in: .whitespaces).isEmpty || adding)
                } header: {
                    Text("Add someone")
                } footer: {
                    if let error { Text(error).foregroundStyle(.red) }
                }
            }
            .formStyle(.grouped)
            .navigationTitle("People")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .navigationDestination(for: Person.self) { PersonView(id: $0.id) }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .task { await model.loadPeople() }
        }
        #if os(macOS)
        .frame(width: 460, height: 480)
        #endif
    }

    private func add() {
        let name = newName.trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty else { return }
        adding = true
        error = nil
        Task {
            defer { adding = false }
            do {
                let p = try await model.addPerson(name: name)
                newName = ""
                path.append(p)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

struct PersonRow: View {
    let person: Person

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(person.name)
            Text(detail).font(.caption).foregroundStyle(person.disabledAt == nil ? Color.secondary : Color.orange)
        }
    }

    private var detail: String {
        if let d = Fmt.instant(person.deleteAfter) { return "Removed · deleted " + d.formatted(.relative(presentation: .named)) }
        if !person.signsInWithApple && !person.hasPassword { return "Hasn't joined" }
        let n = person.packages == 1 ? "1 package" : "\(person.packages) packages"
        if let seen = Fmt.instant(person.lastSeenAt) { return n + " · seen " + seen.formatted(.relative(presentation: .named)) }
        return n
    }
}

/// One person: their address, how they sign in, and removing them.
struct PersonView: View {
    let id: Int
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var invite: AppModel.Invite?
    @State private var password: String?
    @State private var busy = false
    @State private var error: String?
    @State private var confirmRemove = false

    private var person: Person? { model.people.first { $0.id == id } }

    var body: some View {
        Form {
            if let p = person {
                Section {
                    TextField("Name", text: $name)
                        .onSubmit(rename)
                    if let addr = p.ingestAddress {
                        LabeledContent("Forward to") {
                            HStack(spacing: 8) {
                                Text(addr).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
                                CopyButton(text: addr, help: "Copy address")
                            }
                        }
                    }
                    LabeledContent("Packages", value: "\(p.packages)")
                    if p.monthUsd >= 0.01 {
                        LabeledContent("Claude this month", value: p.monthUsd.formatted(.currency(code: "USD")))
                    }
                }
                if p.disabledAt == nil {
                    Section {
                        if let invite {
                            ShareLink(item: invite.link, message: Text("Join my Inbound server")) {
                                Label("Share invite", systemImage: "square.and.arrow.up")
                            }
                            if let d = Fmt.instant(invite.expiresAt) {
                                LabeledContent("Expires", value: d.formatted(date: .abbreviated, time: .omitted))
                            }
                        } else {
                            Button(p.signsInWithApple ? "New invite" : "Invite") { makeInvite(p) }
                        }
                    } header: {
                        Text("Sign in with Apple")
                    } footer: {
                        if p.signsInWithApple && invite == nil { Text("Joined. A new invite moves them to another Apple Account.") }
                    }
                    Section {
                        if let password {
                            LabeledContent("Password") {
                                HStack(spacing: 8) {
                                    Text(password).font(.body.monospaced()).textSelection(.enabled)
                                    CopyButton(text: password, help: "Copy password")
                                }
                            }
                        }
                        Button(p.hasPassword ? "New password" : "Make a password") { makePassword(p, on: true) }
                        if p.hasPassword {
                            Button("Remove password", role: .destructive) { makePassword(p, on: false) }
                        }
                    } header: {
                        Text("Password")
                    } footer: {
                        if password != nil { Text("Shown once. Any username works with it.") }
                    }
                    Section {
                        Button("Remove \(p.name)", role: .destructive) { confirmRemove = true }
                    }
                } else {
                    Section {
                        if let d = Fmt.instant(p.deleteAfter) {
                            LabeledContent("Deleted", value: d.formatted(date: .abbreviated, time: .omitted))
                        }
                        Button("Restore \(p.name)") { run { try await model.restorePerson(p.id) } }
                    } header: {
                        Text("Removed")
                    }
                }
                if let error {
                    Section { Text(error).foregroundStyle(.red) }
                }
            }
        }
        .formStyle(.grouped)
        .navigationTitle(person?.name ?? "")
        .disabled(busy)
        .onAppear { name = person?.name ?? "" }
        .confirmationDialog("Remove \(person?.name ?? "")?", isPresented: $confirmRemove, titleVisibility: .visible) {
            Button("Remove", role: .destructive) { run { try await model.removePerson(id) } }
        } message: {
            Text("They're signed out now. Their packages are deleted in 30 days unless you restore them.")
        }
    }

    private func rename() {
        let n = name.trimmingCharacters(in: .whitespaces)
        guard !n.isEmpty, n != person?.name else { return }
        run { try await model.renamePerson(id, name: n) }
    }

    private func makeInvite(_ p: Person) {
        run { invite = try await model.invite(p.id) }
    }

    private func makePassword(_ p: Person, on: Bool) {
        run { password = try await model.setPassword(p.id, on: on) }
    }

    private func run(_ work: @escaping () async throws -> Void) {
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do { try await work() } catch { self.error = error.localizedDescription }
        }
    }
}

// MARK: Signed-in devices

struct SignInsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var list: [SignIn]?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                if let list {
                    ForEach(list) { s in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(s.label ?? "Device") + Text(s.current ? " · This device" : "").foregroundStyle(.secondary)
                                if let used = Fmt.instant(s.lastUsedAt ?? s.createdAt) {
                                    Text("Used " + used.formatted(.relative(presentation: .named)))
                                        .font(.caption).foregroundStyle(.secondary)
                                }
                            }
                            Spacer()
                            if !s.current {
                                Button("Sign out", role: .destructive) { end(s) }
                                    .buttonStyle(.borderless)
                            }
                        }
                    }
                } else if error == nil {
                    ProgressView().frame(maxWidth: .infinity)
                }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .formStyle(.grouped)
            .navigationTitle("Signed-in devices")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .task { await load() }
        }
        #if os(macOS)
        .frame(width: 420, height: 360)
        #endif
    }

    private func load() async {
        do { list = try await model.signIns() } catch { self.error = error.localizedDescription }
    }

    private func end(_ s: SignIn) {
        Task {
            do { try await model.endSignIn(s.id); await load() } catch { self.error = error.localizedDescription }
        }
    }
}
