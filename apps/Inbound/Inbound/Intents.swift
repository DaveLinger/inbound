import AppIntents
import CoreSpotlight

// Siri, Shortcuts and Spotlight. The intents run in the app (launched in the background when
// needed) and read the same list the screens do.

/// A package, as Siri, Shortcuts and Spotlight see it.
struct ShipmentEntity: AppEntity, IndexedEntity {
    static let typeDisplayRepresentation = TypeDisplayRepresentation(name: "Package", numericFormat: "\(placeholder: .int) packages")
    static let defaultQuery = ShipmentQuery()

    var id: String
    @Property(title: "Name") var title: String
    @Property(title: "Status") var status: String
    @Property(title: "Carrier") var carrier: String?
    @Property(title: "Tracking number") var trackingNumber: String?
    @Property(title: "Expected") var expected: Date?
    var merchant: String?

    init(_ s: Shipment) {
        id = s.id
        title = s.title
        status = IntentData.spoken(s)
        carrier = Carrier.label(s)
        trackingNumber = s.trackingNumber
        expected = Fmt.day(s.etaDate)
        merchant = s.merchant
    }

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(title)", subtitle: "\([carrier, status].compactMap { $0 }.joined(separator: " · "))",
                              image: .init(systemName: "shippingbox"))
    }

    /// Spotlight finds a package by its name, store, carrier or tracking number.
    var attributeSet: CSSearchableItemAttributeSet {
        let a = CSSearchableItemAttributeSet()
        a.title = title
        a.contentDescription = [carrier, status].compactMap { $0 }.joined(separator: " · ")
        a.keywords = [trackingNumber, carrier, merchant, "package", "delivery"].compactMap { $0 }
        return a
    }
}

struct ShipmentQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [ShipmentEntity] {
        let all = await IntentData.all()
        return identifiers.compactMap { id in all.first { $0.id == id } }
    }

    /// "Where's the camera?": names, stores and tracking numbers that contain what was said.
    func entities(matching string: String) async throws -> [ShipmentEntity] {
        let q = string.lowercased().replacingOccurrences(of: " ", with: "")
        return await IntentData.all().filter { e in
            [e.title, e.merchant, e.trackingNumber, e.carrier].compactMap { $0?.lowercased().replacingOccurrences(of: " ", with: "") }
                .contains { $0.contains(q) || (q.count > 3 && q.contains($0)) }
        }
    }

    func suggestedEntities() async throws -> [ShipmentEntity] {
        await IntentData.onTheWay()
    }
}

/// The list the intents read, fresh enough to answer with.
@MainActor
enum IntentData {
    /// Loads first when the app was just launched for Siri or hasn't heard from the server lately.
    static func refreshed() async -> AppModel {
        let m = AppModel.shared
        if m.isConfigured, (m.lastLoaded.map { Date.now.timeIntervalSince($0) > 60 } ?? true) { await m.load() }
        return m
    }

    static func all() async -> [ShipmentEntity] {
        let m = await refreshed()
        return (m.active + m.archived).map(ShipmentEntity.init)
    }

    /// Still on the way: today's first, then by date, then the undated ones.
    static func onTheWay() async -> [ShipmentEntity] {
        let days = Days(list: await refreshed().active, now: .now)
        let dated = days.today + days.later
        return (dated + days.pending.filter { s in !dated.contains { $0.id == s.id } }).map(ShipmentEntity.init)
    }

    static func today() async -> [Shipment] {
        Days(list: await refreshed().active, now: .now).today
    }

    /// "out for delivery, 12 to 2pm" / "arriving Friday" / "delivered".
    nonisolated static func spoken(_ s: Shipment) -> String {
        let window = s.etaWindow.map { " · " + Fmt.window($0) } ?? ""
        if s.isDelivered || s.archivedAt != nil { return Fmt.statusLine(s) }
        if s.status == "out_for_delivery" { return "Out for delivery" + window }
        if s.isAtPickup { return "Ready for pickup" }
        if s.status == "exception" { return s.statusText ?? "Delivery problem" }
        if let d = Fmt.daysUntil(s.etaDate) {
            if d < 0 { return "Late, was due " + Fmt.weekday(s.etaDate!) }
            if d == 0 { return "Arriving today" + window }
            if d == 1 { return "Arriving tomorrow" }
            return "Arriving " + (d < 7 ? Fmt.weekday(s.etaDate!) : Fmt.friendlyDay(Fmt.day(s.etaDate)!))
        }
        return "On the way, no date yet"
    }

    /// Spotlight: the packages on the way, replaced whenever the list changes.
    static func index(_ list: [Shipment]) {
        let entities = list.filter { $0.archivedAt == nil }.map(ShipmentEntity.init)
        Task.detached {
            try? await CSSearchableIndex.default().deleteAppEntities(ofType: ShipmentEntity.self)
            try? await CSSearchableIndex.default().indexAppEntities(entities)
        }
        InboundShortcuts.updateAppShortcutParameters()
    }
}

// MARK: Intents

struct ArrivingTodayIntent: AppIntent {
    static let title: LocalizedStringResource = "What's Arriving Today"
    static let description = IntentDescription("Packages due today or out for delivery.")

    func perform() async throws -> some IntentResult & ReturnsValue<[ShipmentEntity]> & ProvidesDialog {
        guard await AppModel.shared.isConfigured else { throw IntentProblem.signedOut }
        let today = await IntentData.today()
        let lines = today.map { "\($0.title), \(IntentData.spoken($0).lowercased().replacingOccurrences(of: " · ", with: ", "))" }
        let dialog: IntentDialog = switch today.count {
        case 0: "Nothing's arriving today."
        case 1: "One package today: \(lines[0])."
        default: "\(today.count) packages today: \(lines.joined(separator: "; "))."
        }
        return .result(value: today.map(ShipmentEntity.init), dialog: dialog)
    }
}

struct PackageStatusIntent: AppIntent {
    static let title: LocalizedStringResource = "Check a Package"
    static let description = IntentDescription("Where a package is and when it's expected.")

    @Parameter(title: "Package", requestValueDialog: "Which package?")
    var package: ShipmentEntity

    static var parameterSummary: some ParameterSummary { Summary("Check \(\.$package)") }

    func perform() async throws -> some IntentResult & ReturnsValue<ShipmentEntity> & ProvidesDialog {
        // Fresh from the list, not the copy Siri matched earlier.
        let current = try await ShipmentQuery().entities(for: [package.id]).first ?? package
        let status = current.status.replacingOccurrences(of: " · ", with: ", ")
        return .result(value: current, dialog: "\(current.title): \(status).")
    }
}

struct AddPackageIntent: AppIntent {
    static let title: LocalizedStringResource = "Add a Package"
    static let description = IntentDescription("Start tracking a package by its tracking number.")

    @Parameter(title: "Tracking number", requestValueDialog: "What's the tracking number?")
    var trackingNumber: String

    @Parameter(title: "Name", requestValueDialog: "What should it be called?")
    var name: String?

    static var parameterSummary: some ParameterSummary { Summary("Add \(\.$trackingNumber) named \(\.$name)") }

    func perform() async throws -> some IntentResult & ReturnsValue<ShipmentEntity> & ProvidesDialog {
        let number = trackingNumber.replacingOccurrences(of: " ", with: "").uppercased()
        guard !number.isEmpty else { throw $trackingNumber.needsValueError() }
        let created = try await IntentData.add(number, name)
        return .result(value: ShipmentEntity(created), dialog: "Added \(created.title).")
    }
}

extension IntentData {
    static func add(_ number: String, _ name: String?) async throws -> Shipment {
        let m = AppModel.shared
        guard m.isConfigured else { throw IntentProblem.signedOut }
        let title = name?.trimmingCharacters(in: .whitespaces)
        return try await m.add(.init(tracking_number: number, title: title?.isEmpty == false ? title : nil, direction: "inbound"))
    }
}

/// Opens the app to a package: a Spotlight result, or "Open package" in Shortcuts.
struct OpenPackageIntent: OpenIntent {
    static let title: LocalizedStringResource = "Open Package"

    @Parameter(title: "Package")
    var target: ShipmentEntity

    func perform() async throws -> some IntentResult {
        await MainActor.run { AppModel.shared.openPackage = target.id }
        return .result()
    }
}

enum IntentProblem: Error, CustomLocalizedStringResourceConvertible {
    case signedOut
    var localizedStringResource: LocalizedStringResource {
        switch self {
        case .signedOut: "Sign in to your Inbound server in the app first."
        }
    }
}

// MARK: Siri phrases

struct InboundShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: ArrivingTodayIntent(),
            phrases: [
                "What's arriving today in \(.applicationName)",
                "What's coming today in \(.applicationName)",
                "What's being delivered today in \(.applicationName)",
                "Any packages today in \(.applicationName)",
            ],
            shortTitle: "Arriving Today",
            systemImageName: "shippingbox"
        )
        AppShortcut(
            intent: PackageStatusIntent(),
            phrases: [
                "Where's my \(\.$package) in \(.applicationName)",
                "Check \(\.$package) in \(.applicationName)",
                "Where's my package in \(.applicationName)",
                "Check a package in \(.applicationName)",
            ],
            shortTitle: "Check a Package",
            systemImageName: "magnifyingglass"
        )
        AppShortcut(
            intent: AddPackageIntent(),
            phrases: [
                "Add a package to \(.applicationName)",
                "Track a package in \(.applicationName)",
            ],
            shortTitle: "Add a Package",
            systemImageName: "plus"
        )
    }
}
