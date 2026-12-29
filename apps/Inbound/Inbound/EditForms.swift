import SwiftUI

struct AddPackageView: View {
    var onCreated: (Shipment) -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    @State private var number = ""
    @State private var title = ""
    @State private var direction = "inbound"
    @State private var merchant = ""
    @State private var hasETA = false
    @State private var eta = Date.now
    @State private var guess: CarrierGuess?
    @State private var otherCarrier = false
    @State private var carrierName = ""
    @State private var saving = false
    @State private var error: String?

    private var canSave: Bool {
        !saving && !(number.trimmingCharacters(in: .whitespaces).isEmpty && title.trimmingCharacters(in: .whitespaces).isEmpty)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack {
                        TextField("Tracking number", text: $number, prompt: Text("Number or tracking link"))
                            .autocorrectionDisabled()
                            .monospaced()
                            #if os(iOS)
                            .textInputAutocapitalization(.characters)
                            #endif
                        CarrierBadge(guess: guess, typed: !number.isEmpty)
                    }
                    TextField("Name", text: $title, prompt: Text("What's in it (optional with a number)"))
                    Picker("Carrier", selection: $otherCarrier) {
                        Text("From the number").tag(false)
                        Text("Other carrier").tag(true)
                    }
                    if otherCarrier {
                        TextField("Carrier name", text: $carrierName, prompt: Text("e.g. DHL"))
                    }
                } footer: {
                    Text(otherCarrier
                         ? "Inbound can't track other carriers. Add the expected date and update it yourself."
                         : "A number from UPS, FedEx or USPS is tracked automatically.")
                }
                Section {
                    Picker("Direction", selection: $direction) {
                        Text("Coming to me").tag("inbound")
                        Text("Sent by me").tag("outbound")
                    }
                    .pickerStyle(.segmented)
                    TextField(direction == "outbound" ? "Recipient" : "Store or sender", text: $merchant)
                    Toggle("Expected date", isOn: $hasETA)
                    if hasETA {
                        DatePicker("Arrives", selection: $eta, displayedComponents: .date)
                    }
                }
                if let error {
                    Section { Text(error).foregroundStyle(.red) }
                }
            }
            .formStyle(.grouped)
            .navigationTitle("New Package")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Add", action: save).disabled(!canSave) }
            }
            .onAppear {
                if let n = model.addPrefill { number = n; model.addPrefill = nil }
            }
            // Ask the server which carrier the number belongs to, a beat after typing stops.
            .task(id: number) {
                let n = number.trimmingCharacters(in: .whitespaces)
                guard n.count >= 8 else { guess = nil; return }
                try? await Task.sleep(for: .milliseconds(300))
                guard !Task.isCancelled else { return }
                guess = await model.detect(n)
            }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 360)
        #endif
    }

    private func save() {
        saving = true
        error = nil
        let blank = { (s: String) -> String? in
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return t.isEmpty ? nil : t
        }
        let p = AppModel.NewPackage(
            tracking_number: blank(number),
            title: blank(title),
            direction: direction,
            merchant: blank(merchant),
            eta_date: hasETA ? Fmt.ymd(eta) : nil,
            carrier: otherCarrier ? "other" : nil,
            carrier_name: otherCarrier ? blank(carrierName) : nil
        )
        Task {
            defer { saving = false }
            do {
                let s = try await model.add(p)
                onCreated(s)
                dismiss()
            } catch let e as APIError where e.status == 409 {
                error = e.message
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

struct CarrierBadge: View {
    let guess: CarrierGuess?
    let typed: Bool

    var body: some View {
        if let v = guess?.verified {
            Label(Carrier.name(v) ?? v, systemImage: "checkmark.seal.fill")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.green)
        } else if let first = guess?.carriers.first {
            Label("\(Carrier.name(first) ?? first)?", systemImage: "questionmark.circle")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
        } else if typed, guess != nil {
            Text("Unknown carrier").font(.caption).foregroundStyle(.secondary)
        }
    }
}

struct EditPackageView: View {
    let s: Shipment
    var onSaved: () -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    @State private var title = ""
    @State private var number = ""
    @State private var carrier = ""
    @State private var carrierName = ""
    /// Set once the carrier is picked by hand: from then on a typed number doesn't change it.
    @State private var carrierPicked = false
    @State private var guess: CarrierGuess?
    @State private var guessedFor = ""
    @State private var merchant = ""
    @State private var hasETA = false
    @State private var eta = Date.now
    @State private var saving = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: $title)
                    TextField(s.isOutbound ? "Recipient" : "Store or sender", text: $merchant)
                }
                Section {
                    HStack {
                        TextField("Tracking number", text: $number, prompt: Text("Number or tracking link"))
                            .autocorrectionDisabled()
                            .monospaced()
                        if number != (s.trackingNumber ?? "") {
                            CarrierBadge(guess: guess, typed: number.count >= 8)
                        }
                    }
                    Picker("Carrier", selection: Binding(get: { carrier }, set: { carrier = $0; carrierPicked = true })) {
                        ForEach(Carrier.all, id: \.self) { Text(Carrier.name($0) ?? $0).tag($0) }
                        Text("Other").tag("")
                    }
                    if carrier.isEmpty {
                        TextField("Carrier name", text: $carrierName, prompt: Text("e.g. DHL"))
                    }
                }
                Section {
                    Toggle("Expected date", isOn: $hasETA)
                    if hasETA { DatePicker("Arrives", selection: $eta, displayedComponents: .date) }
                }
                if let error {
                    Section { Text(error).foregroundStyle(.red) }
                }
            }
            .formStyle(.grouped)
            .navigationTitle("Edit Package")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save", action: save).disabled(saving || title.isEmpty) }
            }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 360)
        #endif
        // A new number: ask the server whose it is, a beat after typing stops, and pick that carrier.
        .task(id: number) {
            let n = number.trimmingCharacters(in: .whitespaces)
            guard n != (s.trackingNumber ?? ""), n.count >= 8 else { guess = nil; return }
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            await guessCarrier(n)
        }
        .onAppear {
            title = s.title
            number = s.trackingNumber ?? ""
            carrier = s.carrier ?? ""
            carrierName = s.carrierName ?? ""
            merchant = s.merchant ?? ""
            if let d = Fmt.day(s.etaDate) { hasETA = true; eta = d }
        }
    }

    private func guessCarrier(_ n: String) async {
        let g = await model.detect(n)
        guard n == number.trimmingCharacters(in: .whitespaces) else { return }
        guess = g
        guessedFor = n
        // The check digit decides; a shape that fits only one carrier is a good enough guess.
        guard !carrierPicked, let g, let c = g.verified ?? (g.carriers.count == 1 ? g.carriers.first : nil),
              Carrier.all.contains(c) else { return }
        withAnimation { carrier = c }
    }

    private func save() {
        saving = true
        Task {
            // Saved right after pasting: don't let the number go in as "Other" before the guess is back.
            let n = number.trimmingCharacters(in: .whitespaces)
            if !carrierPicked, carrier.isEmpty, n.count >= 8, n != (s.trackingNumber ?? ""), guessedFor != n {
                await guessCarrier(n)
            }
            await send()
        }
    }

    /// Sends only what changed, so a rename doesn't also touch the ETA's source.
    private func send() async {
        var patch: [String: String?] = [:]
        let clean = { (v: String) -> String? in
            let t = v.trimmingCharacters(in: .whitespacesAndNewlines)
            return t.isEmpty ? nil : t
        }
        if clean(title) != s.title { patch["title"] = clean(title) }
        if clean(merchant) != s.merchant { patch["merchant"] = clean(merchant) }
        if clean(number) != s.trackingNumber { patch["tracking_number"] = clean(number) }
        if clean(carrier) != s.carrier { patch["carrier"] = clean(carrier) }
        if carrier.isEmpty, clean(carrierName) != s.carrierName { patch["carrier_name"] = clean(carrierName) }
        let newETA = hasETA ? Fmt.ymd(eta) : nil
        if newETA != s.etaDate { patch["eta_date"] = newETA }
        defer { saving = false }
        guard !patch.isEmpty else { dismiss(); return }
        do {
            try await model.update(s.id, patch)
            onSaved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
