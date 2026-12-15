import Foundation

struct APIError: LocalizedError {
    var message: String
    var status: Int = 0
    var errorDescription: String? { message }
}

/// Talks to the Inbound worker: the server password as basic auth (like the web page), or a
/// session token from Sign in with Apple, which starts with `inb_`.
struct APIClient {
    var base: URL
    /// The server password, or a session token.
    var password: String

    func get<T: Decodable>(_ path: String, as: T.Type = T.self) async throws -> T {
        try JSONDecoder.api.decode(T.self, from: try await send("GET", path))
    }

    func send<T: Decodable>(_ method: String, _ path: String, json: some Encodable, as: T.Type = T.self) async throws -> T {
        try JSONDecoder.api.decode(T.self, from: try await send(method, path, body: try JSONEncoder().encode(json)))
    }

    /// Signs a request the way every call here is signed, for callers that need the raw response.
    func authorize(_ req: inout URLRequest) {
        if password.hasPrefix("inb_") {
            req.setValue("Bearer " + password, forHTTPHeaderField: "Authorization")
        } else if !password.isEmpty {
            req.setValue("Basic " + Data("app:\(password)".utf8).base64EncodedString(), forHTTPHeaderField: "Authorization")
        }
    }

    /// Raw response body for calls whose result we don't need (or decode twice, like detail).
    @discardableResult
    func send(_ method: String, _ path: String, body: Data? = nil) async throws -> Data {
        guard let url = URL(string: path, relativeTo: base) else { throw APIError(message: "Bad address: \(path)") }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = 30
        authorize(&req)
        if let body {
            req.httpBody = body
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await URLSession.shared.data(for: req)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else {
            if code == 401 { throw APIError(message: password.hasPrefix("inb_") ? "Signed out. Sign in again." : "Wrong password", status: code) }
            // Read only "error": a 409 also carries the clashing shipment, which a [String: String] can't hold.
            struct Body: Decodable { var error: String? }
            let msg = (try? JSONDecoder().decode(Body.self, from: data))?.error
            throw APIError(message: msg ?? HTTPURLResponse.localizedString(forStatusCode: code).capitalized, status: code)
        }
        return data
    }
}
