import ClerkKit
import ClerkKitUI
import SwiftUI

@main
struct StarterApp: App {
  @State private var session: Session

  init() {
    // Must run before Backend.client is touched.
    Clerk.configure(publishableKey: AppConfig.clerkPublishableKey)
    Analytics.setUp()
    _session = State(initialValue: Session())
  }

  var body: some Scene {
    WindowGroup {
      RootView()
        .environment(session)
        .environment(Clerk.shared)
        .prefetchClerkImages()
    }
  }
}
