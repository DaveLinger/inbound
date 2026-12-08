import Foundation

/// One package, as `/api/shipments` returns it. Fields the app doesn't use are left out.
nonisolated struct Shipment: Codable, Identifiable, Hashable {
    let id: String
    var title: String
    var carrier: String?
    /// A carrier Inbound can't track ("DHL"); `carrier` is nil then and the package is gray.
    var carrierName: String?
    var trackingNumber: String?
    var direction: String
    var merchant: String?
    var counterparty: String?
    var orderNumber: String?
    var status: String
    var statusText: String?
    var etaDate: String?
    var etaWindow: String?
    var etaSource: String?
    var deliveredAt: String?
    var lastLocation: String?
    var carrierUrl: String?
    var needsReview: Int?
    var items: String?
    var clientError: String?
    var archivedAt: String?
    var createdAt: String
    /// First real carrier scan; only on the active list. Starts the progress fill.
    var startedAt: String?

    var isOutbound: Bool { direction == "outbound" }
    var isDelivered: Bool { status == "delivered" }
    /// Waiting at a pickup point (when the server's setting doesn't count that as delivered). Never late.
    var isAtPickup: Bool { status == "ready_for_pickup" }

    /// Item list from an app's read of Amazon (stored as a JSON string).
    var itemList: [ShipmentItem] {
        guard let items, let data = items.data(using: .utf8) else { return [] }
        return (try? JSONDecoder.api.decode([ShipmentItem].self, from: data)) ?? []
    }
}

nonisolated struct ShipmentItem: Codable, Hashable {
    var name: String
    var quantity: Int?
    var imageUrl: String?
    var asin: String?
}

nonisolated struct ShipmentEvent: Codable, Hashable {
    var timestamp: String
    var status: String?
    var description: String
    var location: String?
}

nonisolated struct SourceEmail: Codable, Hashable {
    var receivedAt: String
    var fromHeader: String?
    var subject: String?
}

/// How the server is tracking a package: "Updated by FedEx", when, and a warning when it has stalled.
nonisolated struct TrackingNote: Codable, Hashable {
    var text: String
    var at: String?
    var warn: String?
}

/// `/api/shipments/:id` is the shipment's own fields plus these.
nonisolated struct ShipmentExtras: Codable {
    var events: [ShipmentEvent]
    var sourceEmail: SourceEmail?
    /// Missing on older servers and for delivered packages.
    var tracking: TrackingNote?
}

nonisolated struct ShipmentDetail {
    var shipment: Shipment
    var events: [ShipmentEvent]
    var sourceEmail: SourceEmail?
    var tracking: TrackingNote?
}

nonisolated struct CarrierGuess: Codable {
    var number: String
    var carriers: [String]
    var verified: String?
}

nonisolated enum Carrier {
    static let all = ["ups", "fedex", "usps"]

    static func name(_ id: String?) -> String? {
        switch id {
        case "ups": "UPS"
        case "fedex": "FedEx"
        case "usps": "USPS"
        case let other?: other.uppercased()
        case nil: nil
        }
    }

    /// What to show: a carrier Inbound tracks, or the name of one it doesn't.
    static func label(_ s: Shipment) -> String? {
        name(s.carrier) ?? s.carrierName
    }

    static func trackURL(_ s: Shipment) -> URL? {
        if let u = s.carrierUrl, let url = URL(string: u) { return url }
        guard let n = s.trackingNumber?.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) else { return nil }
        switch s.carrier {
        case "ups": return URL(string: "https://www.ups.com/track?tracknum=\(n)")
        case "fedex": return URL(string: "https://www.fedex.com/fedextrack/?trknbr=\(n)")
        case "usps": return URL(string: "https://tools.usps.com/go/TrackConfirmAction?tLabels=\(n)")
        default:
            switch s.carrierName?.lowercased() {
            case "dhl": return URL(string: "https://www.dhl.com/us-en/home/tracking/tracking-express.html?tracking-id=\(n)")
            case "ontrac": return URL(string: "https://www.ontrac.com/tracking/?number=\(n)")
            default: return nil
            }
        }
    }
}

nonisolated extension JSONDecoder {
    static let api: JSONDecoder = {
        let d = JSONDecoder()
        d.keyDecodingStrategy = .convertFromSnakeCase
        return d
    }()
}

/// `/api/status`: what the server is set up with. Keys are yes/no only.
struct ServerStatus: Codable {
    struct Keys: Codable {
        var fedex: Bool
        var ups: Bool
        var usps: Bool
        var anthropic: Bool
        var seventeenTrack: Bool
    }
    struct ClientState: Codable {
        var value: String
        var detail: String?
        var updatedAt: String
    }
    struct Problem: Codable, Identifiable {
        var id: String
        var title: String
        var carrier: String?
        var trackingNumber: String?
        var lastPollError: String?
        var lastPolledAt: String?
        var clientError: String?
        var clientCheckedAt: String?
    }
    var keys: Keys
    var carrierEnv: String
    var ingestAddress: String?
    var autoArchiveDays: Int
    var amazon: ClientState?
    var problems: [Problem]
    struct PushInfo: Codable {
        var relay: String
        var devices: Int
    }
    /// Missing on servers from before push.
    var push: PushInfo?
    /// What this server can do beyond the basics ("pages": page profiles). Missing on older servers.
    var features: [String]?
    /// What the server has spent on Claude. Missing on servers from before it kept count.
    struct AISpend: Codable {
        var todayUsd: Double
        var todayCalls: Int
        var weekUsd: Double
        var weekCalls: Int
        var monthUsd: Double
        var monthCalls: Int
        var totalUsd: Double
        var totalCalls: Int
        var inputTokens: Int
        var outputTokens: Int
        var since: String?
    }
    var aiSpend: AISpend?
    /// From server-version.json when the server was deployed. Missing (0) on servers from before it.
    var serverVersion: Int?
}

/// One row of `/api/emails`: what came in and what the parser made of it.
struct InboundEmailLog: Codable, Identifiable, Hashable {
    var id: String
    var receivedAt: String
    var envelopeFrom: String?
    var fromHeader: String?
    var subject: String?
    var parseKind: String?
    var parseResult: String?
    var outcome: String?
}

/// `/api/client/amazon/queue`: Amazon orders the app should read, least recently checked first.
struct AmazonQueue: Codable {
    struct Item: Codable, Identifiable {
        var id: String
        var title: String
        var orderNumber: String?
        var status: String
        var etaDate: String?
        var url: String
    }
    var state: ServerStatus.ClientState?
    var items: [Item]
}
