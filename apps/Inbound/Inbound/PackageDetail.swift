import SwiftUI

struct PackageDetail: View {
    let id: String
    @Environment(AppModel.self) private var model
    @State private var detail: ShipmentDetail?
    @State private var error: String?
    @State private var editing = false
    @State private var confirmDelete = false
    @State private var refreshing = false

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
        .task(id: id) {
            detail = nil
            error = nil
            await reload()
        }
    }

    private func reload() async {
        do {
            detail = try await model.detail(id)
        } catch {
            self.error = error.localizedDescription
        }
    }

    @ViewBuilder
    private func content(_ s: Shipment) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                header(s)
                facts(s)
                if !s.itemList.isEmpty { items(s) }
                if let events = detail?.events, !events.isEmpty { timeline(events) }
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
                ToolbarItem {
                    Button { Task { await refresh(s) } } label: { Label("Check Now", systemImage: "arrow.clockwise") }
                        .disabled(refreshing)
                }
            }
            ToolbarItem {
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
                    Label("More", systemImage: "ellipsis.circle")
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
        let tint = Tint.of(s)
        let pct = Fmt.progress(s)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(s.isOutbound ? "OUTGOING" : (Carrier.name(s.carrier) ?? s.merchant ?? "PACKAGE").uppercased())
                    .font(.caption.weight(.bold)).tracking(1)
                Spacer()
                if let e = s.clientError { Tag(text: e.replacingOccurrences(of: "_", with: " ")) }
            }
            Text(s.title).font(.title2.bold()).textSelection(.enabled)
            Text(Fmt.statusLine(s)).font(.title3)
            Text(Fmt.secondLine(s)).font(.subheadline).opacity(0.85)
            if let pct, !s.isDelivered {
                ProgressView(value: pct).tint(tint.fg).padding(.top, 4)
            }
        }
        .foregroundStyle(tint.fg)
        .padding()
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tint.bg, in: RoundedRectangle(cornerRadius: 14))
    }

    private func facts(_ s: Shipment) -> some View {
        Card {
            if let eta = s.etaDate, let day = Fmt.day(eta) {
                LabeledContent("Expected") {
                    VStack(alignment: .trailing) {
                        Text(day.formatted(.dateTime.weekday(.wide).month(.wide).day()) + (s.etaWindow.map { " · " + Fmt.window($0) } ?? ""))
                        if let src = etaSourceText(s) { Text(src).font(.caption).foregroundStyle(.secondary) }
                    }
                }
            }
            if let d = Fmt.instant(s.deliveredAt) {
                LabeledContent("Delivered", value: d.formatted(date: .abbreviated, time: .shortened))
            }
            if let n = s.trackingNumber {
                LabeledContent(Carrier.name(s.carrier) ?? "Tracking number") {
                    HStack(spacing: 8) {
                        Text(n).monospaced().textSelection(.enabled)
                        Button { Pasteboard.copy(n) } label: { Image(systemName: "doc.on.doc") }
                            .buttonStyle(.borderless)
                            .help("Copy tracking number")
                    }
                }
            }
            if let url = Carrier.trackURL(s) {
                LabeledContent("Tracking page") {
                    Link(url.host()?.replacingOccurrences(of: "www.", with: "") ?? "Open", destination: url)
                }
            }
            if let o = s.orderNumber { LabeledContent("Order", value: o) }
            if let m = s.merchant { LabeledContent(s.isOutbound ? "Recipient" : "From", value: m) }
            if let e = detail?.sourceEmail {
                LabeledContent("Source") {
                    VStack(alignment: .trailing) {
                        Text(e.subject ?? "Email").lineLimit(2).multilineTextAlignment(.trailing)
                        Text([e.fromHeader.map(senderName), Fmt.instant(e.receivedAt).map(Fmt.friendlyDay)].compactMap { $0 }.joined(separator: " · "))
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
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

    /// "FedEx Delivery Manager" from "FedEx Delivery Manager <TrackingUpdates@fedex.com>".
    private func senderName(_ from: String) -> String {
        let name = from.split(separator: "<").first.map { $0.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "\"")) }
        return (name?.isEmpty == false ? name : nil) ?? from
    }
}

/// A rounded group of rows, the same on iPhone and Mac.
struct Card<Content: View>: View {
    var title: String?
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let title {
                Text(title).font(.headline)
            }
            content
        }
        .padding()
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 14))
    }
}
