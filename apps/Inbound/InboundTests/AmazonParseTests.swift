import XCTest
@testable import Inbound

/// The Amazon page reader's text rules, with a fixed "now" (Tuesday, December 1, 2026, 3 PM New York).
final class AmazonParseTests: XCTestCase {
    var cal = Calendar(identifier: .gregorian)
    var now = Date()

    override func setUp() {
        cal.timeZone = TimeZone(identifier: "America/New_York")!
        now = cal.date(from: DateComponents(year: 2026, month: 12, day: 1, hour: 15))!
    }

    private func ymd(_ d: Date?) -> String? {
        guard let d else { return nil }
        let c = cal.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
    }

    private func read(primary: String?, secondary: String? = nil, text: String = "", events: [AmazonPageRead.RawEvent] = [], items: [AmazonPageRead.RawItem] = [],
                      url: String = "https://www.amazon.com/progress-tracker/package?orderId=113-1&shipmentId=Abc&packageIndex=0&ref_=x") -> AmazonPageRead {
        AmazonPageRead(url: url, title: "Track package", primary: primary, secondary: secondary, text: text, events: events, items: items, trackLink: nil)
    }

    func testDays() {
        XCTAssertEqual(ymd(AmazonParse.dayIn("Arriving today", now: now, calendar: cal, preferPast: false)), "2026-12-01")
        XCTAssertEqual(ymd(AmazonParse.dayIn("Arriving tomorrow", now: now, calendar: cal, preferPast: false)), "2026-12-02")
        XCTAssertEqual(ymd(AmazonParse.dayIn("Arriving Thursday", now: now, calendar: cal, preferPast: false)), "2026-12-03")
        XCTAssertEqual(ymd(AmazonParse.dayIn("Delivered Sunday", now: now, calendar: cal, preferPast: true)), "2026-11-29")
        XCTAssertEqual(ymd(AmazonParse.dayIn("Now expected December 4", now: now, calendar: cal, preferPast: false)), "2026-12-04")
        XCTAssertEqual(ymd(AmazonParse.dayIn("Arriving Jan 3", now: now, calendar: cal, preferPast: false)), "2027-01-03")
        XCTAssertEqual(ymd(AmazonParse.dayIn("Delivered Nov 28", now: now, calendar: cal, preferPast: true)), "2026-11-28")
        XCTAssertNil(AmazonParse.dayIn("Shipped", now: now, calendar: cal, preferPast: false))
    }

    func testWindow() {
        XCTAssertEqual(AmazonParse.window(in: "Arriving today between 11 AM and 3 PM"), "11:00–15:00")
        XCTAssertEqual(AmazonParse.window(in: "7:30am - 11am"), "07:30–11:00")
        XCTAssertEqual(AmazonParse.window(in: "12 PM – 4 PM"), "12:00–16:00")
        XCTAssertNil(AmazonParse.window(in: "Arriving today by 10 PM"))
    }

    func testArriving() {
        let u = AmazonParse.update(from: read(primary: "Arriving Thursday", secondary: "Between 11 AM and 3 PM"), now: now, calendar: cal)
        XCTAssertEqual(u.status, "in_transit")
        XCTAssertEqual(u.eta_date, "2026-12-03")
        XCTAssertEqual(u.eta_window, "11:00–15:00")
        XCTAssertEqual(u.track_url, "https://www.amazon.com/progress-tracker/package?orderId=113-1&shipmentId=Abc&packageIndex=0")
        XCTAssertNil(u.delivered_at)
    }

    func testDeliveredUsesEventTime() {
        let events = [
            AmazonPageRead.RawEvent(day: "Tuesday, December 1", time: "1:42 PM", message: "Delivered", location: "Fairmont, WV"),
            AmazonPageRead.RawEvent(day: "Tuesday, December 1", time: "7:12 AM", message: "Out for delivery", location: "Fairmont, WV"),
        ]
        let u = AmazonParse.update(from: read(primary: "Delivered today", events: events), now: now, calendar: cal)
        XCTAssertEqual(u.status, "delivered")
        XCTAssertEqual(u.delivered_at, "2026-12-01T18:42:00Z")
        XCTAssertNil(u.eta_date)
        XCTAssertEqual(u.events?.count, 2)
        XCTAssertEqual(u.events?.last?.status, "out_for_delivery")
        XCTAssertEqual(u.events?.last?.timestamp, "2026-12-01T12:12:00Z")
    }

    func testStatusFromTextWhenNoHeadline() {
        let u = AmazonParse.update(from: read(primary: nil, text: "Your Orders\nOut for delivery\nTrack package"), now: now, calendar: cal)
        XCTAssertEqual(u.status, "out_for_delivery")
        XCTAssertEqual(u.status_text, "Out for delivery")
    }

    func testCarrierHandoff() {
        XCTAssertTrue(AmazonParse.handoff(in: "Shipped with UPS\nTracking ID: 1Z999AA10123456784")! == ("ups", "1Z999AA10123456784"))
        XCTAssertTrue(AmazonParse.handoff(in: "Delivery by USPS\nTracking ID: 9400408296489649831951")! == ("usps", "9400408296489649831951"))
        XCTAssertNil(AmazonParse.handoff(in: "Shipped with Amazon\nTracking ID: TBA123456789000"))
        // "groups" isn't UPS.
        XCTAssertNil(AmazonParse.handoff(in: "Delivery groups\nTracking ID: 123456789012"))
    }

    func testItems() {
        let u = AmazonParse.update(from: read(primary: "Arriving tomorrow", items: [
            .init(name: "  DEWALT Titanium Drill Bit Set, 21-Piece  ", asin: "B00005RHPD", image: "https://m.media-amazon.com/images/I/abc.jpg"),
            .init(name: "Buy it again", asin: nil, image: nil),
            .init(name: "Gorilla Glue", asin: "SHORT", image: "https://evil.example.com/x.jpg"),
        ]), now: now, calendar: cal)
        XCTAssertEqual(u.items?.count, 2)
        XCTAssertEqual(u.items?[0].name, "DEWALT Titanium Drill Bit Set, 21-Piece")
        XCTAssertEqual(u.items?[0].image_url, "https://m.media-amazon.com/images/I/abc.jpg")
        XCTAssertNil(u.items?[1].asin)
        XCTAssertNil(u.items?[1].image_url)
    }

    func testWalls() {
        XCTAssertEqual(AmazonParse.wall(url: "https://www.amazon.com/ap/signin?openid=x", text: ""), .signedOut)
        XCTAssertEqual(AmazonParse.wall(url: "https://www.amazon.com/errors/validateCaptcha", text: ""), .challenge)
        XCTAssertEqual(AmazonParse.wall(url: "https://www.amazon.com/x", text: "Enter the characters you see below"), .challenge)
        XCTAssertNil(AmazonParse.wall(url: "https://www.amazon.com/progress-tracker/package?orderId=1", text: "Arriving Thursday"))
    }
}
