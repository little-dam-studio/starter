import ClerkConvex
@preconcurrency import ConvexMobile
import Foundation

/// The single connection to the backend. Every read and write goes through
/// Convex, authenticated with Clerk's short-lived session token, which
/// ClerkConvex refreshes automatically.
@MainActor
enum Backend {
  /// Lazy: created on first use, which is after `Clerk.configure` in StarterApp.init.
  static let client = ConvexClientWithAuth(
    deploymentUrl: AppConfig.convexURL,
    authProvider: ClerkConvexAuthProvider()
  )
}

extension ClientError {
  /// A safe, user-facing message. Server details are never shown.
  var userMessage: String {
    struct Payload: Decodable {
      let code: String?
      let message: String?
    }
    if case .ConvexError(let data) = self,
      let json = data.data(using: .utf8),
      let message = (try? JSONDecoder().decode(Payload.self, from: json))?.message
    {
      return message
    }
    return "Something went wrong. Please try again."
  }
}
