import Foundation
import Security

/// The server password lives in the Keychain, never in UserDefaults. On iPhone it sits in the
/// App Group's access group, so the widgets can read it too.
enum Keychain {
    private static let service = "dev.linger.inbound"

    private static func base(_ account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    static func read(_ account: String) -> String? {
        var q = base(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func write(_ account: String, _ value: String) {
        // Without an access group this removes the item from every group the app can see.
        SecItemDelete(base(account) as CFDictionary)
        var add = base(account)
        add[kSecValueData as String] = Data(value.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        #if os(iOS)
        add[kSecAttrAccessGroup as String] = Shared.appGroup
        #endif
        SecItemAdd(add as CFDictionary, nil)
    }

    static func delete(_ account: String) {
        SecItemDelete(base(account) as CFDictionary)
    }

    /// Moves a password saved before the widgets existed into the shared group.
    static func shareIfNeeded(_ account: String) {
        #if os(iOS)
        var q = base(account)
        q[kSecAttrAccessGroup as String] = Shared.appGroup
        guard SecItemCopyMatching(q as CFDictionary, nil) == errSecItemNotFound, let value = read(account) else { return }
        write(account, value)
        #endif
    }
}
