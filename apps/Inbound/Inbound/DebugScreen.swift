import SwiftUI

/// Developer mode only: failing lookups and the emails the server received, with what the parser
/// made of each. Regular use never needs any of this.
struct DebugScreen: View {
    @State private var selection: String?

    var body: some View {
        NavigationSplitView {
            DebugList(selection: $selection)
        } detail: {
            SelectedEmail(id: selection)
        }
        .navigationSplitViewStyle(.balanced)
    }
}

struct SelectedEmail: View {
    @Environment(AppModel.self) private var model
    let id: String?

    var body: some View {
        if let id, let e = model.emails.first(where: { $0.id == id }) {
            EmailDetail(e: e)
        } else {
            ContentUnavailableView("No email selected", systemImage: "envelope")
        }
    }
}

struct DebugList: View {
    @Environment(AppModel.self) private var model
    @Environment(AmazonChecker.self) private var amazon
    @Environment(CarrierWebChecker.self) private var web
    @Binding var selection: String?

    var body: some View {
        List(selection: $selection) {
                if let e = model.lastError {
                    Section("App") {
                        Label(e, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
                    }
                }
                Section {
                    if let problems = model.status?.problems, !problems.isEmpty {
                        ShortList(problems) { p in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(p.title).font(.headline).lineLimit(1)
                                Text(p.lastPollError ?? p.clientError ?? "").font(.subheadline).foregroundStyle(.red)
                                Text([Carrier.name(p.carrier), p.trackingNumber, Fmt.instant(p.lastPolledAt ?? p.clientCheckedAt).map(Fmt.friendlyDay)]
                                    .compactMap { $0 }.joined(separator: " · "))
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                            .padding(.vertical, 2)
                        }
                    } else {
                        Text("None").foregroundStyle(.secondary)
                    }
                } header: {
                    CountHeader("Failing lookups", model.status?.problems.count)
                }
                if let spend = model.status?.aiSpend {
                    Section {
                        SpendRow(label: "Today", usd: spend.todayUsd, calls: spend.todayCalls)
                        SpendRow(label: "Last 7 days", usd: spend.weekUsd, calls: spend.weekCalls)
                        SpendRow(label: "This month", usd: spend.monthUsd, calls: spend.monthCalls)
                        SpendRow(label: "All time", usd: spend.totalUsd, calls: spend.totalCalls)
                    } header: {
                        Text("Claude spend")
                    } footer: {
                        Text(spendFooter(spend))
                    }
                }
                Section {
                    if amazon.log.isEmpty {
                        Text(amazon.hasSession ? "No checks yet" : "Not signed in to Amazon").foregroundStyle(.secondary)
                    }
                    if !amazon.log.isEmpty {
                        ShortList(amazon.log) { e in AmazonCheckRow(entry: e) }
                    }
                } header: {
                    CountHeader("Amazon checks", amazon.log.count)
                }
                Section {
                    if web.log.isEmpty {
                        Text("No checks yet").foregroundStyle(.secondary)
                    }
                    if !web.log.isEmpty {
                        ShortList(web.log) { e in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(e.title).font(.headline).lineLimit(1)
                                Text(e.result).font(.subheadline).foregroundStyle(e.ok ? Color.primary : Color.red)
                                Text(e.at.formatted(date: .omitted, time: .shortened)).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                    Button {
                        Task { await web.run(model) }
                    } label: {
                        Label(web.progress ?? "Check carrier websites now", systemImage: "arrow.clockwise")
                    }
                    .disabled(web.running)
                } header: {
                    CountHeader("Carrier website checks", web.log.count)
                }
                Section {
                    if model.emails.isEmpty {
                        Text("None yet").foregroundStyle(.secondary)
                    } else {
                        ShortList(model.emails) { e in
                            Button {
                                // Coming back on iPhone leaves it selected; clear it first so it opens again.
                                if selection == e.id {
                                    selection = nil
                                    Task { selection = e.id }
                                } else {
                                    selection = e.id
                                }
                            } label: { EmailRow(e: e) }
                                .buttonStyle(.plain)
                                .padding(.horizontal, 6)
                                .background(selection == e.id ? Color.accentColor.opacity(0.18) : .clear, in: .rect(cornerRadius: 8))
                                .padding(.horizontal, -6)
                        }
                    }
                } header: {
                    CountHeader("Recent emails", model.emails.count)
                }
            }
            .screenTitle("Debug", buttons: 1)
            .navigationSplitViewColumnWidth(min: 300, ideal: 380, max: 480)
            .refreshable { await reload() }
            .toolbar {
                SquareToolbarItem {
                    Button { Task { await reload() } } label: { Label("Refresh", systemImage: "arrow.clockwise") }
                }
            }
            .task { await reload() }
    }

    private func spendFooter(_ s: ServerStatus.AISpend) -> String {
        let tokens = "\(s.inputTokens.formatted()) tokens in, \(s.outputTokens.formatted()) out"
        guard let since = Fmt.instant(s.since) else { return "No Claude calls yet." }
        let avg = s.totalCalls > 0 ? ", about \(SpendRow.dollars(s.totalUsd / Double(s.totalCalls))) per email" : ""
        return "Since \(since.formatted(date: .abbreviated, time: .omitted)): \(tokens)\(avg). Days are UTC."
    }

    /// Writes the last Amazon page to a temporary file for the share sheet.
    private func reload() async {
        async let a: Void = model.loadStatus()
        async let b: Void = model.loadEmails()
        _ = await (a, b)
    }
}

/// A section's entries in a box that shows about four at a time and scrolls for the rest, newest
/// first, so one busy log doesn't push everything else off the screen.
private struct ShortList<Item: Identifiable, Row: View>: View {
    let items: [Item]
    @ViewBuilder let row: (Item) -> Row
    static var visible: Int { 4 }

    init(_ items: [Item], @ViewBuilder row: @escaping (Item) -> Row) {
        self.items = items
        self.row = row
    }

    var body: some View {
        let rows = VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.element.id) { i, item in
                if i > 0 { Divider().padding(.vertical, 6) }
                row(item).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        if items.count <= Self.visible {
            rows
        } else {
            // About four and a half rows tall: the cut-off one says there's more.
            ScrollView { rows }
                .frame(height: 325)
                .scrollIndicators(.visible)
        }
    }
}

/// "Amazon checks · 12" when there are any.
private struct CountHeader: View {
    let title: String
    let count: Int?
    init(_ title: String, _ count: Int?) { self.title = title; self.count = count }

    var body: some View {
        if let count, count > 0 { Text("\(title) · \(count)") } else { Text(title) }
    }
}

private struct SpendRow: View {
    let label: String
    let usd: Double
    let calls: Int

    var body: some View {
        LabeledContent(label) {
            Text("\(Self.dollars(usd)) · \(calls) \(calls == 1 ? "email" : "emails")").monospacedDigit()
        }
    }

    /// Fractions of a cent matter here: "$0.0031" rather than "$0.00".
    static func dollars(_ v: Double) -> String {
        if v == 0 { return "$0" }
        return v < 1 ? String(format: "$%.4f", v) : String(format: "$%.2f", v)
    }
}

private struct EmailRow: View {
    let e: InboundEmailLog

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text(e.subject ?? "(no subject)").font(.headline).lineLimit(1)
                Spacer()
                if let o = e.outcome { OutcomeTag(outcome: o) }
            }
            Text(senderName(e.fromHeader ?? e.envelopeFrom ?? "")).font(.subheadline).lineLimit(1)
            Text([Fmt.instant(e.receivedAt).map { Fmt.friendlyDay($0) + ", " + $0.formatted(date: .omitted, time: .shortened) }, e.parseKind]
                .compactMap { $0 }.joined(separator: " · "))
                .font(.caption).foregroundStyle(.secondary)
        }
        .padding(.vertical, 2)
    }
}

private struct OutcomeTag: View {
    let outcome: String

    var body: some View {
        let color: Color = switch outcome {
        case "created": .green
        case "updated": .blue
        case "error", "rejected": .red
        default: .secondary
        }
        Text(outcome)
            .font(.caption.weight(.semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 6)
            .padding(.vertical, 1)
            .overlay(Capsule().stroke(color.opacity(0.6)))
    }
}

private struct EmailDetail: View {
    let e: InboundEmailLog

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Card {
                    LabeledContent("Subject") { Text(e.subject ?? "").multilineTextAlignment(.trailing).textSelection(.enabled) }
                    LabeledContent("From") { Text(e.fromHeader ?? "").multilineTextAlignment(.trailing).textSelection(.enabled) }
                    if let env = e.envelopeFrom { LabeledContent("Envelope") { Text(env).lineLimit(1).truncationMode(.middle) } }
                    if let d = Fmt.instant(e.receivedAt) { LabeledContent("Received", value: d.formatted(date: .abbreviated, time: .standard)) }
                    if let k = e.parseKind { LabeledContent("Parser", value: k) }
                    if let o = e.outcome { LabeledContent("Outcome", value: o) }
                }
                Card(title: "Parse result") {
                    Text(pretty(e.parseResult))
                        .font(.system(.caption, design: .monospaced))
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding()
            .frame(maxWidth: 720, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .navigationTitle(e.subject ?? "Email")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
    }

    private func pretty(_ json: String?) -> String {
        guard let json, let data = json.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data),
              let out = try? JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]),
              let s = String(data: out, encoding: .utf8) else { return json ?? "(none)" }
        return s
    }
}

/// "FedEx Delivery Manager" from "FedEx Delivery Manager <TrackingUpdates@fedex.com>".
func senderName(_ from: String) -> String {
    let name = from.split(separator: "<").first.map { $0.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "\"")) }
    return (name?.isEmpty == false ? name : nil) ?? from
}

/// One Amazon check. Tapping it copies the Amazon page it read; the time line says so for a moment.
struct AmazonCheckRow: View {
    let entry: AmazonChecker.Entry
    @State private var copied = false

    var body: some View {
        let row = VStack(alignment: .leading, spacing: 2) {
            Text(entry.title).font(.headline).lineLimit(1)
            Text(entry.result).font(.subheadline).foregroundStyle(entry.ok ? Color.primary : Color.red)
            if copied {
                Label("Link copied", systemImage: "checkmark").font(.caption).foregroundStyle(.green)
            } else {
                Text(entry.at.formatted(date: .omitted, time: .shortened)).font(.caption).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        if let url = entry.url {
            row
                .onTapGesture {
                    Pasteboard.copy(url)
                    withAnimation { copied = true }
                    Task {
                        try? await Task.sleep(for: .seconds(1.5))
                        withAnimation { copied = false }
                    }
                }
                .sensoryFeedback(.success, trigger: copied) { _, now in now }
                .help("Copy the Amazon page link")
                .accessibilityAddTraits(.isButton)
                .accessibilityHint("Copies the Amazon page link")
        } else {
            row
        }
    }
}
