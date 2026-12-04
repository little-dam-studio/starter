import ClerkKit
import ClerkKitUI
import SwiftUI

struct RootView: View {
  @Environment(Session.self) private var session
  @State private var authIsPresented = false

  var body: some View {
    NavigationStack {
      content
        .navigationTitle("Starter")
        .toolbar {
          ToolbarItem(placement: .primaryAction) {
            UserButton(signedOutContent: {
              Button("Sign in") { authIsPresented = true }
            })
          }
        }
    }
    .sheet(isPresented: $authIsPresented) {
      AuthView()
    }
    .onChange(of: session.phase) { _, phase in
      if phase != .signedOut { authIsPresented = false }
    }
  }

  @ViewBuilder
  private var content: some View {
    switch session.phase {
    case .loading, .syncing:
      ProgressView()
    case .signedOut:
      ContentUnavailableView {
        Label("Signed out", systemImage: "person.crop.circle")
      } description: {
        Text("Sign in to see your notes.")
      } actions: {
        Button("Sign in") { authIsPresented = true }
          .buttonStyle(.borderedProminent)
      }
    case .ready:
      NotesView()
    case .failed(let message):
      ContentUnavailableView {
        Label("Couldn't connect", systemImage: "exclamationmark.triangle")
      } description: {
        Text(message)
      } actions: {
        Button("Try again") { Task { await session.storeUser() } }
      }
    }
  }
}
