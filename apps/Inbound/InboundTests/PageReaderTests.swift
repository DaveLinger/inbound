import XCTest
import WebKit
@testable import Inbound

/// The page reader applied to made-up pages, with the server's own profiles (profiles.json, kept
/// in step with src/pages/profiles.ts by a server test). Made-up numbers and names throughout.
@MainActor
final class PageReaderTests: XCTestCase {
    private var web: WKWebView!
    private var waiter: Loader!

    private final class Loader: NSObject, WKNavigationDelegate {
        var done: CheckedContinuation<Void, Never>?
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { done?.resume(); done = nil }
    }

    override func setUp() async throws {
        web = WKWebView(frame: CGRect(x: 0, y: 0, width: 1024, height: 900))
        waiter = Loader()
        web.navigationDelegate = waiter
    }

    private func profile(_ id: String) throws -> ([String: Any], PageProfileInfo) {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "profiles", withExtension: "json"))
        let data = try Data(contentsOf: url)
        struct List: Decodable { var profiles: [PageProfileInfo] }
        let info = try XCTUnwrap(try JSONDecoder().decode(List.self, from: data).profiles.first { $0.id == id })
        let all = try XCTUnwrap((try JSONSerialization.jsonObject(with: data) as? [String: Any])?["profiles"] as? [[String: Any]])
        return (try XCTUnwrap(all.first { $0["id"] as? String == id }), info)
    }

    private func read(_ html: String, at url: String, with id: String, attempts: Int = 3) async throws -> PageReader.Outcome {
        await withCheckedContinuation { c in
            waiter.done = c
            web.loadHTMLString(html, baseURL: URL(string: url)!)
        }
        let (p, info) = try profile(id)
        return try await PageReader.read(web, profile: p, info: info, attempts: attempts, every: .milliseconds(200))
    }

    private func rows(_ o: PageReader.Outcome) -> [[String: Any]] { o.read["rows"] as? [[String: Any]] ?? [] }
    private func fields(_ o: PageReader.Outcome) -> [String: Any] { o.read["fields"] as? [String: Any] ?? [:] }

    func testUSPS() async throws {
        let o = try await read("""
        <div class="eta_wrap">Expected Delivery by THURSDAY 3 December 2026 by 9:00pm</div>
        <div class="tb-step"><p class="tb-status">On the Way</p><p class="tb-status-detail">Arrived at USPS Facility</p>
          <p class="tb-location">PITTSBURGH PA DISTRIBUTION CENTER</p><p class="tb-date">December 2, 2026, 2:34 am</p></div>
        <div class="tb-step toggle-history-container">See all tracking history</div>
        <div class="tb-step"><p class="tb-status-detail">Accepted at USPS Facility</p><p class="tb-location">EDISON, NJ 08817</p>
          <p class="tb-date">December 1, 2026, 4:25 pm</p></div>
        """, at: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9200190111222333444557", with: "usps")
        let r = rows(o)
        XCTAssertEqual(r.count, 2)
        XCTAssertEqual(r[0]["detail"] as? String, "Arrived at USPS Facility")
        XCTAssertEqual(r[1]["status"] as? String, nil)
        XCTAssertEqual(fields(o)["eta"] as? String, "Expected Delivery by THURSDAY 3 December 2026 by 9:00pm")
        XCTAssertTrue(o.read["text"] is NSNull, "rows found: no page text")
        XCTAssertEqual(o.read["url"] as? String, "https://tools.usps.com/go/TrackConfirmAction")
    }

    func testUPSPressesForDetailsThenReadsNumberedRows() async throws {
        let o = try await read("""
        <div id="stApp_nameKey">On the Way</div>
        <div><span id="st_App_EstDelLabel">Estimated delivery</span> Thursday, 12/03</div>
        <button id="showDetailButton" onclick="document.getElementById('h').innerHTML =
          '<span id=shipProg_act_Date0>12/01/2026</span><span id=shipProg_act_Time0>6:29 P.M.</span><span id=shipProg_act_ActivityScan0>Arrived at Facility</span><span id=shipProg_act_Location0>Hodgkins, IL</span>' +
          '<span id=shipProg_act_Date1>11/30/2026</span><span id=shipProg_act_Time1>9:00 A.M.</span><span id=shipProg_act_ActivityScan1>Shipper created a label</span>'">View details</button>
        <div id="h"></div>
        """, at: "https://www.ups.com/track?tracknum=1Z999AA10123456784", with: "ups")
        let r = rows(o)
        XCTAssertEqual(r.count, 2)
        XCTAssertEqual(r[0]["time"] as? String, "6:29 P.M.")
        XCTAssertEqual(r[0]["location"] as? String, "Hodgkins, IL")
        XCTAssertTrue(r[1]["location"] is NSNull)
        XCTAssertEqual(fields(o)["headline"] as? String, "On the Way")
        XCTAssertEqual(fields(o)["eta"] as? String, "Estimated delivery Thursday, 12/03")
    }

    func testFedExNestedRowsWithLines() async throws {
        let o = try await read("""
        <p>Shipment overview</p><p>Estimated delivery Thursday 12/3/26 between 9:00 AM - 1:00 PM</p>
        <table><tr class="travel-history-table__row"><td class="travel-history-table__scan-event-date">Monday, 11/30/26</td>
          <td><div class="travel-history__scan-event">1:36 PM<br>Picked up<br>MEMPHIS, TN</div>
              <div class="travel-history__scan-event">9:00 AM<br>Label created</div></td></tr></table>
        """, at: "https://www.fedex.com/fedextrack/?trknbr=123456789012", with: "fedex")
        let r = rows(o)
        XCTAssertEqual(r.count, 2)
        XCTAssertEqual(r[0]["day"] as? String, "Monday, 11/30/26")
        XCTAssertEqual(r[0]["time"] as? String, "1:36 PM")
        XCTAssertEqual(r[0]["detail"] as? String, "Picked up")
        XCTAssertEqual(r[0]["location"] as? String, "MEMPHIS, TN")
        XCTAssertEqual(r[1]["day"] as? String, "Monday, 11/30/26", "a child row gets its day")
        XCTAssertNotNil((fields(o)["eta"] as? String)?.range(of: "Thursday 12/3/26"))
    }

    func testCarrierNotFoundSendsText() async throws {
        let o = try await read("<h1>Status Not Available</h1><p>Label created, not yet in system</p>",
                               at: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9200190111222333444557", with: "usps")
        XCTAssertTrue(rows(o).isEmpty)
        XCTAssertNotNil((o.read["text"] as? String)?.range(of: "Status Not Available"))
    }

    func testAmazonTrackerNeverPressesOrSendsText() async throws {
        let o = try await read("""
        <div id="primaryStatus">Arriving Thursday</div><div id="secondaryStatus">Between 11 AM and 3 PM</div>
        <p>Shipped with UPS</p><p>Tracking ID: 1Z999AA10123456784</p>
        <div class="tracking-event-date-header">Tuesday, December 1</div>
        <div class="tracking-event-row"><span class="tracking-event-time">7:12 AM</span><span class="tracking-event-message">Package arrived at a carrier facility</span><span class="tracking-event-location">Hodgkins, IL</span></div>
        <a href="https://www.amazon.com/dp/B000000001"><img src="https://m.media-amazon.com/images/I/a.jpg" alt="Titanium Drill Bit Set, 21-Piece"></a>
        <div class="rhf-frame"><a href="https://www.amazon.com/dp/B000000002">Something you might like</a></div>
        <a href="https://www.amazon.com/dp/B000000003/ref=sspa_dk">Sponsored thing</a>
        <button id="showDetailButton" onclick="document.title='pressed'">Details</button>
        """, at: "https://www.amazon.com/progress-tracker/package?orderId=111-0000000-0000001&shipmentId=Abc", with: "amazon-tracker")
        XCTAssertEqual(fields(o)["primary"] as? String, "Arriving Thursday")
        XCTAssertEqual(fields(o)["statusLine"] as? String, "Arriving Thursday")
        XCTAssertNotNil((fields(o)["handoff"] as? String)?.range(of: "Shipped with UPS Tracking ID: 1Z999AA10123456784"))
        let r = rows(o)
        XCTAssertEqual(r.count, 1)
        XCTAssertEqual(r[0]["day"] as? String, "Tuesday, December 1")
        XCTAssertEqual(r[0]["message"] as? String, "Package arrived at a carrier facility")
        let items = o.read["items"] as? [[String: Any]] ?? []
        XCTAssertEqual(items.map { $0["asin"] as? String }, ["B000000001"])
        XCTAssertEqual(items.first?["name"] as? String, "Titanium Drill Bit Set, 21-Piece")
        XCTAssertTrue(o.read["text"] is NSNull)
        XCTAssertEqual(o.read["url"] as? String, "https://www.amazon.com/progress-tracker/package?orderId=111-0000000-0000001&shipmentId=Abc")
        let title = try await web.evaluateJavaScript("document.title") as? String
        XCTAssertNotEqual(title, "pressed")
    }

    func testAmazonOrderPageFindsItsTrackLink() async throws {
        let o = try await read("""
        <div data-component="purchasedItems"><a href="/dp/B000000001">Titanium Drill Bit Set</a></div>
        <a href="/dp/B000000009">Buy it again pick</a>
        <a href="/progress-tracker/package?orderId=111-0000000-0000001&shipmentId=Abc">Track package</a>
        """, at: "https://www.amazon.com/your-orders/order-details?orderID=111-0000000-0000001", with: "amazon-order")
        XCTAssertEqual(o.links["trackLink"], "https://www.amazon.com/progress-tracker/package?orderId=111-0000000-0000001&shipmentId=Abc")
        XCTAssertEqual((o.read["items"] as? [[String: Any]])?.map { $0["asin"] as? String }, ["B000000001"])
    }

    func testAmazonSignInIsAWall() async throws {
        let o = try await read("<form><input type=email> Sign in</form>", at: "https://www.amazon.com/ap/signin?openid.return_to=x", with: "amazon-order")
        XCTAssertEqual(o.wall, "signed_out")
        XCTAssertTrue(rows(o).isEmpty)
    }

    func testProfileMatching() throws {
        let (_, tracker) = try profile("amazon-tracker")
        XCTAssertTrue(tracker.matches(URL(string: "https://www.amazon.com/progress-tracker/package?orderId=1")!))
        XCTAssertFalse(tracker.matches(URL(string: "https://www.amazon.com/your-orders/order-details?orderID=1")!))
        XCTAssertFalse(tracker.matches(URL(string: "https://notamazon.com/progress-tracker/")!))
        XCTAssertTrue(tracker.signedIn)
        let (_, usps) = try profile("usps")
        XCTAssertTrue(usps.matches(URL(string: "https://tools.usps.com/go/TrackConfirmAction")!))
        XCTAssertFalse(usps.signedIn)
    }
}
