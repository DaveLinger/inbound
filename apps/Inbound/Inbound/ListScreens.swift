import SwiftUI

/// iPhone and iPad: the package list beside its detail. The Mac puts the same list in the middle
/// column of MacRoot instead.
/// The package list. With separate lists on, there's one for "inbound" and one for "outbound".
struct PackagesScreen: View {
    var direction: String? = nil
    @Environment(AppModel.self) private var model
    @State private var selection: String?

    var body: some View {
        @Bindable var model = model
        let list = ListAndDetail(selection: $selection, emptySymbol: direction == "outbound" ? "paperplane" : "shippingbox") {
            PackagesList(selection: $selection, direction: direction)
        }
        .onChange(of: model.openPackage, initial: true) { _, id in
            guard let id, MainTabs.tab(for: id, model: model, separate: direction != nil) == (direction == "outbound" ? "outgoing" : "packages") else { return }
            selection = id
            model.openPackage = nil
        }
        // One Add sheet: the outgoing list leaves it to the main one, which opens wherever the new package belongs.
        if direction == "outbound" {
            list
        } else {
            list.sheet(isPresented: $model.showingAdd) {
                AddPackageView { created in
                    if direction == nil || created.direction == direction { selection = created.id } else { model.openPackage = created.id }
                }
            }
        }
    }
}

struct PackagesList: View {
    @Environment(AppModel.self) private var model
    @Binding var selection: String?
    /// Set when incoming and outgoing are separate lists: this one shows only that direction.
    var direction: String? = nil
    @State private var choice = "all"

    private var filter: String { direction ?? choice }

    private var rows: [Shipment] {
        filter == "all" ? model.active : model.active.filter { $0.direction == filter }
    }

    private var title: String {
        switch filter {
        case "inbound": "Incoming"
        case "outbound": "Outgoing"
        default: "Packages"
        }
    }

    var body: some View {
        List(selection: $selection) {
                ForEach(rows) { s in
                    PackageRow(s: s, tagsOutgoing: filter != "outbound")
                        .tag(s.id)
                        .listRowBackground(RowBackground(s: s, selected: selection == s.id))
                        .listRowInsets(EdgeInsets())
                        .listRowSeparatorTint(.primary.opacity(0.08))
                        .packageActions(s, model: model)
                }
            }
            .listStyle(.plain)
            .overlay {
                if rows.isEmpty && model.lastLoaded != nil {
                    if filter == "outbound" {
                        ContentUnavailableView("Nothing going out", systemImage: "paperplane",
                                               description: Text("Labels you buy and packages you send show up here."))
                    } else {
                        ContentUnavailableView {
                            Label("Nothing on the way", systemImage: "shippingbox")
                        } description: {
                            Text("Set up an email filter that forwards your order and shipping emails to your Inbound address, and they'll show up here.")
                        } actions: {
                            ForwardingAddressButton()
                        }
                    }
                }
            }
            .safeAreaInset(edge: .bottom) { ErrorBanner() }
            .refreshable { await model.load() }
            .screenTitle(title)
            .navigationSplitViewColumnWidth(min: 300, ideal: 380, max: 480)
            .toolbar {
                if direction == nil {
                SquareToolbarItem {
                    Menu {
                        Picker("Show", selection: $choice) {
                            Text("All").tag("all")
                            Text("Incoming").tag("inbound")
                            Text("Outgoing").tag("outbound")
                        }
                    } label: {
                        Label("Filter", systemImage: filter == "all" ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
                    }
                }
                }
                SquareToolbarItem(placement: .primaryAction) {
                    Button { model.showingAdd = true } label: { Label("Add Package", systemImage: "plus") }
                }
            }
    }
}

/// iPhone and iPad: a package list and the picked package. On a phone a plain push stack, which
/// builds a new package view each time: the split view's collapsed form kept showing the first
/// package view it made, frozen, so later packages never showed their history.
struct ListAndDetail<List: View>: View {
    @Binding var selection: String?
    let emptySymbol: String
    @ViewBuilder var list: List
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var size
    #endif

    var body: some View {
        #if os(iOS)
        if size == .compact {
            NavigationStack {
                list.navigationDestination(item: $selection) { id in PackageDetail(id: id) }
            }
        } else {
            split
        }
        #else
        split
        #endif
    }

    private var split: some View {
        NavigationSplitView {
            list
        } detail: {
            SelectedPackage(id: selection, emptySymbol: emptySymbol)
        }
        .navigationSplitViewStyle(.balanced)
    }
}

/// The detail column: the selected package, or a placeholder.
struct SelectedPackage: View {
    let id: String?
    let emptySymbol: String

    var body: some View {
        if let id {
            PackageDetail(id: id)
        } else {
            ContentUnavailableView("No package selected", systemImage: emptySymbol)
                #if os(macOS)
                // The Mac's three-column split gives the detail a leading inset as wide as the sidebar.
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .ignoresSafeArea(.container, edges: .leading)
                #endif
        }
    }
}

struct ArchiveScreen: View {
    @State private var selection: String?

    var body: some View {
        ListAndDetail(selection: $selection, emptySymbol: "archivebox") {
            ArchiveList(selection: $selection)
        }
    }
}

struct ArchiveList: View {
    @Environment(AppModel.self) private var model
    @Binding var selection: String?
    @State private var query = ""

    /// Every word must appear somewhere: name, store, recipient, numbers, carrier or item names.
    private var groups: [(month: String, rows: [Shipment])] {
        let words = query.lowercased().split(separator: " ").map(String.init)
        let hits = model.archived.filter { s in
            guard !words.isEmpty else { return true }
            let hay = [s.title, s.merchant, s.counterparty, s.trackingNumber, s.orderNumber, Carrier.label(s), s.statusText,
                       s.itemList.map(\.name).joined(separator: " ")]
                .compactMap { $0 }.joined(separator: " ").lowercased()
            return words.allSatisfy { hay.contains($0) }
        }
        var out: [(month: String, rows: [Shipment])] = []
        for s in hits {
            let key = Fmt.monthKey(s)
            if out.last?.month == key { out[out.count - 1].rows.append(s) } else { out.append((key, [s])) }
        }
        return out
    }

    var body: some View {
        let groups = groups
        List(selection: $selection) {
                ForEach(groups, id: \.month) { g in
                    Section(g.month) {
                        ForEach(g.rows) { s in
                            PackageRow(s: s)
                                .tag(s.id)
                                .listRowBackground(RowBackground(s: s, selected: selection == s.id))
                                .listRowInsets(EdgeInsets())
                                .packageActions(s, model: model)
                        }
                    }
                }
            }
            .listStyle(.plain)
            #if os(macOS)
            // A toolbar search field turns the list's title near-black on macOS 26, so the Mac's sits
            // at the top of the list instead.
            .safeAreaInset(edge: .top, spacing: 0) {
                SearchBox(text: $query, prompt: "Search \(model.archived.count.formatted()) packages")
            }
            #else
            .searchable(text: $query, prompt: "Search \(model.archived.count.formatted()) packages")
            #endif
            .overlay {
                if !model.archiveLoaded {
                    ProgressView()
                } else if groups.isEmpty {
                    if query.isEmpty {
                        ContentUnavailableView("Nothing archived yet", systemImage: "archivebox")
                    } else {
                        ContentUnavailableView.search(text: query)
                    }
                }
            }
            .refreshable { await model.loadArchive() }
            .screenTitle("Archive", buttons: 0)
            .navigationSplitViewColumnWidth(min: 300, ideal: 380, max: 480)
            .task { if !model.archiveLoaded { await model.loadArchive() } }
    }
}

#if os(macOS)
/// A search field for the top of a list column.
struct SearchBox: View {
    @Binding var text: String
    var prompt: String

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
            TextField(prompt, text: $text).textFieldStyle(.plain)
            if !text.isEmpty {
                Button { text = "" } label: { Label("Clear search", systemImage: "xmark.circle.fill").labelStyle(.iconOnly) }
                    .buttonStyle(.plain).foregroundStyle(.secondary)
                    .help("Clear search")
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(.quaternary.opacity(0.6), in: Capsule())
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.bar)
    }
}
#endif

struct ErrorBanner: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let e = model.lastError {
            Label(e, systemImage: "exclamationmark.triangle.fill")
                .font(.footnote)
                .padding(8)
                .frame(maxWidth: .infinity)
                .background(.red.opacity(0.15))
                .foregroundStyle(.red)
        }
    }
}

extension View {
    /// Swipe actions on iPhone, a right-click menu on the Mac.
    func packageActions(_ s: Shipment, model: AppModel) -> some View {
        self
            .swipeActions(edge: .trailing) {
                if s.archivedAt == nil {
                    Button { Task { await model.archive(s.id) } } label: { Label("Archive", systemImage: "archivebox") }
                        .tint(.indigo)
                }
            }
            .swipeActions(edge: .leading) {
                if !s.isDelivered {
                    Button { Task { await model.markDelivered(s.id) } } label: { Label("Delivered", systemImage: "checkmark") }
                        .tint(.green)
                }
            }
            .contextMenu {
                Button { model.editing = s } label: { Label("Edit", systemImage: "pencil") }
                if !s.isDelivered {
                    Button { Task { await model.markDelivered(s.id) } } label: { Label("Mark Delivered", systemImage: "checkmark") }
                }
                if s.archivedAt == nil {
                    Button { Task { await model.archive(s.id) } } label: { Label("Archive", systemImage: "archivebox") }
                }
                if let n = s.trackingNumber {
                    Button { Pasteboard.copy(n) } label: { Label("Copy Tracking Number", systemImage: "doc.on.doc") }
                }
                if let url = Carrier.trackURL(s) {
                    Link(destination: url) { Label("Open Carrier Page", systemImage: "safari") }
                }
            }
    }
}

enum Pasteboard {
    static func copy(_ s: String) {
        #if os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(s, forType: .string)
        #else
        UIPasteboard.general.string = s
        #endif
    }
}

extension View {
    /// A tab's top-level title. On iPhone it sits large on the same row as the toolbar buttons,
    /// instead of on its own line below them.
    /// `buttons`: how many square toolbar buttons follow the title on the Mac.
    func screenTitle(_ title: String, buttons: Int = 2) -> some View {
        #if os(iOS)
        navigationTitle(title).modifier(PhoneTitle())
        #else
        navigationTitle(title).modifier(MacTitle(title: title, buttons: buttons))
        #endif
    }
}

#if os(iOS)
/// The tab bar already names the tab, so the top shows the app's mark and name instead.
/// `title` stays as the back button's label on pushed screens.
private struct PhoneTitle: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content
                .toolbarTitleDisplayMode(.inline)
                .toolbar(removing: .title)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) { Wordmark(size: 22).fixedSize() }
                        .sharedBackgroundVisibility(.hidden)
                }
        } else {
            content
                .toolbarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .principal) { Wordmark(size: 20) }
                }
        }
    }
}
#endif

#if os(macOS)
extension EnvironmentValues {
    /// The Mac window's sidebar is collapsed, so the list column sits under the window controls.
    @Entry var sidebarHidden = false
    /// Shows or hides the Mac window's sidebar.
    @Entry var toggleSidebar: (() -> Void)? = nil
}

/// The Mac shows no list title (the sidebar names the tab), only the toolbar buttons. The system
/// title is removed; the window still uses `title` for its name in Mission Control and menus.
private struct MacTitle: ViewModifier {
    let title: String
    let buttons: Int
    @Environment(\.sidebarHidden) private var sidebarHidden
    @Environment(\.toggleSidebar) private var toggleSidebar
    @State private var columnWidth: CGFloat = 0

    func body(content: Content) -> some View {
        if #available(macOS 26.0, *) {
            content
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { columnWidth = $0 }
                .toolbar(removing: .title)
                .toolbar {
                    // The square sidebar button, declared here with the title so it always comes first.
                    if let toggleSidebar {
                        SquareToolbarItem(placement: .navigation) {
                            Button(action: toggleSidebar) {
                                Label(sidebarHidden ? "Show Sidebar" : "Hide Sidebar", systemImage: "sidebar.left")
                            }
                            .keyboardShortcut("s", modifiers: [.command, .control])
                        }
                    }
                    ToolbarItem(placement: .navigation) {
                        // No visible title: the sidebar already says which tab this is. This blank
                        // reaches across the column like the system title did, so the column's
                        // buttons stay at its right edge. It leaves room for the sidebar button,
                        // the square buttons and, with the sidebar hidden, the window controls.
                        let room = 52 + 35 * CGFloat(buttons) + (sidebarHidden ? 88 : 0)
                        Color.clear.frame(width: max(80, columnWidth - room), height: 1)
                            .accessibilityHidden(true)
                            // The toolbar keeps an item's first size; a new identity per width makes
                            // it take the column's real width once the window has laid out.
                            .id(Int(columnWidth))
                    }
                    .sharedBackgroundVisibility(.hidden)
                }
        } else {
            content
        }
    }
}
#endif

/// Opens Settings at the forwarding address.
struct ForwardingAddressButton: View {
    @Environment(AppModel.self) private var model
    #if os(macOS)
    @Environment(\.openSettings) private var openSettings
    #endif

    var body: some View {
        Button("Show my forwarding address") {
            model.jumpToForwarding = true
            #if os(macOS)
            openSettings()
            #endif
        }
        .buttonStyle(.borderedProminent)
    }
}
