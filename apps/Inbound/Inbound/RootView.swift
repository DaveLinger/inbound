import SwiftUI

struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(AmazonChecker.self) private var amazon
    @Environment(CarrierWebChecker.self) private var web
    @Environment(\.scenePhase) private var phase

    var body: some View {
        Group {
            if model.isConfigured && !model.cantReach {
                MainTabs()
            } else {
                SignInView()
            }
        }
        // The hidden browser that reads Amazon pages lives in the window, out of sight.
        .background(alignment: .topLeading) { AmazonReaderHost(reader: amazon.reader).frame(width: 1, height: 1).allowsHitTesting(false) }
        #if os(iOS)
        .background(alignment: .topLeading) { CarrierWebReaderHost(reader: web.reader).frame(width: 1, height: 1).allowsHitTesting(false) }
        #endif
        // Fresh on launch, on coming back to the app, and every five minutes while it's open.
        // Amazon pages are read at most every 30 minutes (AmazonChecker.minGap).
        .task(id: model.isConfigured) {
            Push.shared.start(model)
            guard model.isConfigured else { return }
            await model.load()
            await model.loadMe()
            #if os(macOS)
            // Amazon orders and carrier pages keep being checked after the window closes.
            amazon.startLoop(model)
            web.startLoop(model)
            #else
            await amazon.runIfDue(model)
            await ClipboardCheck.run(model)
            await web.runIfDue(model)
            #endif
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(300))
                await model.load()
                #if os(iOS)
                await amazon.runIfDue(model)
                await web.runIfDue(model)
                #endif
            }
        }
        // A widget tap: inbound://package/<id>. An invite: inbound://join?server=…&code=…
        .onOpenURL { url in
            guard url.scheme == "inbound" else { return }
            if url.host() == "package" { model.openPackage = url.lastPathComponent }
            if url.host() == "join", let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
               let server = items.first(where: { $0.name == "server" })?.value, let code = items.first(where: { $0.name == "code" })?.value {
                model.pendingJoin = .init(server: server.trimmingCharacters(in: CharacterSet(charactersIn: "/")), code: code)
            }
        }
        .sheet(item: Binding(get: { model.pendingJoin }, set: { model.pendingJoin = $0 })) { JoinView(join: $0) }
        .onChange(of: phase) { _, now in
            if now == .active, model.isConfigured {
                Task {
                    await model.load()
                    #if os(iOS)
                    await ClipboardCheck.run(model)
                    #endif
                    await amazon.runIfDue(model)
                    #if os(iOS)
                    await web.runIfDue(model)
                    #endif
                }
            }
            #if os(iOS)
            if now == .background, model.isConfigured { BackgroundRefresh.schedule() }
            #endif
        }
    }
}

struct MainTabs: View {
    @Environment(AppModel.self) private var model
    @AppStorage("developerMode") private var developerMode = false
    @AppStorage(MainTabs.separateKey) private var separate = false
    @State private var tab = "packages"

    /// The setting: incoming and outgoing as two tabs instead of one Packages list.
    static let separateKey = "separateLists"

    /// Which list tab shows a package: "outgoing" for an outgoing one when the lists are separate.
    static func tab(for id: String, model: AppModel, separate: Bool) -> String {
        separate && model.active.first(where: { $0.id == id })?.direction == "outbound" ? "outgoing" : "packages"
    }

    var body: some View {
        #if os(macOS)
        MacRoot()
        #else
        tabs
        #endif
    }

    private var tabs: some View {
        TabView(selection: $tab) {
            if separate {
                Tab("Incoming", systemImage: "shippingbox", value: "packages") { PackagesScreen(direction: "inbound") }
                Tab("Outgoing", systemImage: "paperplane", value: "outgoing") { PackagesScreen(direction: "outbound") }
            } else {
                Tab("Packages", systemImage: "shippingbox", value: "packages") { PackagesScreen() }
            }
            Tab("Archive", systemImage: "archivebox", value: "archive") { ArchiveScreen() }
            if developerMode {
                Tab("Debug", systemImage: "ladybug", value: "debug") { DebugScreen() }
            }
            #if os(iOS)
            Tab("Settings", systemImage: "gearshape", value: "settings") {
                NavigationStack { SettingsView().screenTitle("Settings") }
            }
            #endif
        }
        .tabViewStyle(.sidebarAdaptable)
        .onChange(of: model.openPackage) { _, id in if let id { tab = Self.tab(for: id, model: model, separate: separate) } }
        .onChange(of: model.showingAdd) { if model.showingAdd && tab == "outgoing" { tab = "packages" } }
        .onChange(of: separate) { if !separate && tab == "outgoing" { tab = "packages" } }
        #if os(iOS)
        .onChange(of: model.jumpToForwarding) { if model.jumpToForwarding { tab = "settings" } }
        .alert("Add the tracking number you copied?", isPresented: Binding(get: { model.clipboardOffer != nil }, set: { if !$0 { model.clipboardOffer = nil } })) {
            Button("Add") {
                tab = "packages"
                Task { await ClipboardCheck.add(model) }
            }
            Button("Not Now", role: .cancel) {}
        }
        #endif
    }
}

#if os(macOS)
/// The Mac window: sections on the left, the list in the middle, the package on the right. One
/// split view for all three; a tab view's sidebar around per-tab split views fights over the space.
struct MacRoot: View {
    enum Pane: String, Hashable { case packages, outgoing, archive, debug }

    @Environment(AppModel.self) private var model
    @AppStorage("developerMode") private var developerMode = false
    @AppStorage(MainTabs.separateKey) private var separate = false
    @State private var outgoingSelection: String?
    @SceneStorage("section") private var section: Pane = .packages
    @State private var packageSelection: String?
    @State private var archiveSelection: String?
    @State private var emailSelection: String?
    @State private var columns: NavigationSplitViewVisibility = .all

    var body: some View {
        @Bindable var model = model
        NavigationSplitView(columnVisibility: $columns) {
            List(selection: Binding<Pane?>(get: { section }, set: { if let p = $0 { section = p } })) {
                if separate {
                    Label("Incoming", systemImage: "shippingbox").tag(Pane.packages)
                    Label("Outgoing", systemImage: "paperplane").tag(Pane.outgoing)
                } else {
                    Label("Packages", systemImage: "shippingbox").tag(Pane.packages)
                }
                Label("Archive", systemImage: "archivebox").tag(Pane.archive)
                if developerMode {
                    Label("Debug", systemImage: "ladybug").tag(Pane.debug)
                }
            }
            .navigationSplitViewColumnWidth(min: 160, ideal: 180, max: 240)
            // The system's round sidebar button, swapped for a square one like the others.
            .toolbar(removing: .sidebarToggle)
            .safeAreaInset(edge: .top, spacing: 0) {
                Wordmark(size: 20)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 14)
                    .padding(.bottom, 8)
            }
        } content: {
            switch section {
            case .packages: PackagesList(selection: $packageSelection, direction: separate ? "inbound" : nil)
            case .outgoing: PackagesList(selection: $outgoingSelection, direction: "outbound")
            case .archive: ArchiveList(selection: $archiveSelection)
            case .debug: DebugList(selection: $emailSelection)
            }
        } detail: {
            switch section {
            case .packages: SelectedPackage(id: packageSelection, emptySymbol: "shippingbox")
            case .outgoing: SelectedPackage(id: outgoingSelection, emptySymbol: "paperplane")
            case .archive: SelectedPackage(id: archiveSelection, emptySymbol: "archivebox")
            case .debug: SelectedEmail(id: emailSelection)
            }
        }
        // The square sidebar button sits with each column's title (see MacTitle), so the two
        // always appear in the same order.
        .environment(\.sidebarHidden, columns != .all)
        .environment(\.toggleSidebar, { withAnimation { columns = columns == .all ? .doubleColumn : .all } })
        .onChange(of: developerMode) { if !developerMode && section == .debug { section = .packages } }
        .onChange(of: separate) { if !separate && section == .outgoing { section = .packages } }
        .onChange(of: model.showingAdd) { if model.showingAdd && section != .outgoing { section = .packages } }
        .sheet(isPresented: $model.showingAdd) {
            AddPackageView { created in
                if separate && created.direction == "outbound" {
                    section = .outgoing
                    outgoingSelection = created.id
                } else {
                    section = .packages
                    packageSelection = created.id
                }
            }
        }
    }
}
#endif

struct SignInView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(spacing: 20) {
            Wordmark(size: 34)
            if model.isConfigured, model.cantReach {
                Label("Couldn't reach \(model.serverURL): \(model.lastError ?? "")", systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(.orange)
                    .multilineTextAlignment(.center)
                Button("Try again") { Task { await model.load() } }
                    .disabled(model.loading)
            } else {
                Text("Sign in to your Inbound server to see your packages.")
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            SettingsView(full: false)
                .frame(maxWidth: 420)
        }
        .padding()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct SettingsView: View {
    /// false on the sign-in screen: just the server address and password.
    var full = true
    @Environment(AppModel.self) private var model
    @Environment(AmazonChecker.self) private var amazon
    @AppStorage("developerMode") private var developerMode = false
    @AppStorage("forceOldRoutes") private var forceOldRoutes = false
    @AppStorage(Tint.carrierColorsKey) private var carrierColors = true
    @AppStorage(MainTabs.separateKey) private var separateLists = false
    @State private var amazonSignIn = false
    @State private var editingSetting: SettingEdit?
    @State private var server = ""
    @State private var password = ""
    @State private var busy = false
    @State private var error: String?
    @State private var appleError: String?
    @State private var saved = false
    @State private var showPeople = false
    @State private var showSignIns = false

    /// Signed in with Apple: there's no password to show or change.
    private var tokenAccount: Bool { full && model.isConfigured && !model.cantReach && model.signedInWithToken }
    private var isOwner: Bool { model.me?.isOwner ?? true }

    var body: some View {
        ScrollViewReader { proxy in
            form
                .onAppear { jump(proxy) }
                .onChange(of: model.jumpToForwarding) { jump(proxy) }
                .onChange(of: model.settings != nil) { jump(proxy) }
        }
    }

    /// The empty list's "Show my forwarding address": scroll to it once it has loaded.
    private func jump(_ proxy: ScrollViewProxy) {
        guard full, model.jumpToForwarding, model.settings != nil || model.status?.ingestAddress != nil else { return }
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(300))
            withAnimation { proxy.scrollTo("shipping", anchor: .top) }
            model.jumpToForwarding = false
        }
    }

    private var form: some View {
        Form {
            // The sign-in screen: two ways in. Someone invited to a server signs in with Apple;
            // someone running their own server enters its address and password.
            if !full {
                Section {
                    AppleSignInButton(server: server.isEmpty ? AppModel.defaultServer : server, code: nil) { appleError = $0 }
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                } header: {
                    Text("Invited to someone's server")
                } footer: {
                    if let appleError { Text(appleError).foregroundStyle(.red) }
                }
            }
            if tokenAccount {
                Section("Inbound server") {
                    LabeledContent("Server", value: URL(string: model.serverURL)?.host() ?? model.serverURL)
                    if let me = model.me { LabeledContent("Signed in as", value: me.name) }
                    Button("Signed-in devices") { showSignIns = true }
                    Button("Sign out", role: .destructive) { model.signOut() }
                }
            } else {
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
                FieldRow("Password") {
                    // "Saved" only once that password has worked; a leftover that never connected isn't worth mentioning.
                    SecureField("Password", text: $password, prompt: Text(model.hasPassword && !model.cantReach ? "Saved" : "Password"))
                        .textContentType(.password)
                        .onSubmit(connect)
                }
                accountButton
            } header: {
                Text(full ? "Inbound server" : "Running your own server")
            } footer: {
                if let error {
                    Text(error).foregroundStyle(.red)
                } else if saved {
                    Text("Connected.").foregroundStyle(.secondary)
                } else if editing {
                    Text(password.isEmpty ? "Enter the password to connect to this server." : "Connects with the new details and saves them in the Keychain.")
                }
            }
            }
            if full && model.isConfigured {
                if isOwner, let update = model.serverUpdate { ServerUpdateSection(update: update) }
                if model.me?.isOwner == true {
                    Section {
                        Button {
                            showPeople = true
                        } label: {
                            LabeledContent("People") {
                                let n = model.people.filter { !$0.isOwner }.count
                                HStack(spacing: 6) {
                                    Text(n == 0 ? "Just you" : "\(n + 1)")
                                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                                }
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                NotificationSettingsSection()
                shippingSection
                amazonSection
                keySections
                Section {
                    if let pickup = model.settings?.values.pickupIsDelivered {
                        Toggle("Pickup point counts as delivered", isOn: Binding(
                            get: { pickup.value != "0" },
                            set: { on in Task { try? await model.saveSettings(["pickup_is_delivered": on]); await model.load() } }
                        ))
                        .disabled(pickup.locked)
                    }
                    Toggle("Color rows by carrier", isOn: $carrierColors)
                    Toggle("Separate incoming and outgoing lists", isOn: $separateLists)
                }
                #if os(macOS)
                Section { OpenAtLoginToggle() }
                #endif
                Section {
                    Toggle("Developer mode", isOn: $developerMode)
                    if developerMode {
                        Toggle("Use old page routes", isOn: $forceOldRoutes)
                    }
                }
            }
        }
        .formStyle(.grouped)
        #if os(iOS)
        .scrollDismissesKeyboard(.interactively)
        #endif
        .onAppear { if server.isEmpty { server = model.serverURL } }
        .onChange(of: password) { if !password.isEmpty { saved = false; error = nil } }
        .task(id: model.isConfigured) {
            if full && model.isConfigured {
                await amazon.refreshSession()
                async let s: () = model.loadSettings()
                await model.loadStatus()
                await s
            }
        }
        .sheet(item: $editingSetting) { SettingEditor(edit: $0) }
        .sheet(isPresented: $showPeople) { PeopleView() }
        .sheet(isPresented: $showSignIns) { SignInsView() }
        .sheet(isPresented: $amazonSignIn) {
            AmazonSignInView { ok in
                if ok { Task { await amazon.signedIn(model) } }
            }
        }
    }

    /// Amazon's own sign-in, inside the app. The checks need it; the password never leaves Amazon's page.
    @ViewBuilder
    private var amazonSection: some View {
        Section {
            LabeledContent("Status") {
                Text(amazonStatus.text).foregroundStyle(amazonStatus.warn ? .orange : .secondary)
            }
            if amazon.hasSession {
                Button {
                    Task { await amazon.run(model) }
                } label: {
                    HStack {
                        Text(amazon.running ? (amazon.progress ?? "Checking…") : "Check Amazon now")
                        if amazon.running { Spacer(); ProgressView().controlSize(.small) }
                    }
                }
                .disabled(amazon.running)
            }
            Button(amazon.hasSession && !amazonStatus.warn ? "Sign in again…" : "Sign in to Amazon…") { amazonSignIn = true }
            if amazon.hasSession {
                Button("Sign out of Amazon", role: .destructive) { Task { await amazon.signOut(model) } }
            }
        } header: {
            Text("Amazon")
        }
    }

    private var amazonStatus: (text: String, warn: Bool) {
        if !amazon.hasSession { return ("Not signed in", false) }
        switch model.status?.amazon?.value {
        case "signed_out": return ("Amazon asked you to sign in again", true)
        case "challenge": return ("Amazon showed a robot check. Sign in again to clear it.", true)
        default:
            if let last = amazon.lastRun { return ("Signed in · checked " + last.formatted(.relative(presentation: .named)), false) }
            return ("Signed in", false)
        }
    }

    @ViewBuilder
    private var shippingSection: some View {
        if let set = model.settings {
            Section {
                SetupRow(field: .ingestAddress, state: set.values.ingestAddress, edit: { editingSetting = .value(.ingestAddress) }) {
                    if let addr = set.values.ingestAddress.value { CopyButton(text: addr, help: "Copy address") }
                }
                SetupRow(field: .forwarder, state: set.values.forwarder, edit: { editingSetting = .value(.forwarder) }) { EmptyView() }
                SetupRow(field: .ownerName, state: set.values.ownerName, edit: { editingSetting = .value(.ownerName) }) { EmptyView() }
                if let gmail = set.gmailConfirmation {
                    if let code = gmail.code {
                        LabeledContent("Gmail code") {
                            HStack(spacing: 8) {
                                Text(code).font(.body.monospaced()).textSelection(.enabled)
                                CopyButton(text: code, help: "Copy code")
                            }
                        }
                    }
                    if let link = gmail.link.flatMap(URL.init(string:)) {
                        Link("Confirm forwarding in Gmail", destination: link)
                    }
                }
            } header: {
                Text("Shipping emails")
            } footer: {
                if set.gmailConfirmation != nil {
                    Text("Gmail sent this to confirm forwarding to your address. Enter the code in Gmail, or tap Confirm.")
                }
            }
            .id("shipping")
        } else if let addr = model.status?.ingestAddress {
            // An older server: what it has, read-only.
            Section {
                LabeledContent("Forward to") {
                    HStack(spacing: 8) {
                        Text(addr).textSelection(.enabled)
                        CopyButton(text: addr, help: "Copy address")
                    }
                }
            } header: {
                Text("Shipping emails")
            }
            .id("shipping")
        }
    }

    @ViewBuilder
    private var keySections: some View {
        if let set = model.settings {
            Section("Server keys") {
                ForEach(KeyService.allCases) { s in
                    KeyRow(service: s, state: set.key(s)) { editingSetting = .key(s) }
                }
            }
            // The owner decides which of their keys everyone else on the server uses.
            if set.shared != nil, model.people.contains(where: { !$0.isOwner }) {
                let mine = KeyService.allCases.filter { set.key($0).isSet }
                if !mine.isEmpty {
                    Section("Share with people") {
                        ForEach(mine) { s in
                            Toggle(s.name, isOn: Binding(
                                get: { set.isShared(s) },
                                set: { on in Task { try? await model.saveSettings(["share": [s.rawValue: on]]) } }
                            ))
                        }
                    }
                }
            }
        } else if let st = model.status {
            Section("Server keys") {
                LegacyKeyRow(name: "FedEx", detail: "Tracking", set: st.keys.fedex)
                LegacyKeyRow(name: "UPS", detail: "Tracking", set: st.keys.ups)
                LegacyKeyRow(name: "USPS", detail: "Tracking", set: st.keys.usps)
                LegacyKeyRow(name: "17TRACK", detail: "Backup tracking", set: st.keys.seventeenTrack)
                LegacyKeyRow(name: "Anthropic", detail: "Reads shipping emails", set: st.keys.anthropic)
            }
        } else {
            Section("Server") { ProgressView().frame(maxWidth: .infinity) }
        }
    }

    /// Typed a new password, or changed the server address.
    private var editing: Bool {
        !password.isEmpty || (model.hasPassword && server.trimmingCharacters(in: .whitespaces) != model.serverURL)
    }

    /// One account action under the fields: Save and connect until connected or while editing,
    /// Sign out otherwise.
    @ViewBuilder
    private var accountButton: some View {
        if busy {
            HStack { Text("Connecting…").foregroundStyle(.secondary); Spacer(); ProgressView().controlSize(.small) }
        } else if !model.hasPassword || editing || model.cantReach {
            Button("Save and connect", action: connect).disabled(password.isEmpty)
        } else {
            Button("Sign out", role: .destructive) { model.signOut() }
        }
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

/// The connected server is older than the newest Inbound, or than this app needs.
struct ServerUpdateSection: View {
    let update: AppModel.ServerUpdate
    static let guide = URL(string: "https://github.com/DaveLinger/inbound/blob/main/docs/deploy.md#updating-your-server")!

    var body: some View {
        Section {
            Link(destination: Self.guide) {
                Label(update == .required ? "Update your server" : "Server update available",
                      systemImage: update == .required ? "exclamationmark.triangle.fill" : "arrow.down.circle")
            }
        } footer: {
            Text(update == .required ? "This version of the app needs a newer server." : "Your server is behind the latest Inbound.")
        }
    }
}

/// Key status from a server too old to take keys from the app.
struct LegacyKeyRow: View {
    let name: String
    let detail: String
    let set: Bool

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 1) {
                Text(name)
                Text(detail).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            Label(set ? "Set" : "Not set", systemImage: set ? "checkmark.circle.fill" : "minus.circle")
                .foregroundStyle(set ? .green : .secondary)
        }
        .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }
    }
}

/// A form row with its label always visible: on iPhone a bare text field shows only its
/// placeholder, which disappears once there's a value. The Mac's grouped form labels fields itself.
struct FieldRow<Content: View>: View {
    let label: String
    @ViewBuilder var content: Content
    init(_ label: String, @ViewBuilder content: () -> Content) {
        self.label = label
        self.content = content()
    }

    var body: some View {
        #if os(iOS)
        HStack(spacing: 12) {
            Text(label).frame(width: 84, alignment: .leading)
            content
        }
        #else
        content
        #endif
    }
}

/// Copies, then shows a checkmark for a moment so you know it worked.
struct CopyButton: View {
    let text: String
    var help = "Copy"
    @State private var copied = false

    var body: some View {
        Button {
            Pasteboard.copy(text)
            withAnimation { copied = true }
            Task {
                try? await Task.sleep(for: .seconds(1.5))
                withAnimation { copied = false }
            }
        } label: {
            Image(systemName: copied ? "checkmark" : "doc.on.doc")
                .contentTransition(.symbolEffect(.replace))
                .frame(width: 24, height: 24)
                .foregroundStyle(copied ? AnyShapeStyle(.green) : AnyShapeStyle(.tint))
        }
        .buttonStyle(.borderless)
        .sensoryFeedback(.success, trigger: copied) { _, now in now }
        .help(help)
        .accessibilityLabel(copied ? "Copied" : help)
    }
}
