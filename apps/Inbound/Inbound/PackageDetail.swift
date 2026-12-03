import SwiftUI

struct PackageDetail: View {
    let id: String
    @Environment(AppModel.self) private var model
    /// Kept on the model, so reopening a package shows its history straight away.
    private var detail: ShipmentDetail? { model.details[id] }
    private var error: String? { model.detailErrors[id] }
    @State private var editing = false
    @State private var confirmDelete = false
    @State private var refreshing = false
    @AppStorage(Tint.carrierColorsKey) private var carrierColors = true

    private var s: Shipment? { model.shipment(id) ?? detail?.shipment }

    var body: some View {
        Group {
            if let s {
                content(s)
            } else if let error {
                ContentUnavailableView("Couldn't load this package", systemImage: "exclamationmark.triangle", description: Text(error))
            } else {
                ProgressView()
            }
        }
        #if os(macOS)
        .frame(minWidth: 380)
        #endif
        .task(id: id) { await reload() }
    }

    private func reload() async { await model.loadDetail(id) }

    @ViewBuilder
    private func content(_ s: Shipment) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                header(s)
                facts(s)
                if !s.itemList.isEmpty { items(s) }
                if let events = detail?.events, !events.isEmpty {
                    timeline(events)
                } else if detail == nil, let error {
                    Card(title: "Tracking history") {
                        Label("Couldn't load: \(error)", systemImage: "exclamationmark.triangle")
                            .foregroundStyle(.secondary)
                        Button("Try again") { Task { await reload() } }
                    }
                }
            }
            .padding()
            .frame(maxWidth: 680, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .navigationTitle(s.title)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .refreshable { await refresh(s) }
        .toolbar {
            if s.carrier != nil && s.trackingNumber != nil {
                SquareToolbarItem {
                    Button { Task { await refresh(s) } } label: { Label("Check Now", systemImage: "arrow.clockwise") }
                        .disabled(refreshing)
                }
            }
            SquareToolbarItem {
                Menu {
                    Button { editing = true } label: { Label("Edit", systemImage: "pencil") }
                    if !s.isDelivered {
                        Button { Task { await model.markDelivered(s.id); await reload() } } label: { Label("Mark Delivered", systemImage: "checkmark") }
                    }
                    if s.archivedAt == nil {
                        Button { Task { await model.archive(s.id); await reload() } } label: { Label("Archive", systemImage: "archivebox") }
                    }
                    Divider()
                    Button(role: .destructive) { confirmDelete = true } label: { Label("Delete", systemImage: "trash") }
                } label: {
                    Label("More", systemImage: "ellipsis")
                }
            }
        }
        .sheet(isPresented: $editing) {
            EditPackageView(s: s) { Task { await reload() } }
        }
        .confirmationDialog("Delete \(s.title)?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { Task { await model.delete(s.id) } }
        } message: {
            Text("This removes it and its tracking history. It can't be undone.")
        }
    }

    private func refresh(_ s: Shipment) async {
        refreshing = true
        defer { refreshing = false }
        if s.carrier != nil && s.trackingNumber != nil { await model.refresh(s.id) }
        await reload()
    }

    // MARK: Sections

    private func header(_ s: Shipment) -> some View {
        let tint = Tint.of(s, carrierColors: carrierColors)
        let pct = Fmt.progress(s)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(s.isOutbound ? "OUTGOING" : (Carrier.label(s) ?? s.merchant ?? "PACKAGE").uppercased())
                    .font(.caption.weight(.bold)).tracking(1)
                Spacer()
                if let e = s.clientError { Tag(text: e.replacingOccurrences(of: "_", with: " ")) }
            }
            Text(s.title).heading(24).textSelection(.enabled)
            if carrierColors {
                Text(Fmt.statusLine(s)).font(.title3)
            } else {
                HStack(spacing: 8) {
                    StatusTag(s: s)
                    if Fmt.statusLine(s) != StatusKind.of(s).label(s) { Text(Fmt.statusLine(s)).foregroundStyle(.secondary) }
                }
            }
            Text(Fmt.secondLine(s)).font(.subheadline).opacity(0.85)
            if let pct, !s.isDelivered {
                ProgressView(value: pct).tint(carrierColors ? tint.fg : StatusKind.of(s).color).padding(.top, 4)
            }
        }
        .foregroundStyle(tint.fg)
        .padding()
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tint.bg, in: RoundedRectangle(cornerRadius: 14))
    }

    /// One line per fact: labels in a column on the left, values lined up after them. Extra detail
    /// (where a date came from, who sent an email) rides on the same line and drops off first when
    /// there isn't room, so every row stays one line.
    private func facts(_ s: Shipment) -> some View {
        Card {
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 16, verticalSpacing: 11) {
                if let eta = s.etaDate, let day = Fmt.day(eta) {
                    let date = day.formatted(.dateTime.weekday(.wide).month(.wide).day()) + (s.etaWindow.map { " · " + Fmt.window($0) } ?? "")
                    fact("Expected") {
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 6) { Text(date); if let src = etaSourceText(s) { Text("· " + src).foregroundStyle(.secondary) } }
                            Text(date)
                        }
                    }
                }
                if let d = Fmt.instant(s.deliveredAt) {
                    fact("Delivered") { Text(d.formatted(date: .complete, time: .shortened)) }
                }
                if let n = s.trackingNumber {
                    fact("Tracking") {
                        HStack(spacing: 8) {
                            Text(n).monospaced().textSelection(.enabled).truncationMode(.middle)
                            CopyButton(text: n, help: "Copy tracking number")
                        }
                    }
                }
                if let url = Carrier.trackURL(s) {
                    fact("Tracking page") {
                        Link(destination: url) {
                            Label(url.host()?.replacingOccurrences(of: "www.", with: "") ?? "Open", systemImage: "arrow.up.right")
                                .labelStyle(TrailingIcon())
                        }
                    }
                }
                if let t = detail?.tracking {
                    let when = Fmt.instant(t.at).map { $0.formatted(.relative(presentation: .named)) }
                    fact("Updates") {
                        ViewThatFits(in: .horizontal) {
                            line(t.text, [when])
                            Text(t.text).truncationMode(.tail)
                        }
                        .help([t.text, when].compactMap { $0 }.joined(separator: " · "))
                    }
                    if let w = t.warn {
                        GridRow {
                            Color.clear.gridCellUnsizedAxes([.horizontal, .vertical])
                            Label(w, systemImage: "exclamationmark.triangle.fill")
                                .font(.subheadline).foregroundStyle(.orange)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
                if let o = s.orderNumber { fact("Order") { Text(o).textSelection(.enabled) } }
                if let m = s.merchant { fact(s.isOutbound ? "Recipient" : "From") { Text(m) } }
                if let e = detail?.sourceEmail {
                    let subject = e.subject ?? "Email"
                    let sender = e.fromHeader.map(senderName).flatMap { $0 == s.merchant ? nil : $0 }
                    let when = Fmt.instant(e.receivedAt).map(Fmt.friendlyDay)
                    fact("Source") {
                        ViewThatFits(in: .horizontal) {
                            line(subject, [sender, when])
                            line(subject, [when])
                            Text(subject).truncationMode(.tail)
                        }
                        .help([subject, sender, when].compactMap { $0 }.joined(separator: " · "))
                    }
                }
            }
        }
    }

    private func fact<V: View>(_ label: String, @ViewBuilder value: () -> V) -> some View {
        GridRow {
            Text(label).foregroundStyle(.secondary).gridColumnAlignment(.leading)
            value().lineLimit(1).frame(maxWidth: .infinity, minHeight: 22, alignment: .leading)
        }
    }

    private func line(_ main: String, _ extra: [String?]) -> some View {
        HStack(spacing: 6) {
            Text(main)
            ForEach(extra.compactMap { $0 }, id: \.self) { Text("· " + $0).foregroundStyle(.secondary) }
        }
    }

    private func items(_ s: Shipment) -> some View {
        Card(title: "Items") {
            ForEach(Array(s.itemList.enumerated()), id: \.offset) { _, item in
                HStack(spacing: 12) {
                    AsyncImage(url: item.imageUrl.flatMap(URL.init(string:))) { img in
                        img.resizable().scaledToFit()
                    } placeholder: {
                        Image(systemName: "shippingbox").foregroundStyle(.tertiary)
                    }
                    .frame(width: 44, height: 44)
                    .background(.white, in: RoundedRectangle(cornerRadius: 6))
                    VStack(alignment: .leading) {
                        if let asin = item.asin, let url = URL(string: "https://www.amazon.com/dp/\(asin)") {
                            Link(item.name, destination: url).lineLimit(2)
                        } else {
                            Text(item.name).lineLimit(2)
                        }
                        if let q = item.quantity, q > 1 { Text("× \(q)").font(.caption).foregroundStyle(.secondary) }
                    }
                }
            }
        }
    }

    private func timeline(_ events: [ShipmentEvent]) -> some View {
        let sorted = events.sorted { (Fmt.instant($0.timestamp) ?? .distantPast) > (Fmt.instant($1.timestamp) ?? .distantPast) }
        return Card(title: "Tracking history") {
            ForEach(Array(sorted.enumerated()), id: \.offset) { i, e in
                HStack(alignment: .top, spacing: 12) {
                    Circle()
                        .fill(i == 0 ? Color.accentColor : Color.secondary.opacity(0.4))
                        .frame(width: 8, height: 8)
                        .padding(.top, 6)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(e.description).fontWeight(i == 0 ? .semibold : .regular)
                        Text([Fmt.place(e.location), Fmt.instant(e.timestamp).map { Fmt.friendlyDay($0) + ", " + $0.formatted(date: .omitted, time: .shortened) }]
                            .compactMap { $0 }.joined(separator: " · "))
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        }
    }

    private func etaSourceText(_ s: Shipment) -> String? {
        switch s.etaSource {
        case "carrier": "from \(Carrier.name(s.carrier) ?? "the carrier")"
        case "email": "from email"
        case "manual": "set by you"
        case "import": "from Deliveries"
        case "amazon": "from Amazon"
        default: nil
        }
    }

}

/// A rounded group of rows, the same on iPhone and Mac.
struct Card<Content: View>: View {
    var title: String?
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let title {
                Text(title).heading(17)
            }
            content
        }
        .padding()
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 14))
    }
}

/// A label with its icon after the text, like "ups.com ↗".
private struct TrailingIcon: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 3) { configuration.title; configuration.icon.imageScale(.small) }
    }
}
