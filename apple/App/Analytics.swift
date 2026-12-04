import Foundation
import PostHog

/// Product analytics (PostHog). Off when `PostHogProjectToken` is empty.
///
/// Privacy defaults: users are identified by their Clerk user id only (the
/// same id the web app and the backend's `track()` use), never email or name.
/// Session replay stays off.
@MainActor
enum Analytics {
  private(set) static var isEnabled = false

  static func setUp() {
    guard let token = info("PostHogProjectToken"), token.hasPrefix("phc_") else { return }
    let host = "https://" + (info("PostHogHost") ?? "eu.i.posthog.com")
    let config = PostHogConfig(projectToken: token, host: host)
    config.personProfiles = .identifiedOnly
    config.captureScreenViews = false  // SwiftUI screen names aren't meaningful; capture your own events
    #if os(iOS)
      config.sessionReplay = false  // replay is iOS-only; keep it off unless you add masking rules
    #endif
    PostHogSDK.shared.setup(config)
    #if DEBUG
      let environment = "development"
    #else
      let environment = "production"
    #endif
    // Lets several products and environments share one PostHog project.
    PostHogSDK.shared.register(["product": info("AppSlug") ?? "starter", "environment": environment])
    isEnabled = true
  }

  static func identify(_ userId: String) {
    guard isEnabled else { return }
    PostHogSDK.shared.identify(userId)
  }

  static func reset() {
    guard isEnabled else { return }
    PostHogSDK.shared.reset()
  }

  /// Use for meaningful product events. Never send user content or PII in `properties`.
  static func capture(_ event: String, properties: [String: Any] = [:]) {
    guard isEnabled else { return }
    PostHogSDK.shared.capture(event, properties: properties)
  }

  private static func info(_ key: String) -> String? {
    guard let value = Bundle.main.object(forInfoDictionaryKey: key) as? String,
      !value.isEmpty, !value.hasPrefix("$(")
    else { return nil }
    return value
  }
}
