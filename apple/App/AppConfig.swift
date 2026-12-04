import Foundation

/// Public client config read from Info.plist (filled in from Config/*.xcconfig).
///
/// Everything here can be seen by anyone who downloads the app. That's fine:
/// the Clerk publishable key and the Convex URL are public. Secrets (API
/// keys, webhook secrets) live only on the Convex deployment and are used
/// inside Convex actions. The app never sees them.
enum AppConfig {
  static let clerkPublishableKey: String = {
    let key = value(for: "ClerkPublishableKey")
    precondition(
      key.hasPrefix("pk_test_") || key.hasPrefix("pk_live_"),
      "ClerkPublishableKey must be a publishable key (pk_…). Never ship a secret key."
    )
    return key
  }()

  static let convexURL: String = {
    let host = value(for: "ConvexDeploymentHost")
    precondition(host.hasSuffix(".convex.cloud"), "ConvexDeploymentHost looks wrong: \(host)")
    return "https://\(host)"
  }()

  private static func value(for key: String) -> String {
    guard
      let value = Bundle.main.object(forInfoDictionaryKey: key) as? String,
      !value.isEmpty, !value.hasPrefix("$(")
    else {
      fatalError("\(key) missing. Run `pnpm env:sync` from the repo root, then rebuild.")
    }
    return value
  }
}
