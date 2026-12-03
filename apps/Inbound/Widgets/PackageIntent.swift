import AppIntents
import WidgetKit

enum PackageChoice: String, AppEnum {
    case next, package

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Show"
    static let caseDisplayRepresentations: [PackageChoice: DisplayRepresentation] = [
        .next: "Next arriving",
        .package: "A package",
    ]
}

/// A package to pick in Edit Widget.
struct PackageEntity: AppEntity {
    var id: String
    var title: String
    var subtitle: String?

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Package"
    static let defaultQuery = PackageQuery()

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(title)", subtitle: subtitle.map { "\($0)" })
    }

    init(_ s: Shipment) {
        id = s.id
        title = s.title
        subtitle = [Carrier.label(s), Fmt.statusLine(s)].compactMap { $0 }.joined(separator: " · ")
    }

    init(id: String, title: String) {
        self.id = id
        self.title = title
    }
}

struct PackageQuery: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [PackageEntity] {
        let list = await WidgetData.list().list
        return identifiers.map { id in
            list.first { $0.id == id }.map(PackageEntity.init) ?? PackageEntity(id: id, title: "Package")
        }
    }

    /// Packages still on the way, soonest first.
    func suggestedEntities() async throws -> [PackageEntity] {
        let list = await WidgetData.list().list
        let days = Days(list: list, now: .now)
        let dated = days.today + days.later
        let rest = days.pending.filter { s in !dated.contains { $0.id == s.id } }
        return (dated + rest).map(PackageEntity.init)
    }
}

struct PackageIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Package"
    static let description = IntentDescription("The next package to arrive, or one you pick.")

    @Parameter(title: "Show", default: .next)
    var show: PackageChoice

    @Parameter(title: "Package")
    var package: PackageEntity?

    static var parameterSummary: some ParameterSummary {
        When(\.$show, .equalTo, .package) {
            Summary { \.$show; \.$package }
        } otherwise: {
            Summary { \.$show }
        }
    }
}
