import ClerkKit
import Combine
@preconcurrency import ConvexMobile
import Foundation
import Observation

/// Mirrors the BACKEND's view of auth: "ready" only after Convex has
/// accepted the Clerk token and the caller's user row exists.
@MainActor
@Observable
final class Session {
  enum Phase: Equatable {
    case loading
    case signedOut
    case syncing
    case ready
    case failed(String)
  }

  private(set) var phase: Phase = .loading
  @ObservationIgnored private var cancellable: AnyCancellable?

  init() {
    cancellable = Backend.client.authState
      .receive(on: DispatchQueue.main)
      .sink { [weak self] state in
        MainActor.assumeIsolated { self?.handle(state) }
      }
  }

  private func handle(_ state: AuthState<String>) {
    switch state {
    case .loading:
      phase = .loading
    case .unauthenticated:
      if phase == .ready { Analytics.reset() }  // next person on this device starts anonymous
      phase = .signedOut
    case .authenticated:
      Task { await storeUser() }
    }
  }

  func storeUser() async {
    phase = .syncing
    do {
      // Takes no arguments. The backend builds the user from the verified token.
      let _: String = try await Backend.client.mutation("users:store")
      // The user may have signed out while this was in flight.
      if phase == .syncing {
        phase = .ready
        // Same id the web app and the backend's track() use.
        if let userId = Clerk.shared.user?.id { Analytics.identify(userId) }
      }
    } catch let error as ClientError {
      if phase == .syncing { phase = .failed(error.userMessage) }
    } catch {
      if phase == .syncing { phase = .failed("Couldn't reach the server.") }
    }
  }
}
