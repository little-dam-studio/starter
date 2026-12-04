import Combine
@preconcurrency import ConvexMobile
import Foundation
import Observation

struct Note: Decodable, Identifiable, Hashable, Sendable {
  let id: String
  let createdAt: Double
  let body: String

  enum CodingKeys: String, CodingKey {
    case id = "_id"
    case createdAt = "_creationTime"
    case body
  }
}

@MainActor
@Observable
final class NotesModel {
  private(set) var notes: [Note]?
  var errorMessage: String?
  @ObservationIgnored private var cancellable: AnyCancellable?

  /// Live subscription. The backend only ever returns the caller's own notes.
  func start() {
    guard cancellable == nil else { return }
    cancellable = Backend.client
      .subscribe(to: "notes:list", yielding: [Note].self)
      .receive(on: DispatchQueue.main)
      .sink(
        receiveCompletion: { [weak self] completion in
          MainActor.assumeIsolated {
            if case .failure(let error) = completion { self?.errorMessage = error.userMessage }
          }
        },
        receiveValue: { [weak self] notes in
          MainActor.assumeIsolated { self?.notes = notes }
        }
      )
  }

  func stop() {
    cancellable = nil
    notes = nil
  }

  func create(_ body: String) async -> Bool {
    await perform { let _: String = try await Backend.client.mutation("notes:create", with: ["body": body]) }
  }

  func remove(_ note: Note) async {
    _ = await perform { try await Backend.client.mutation("notes:remove", with: ["noteId": note.id]) }
  }

  private func perform(_ work: () async throws -> Void) async -> Bool {
    errorMessage = nil
    do {
      try await work()
      return true
    } catch let error as ClientError {
      errorMessage = error.userMessage
    } catch {
      errorMessage = "Something went wrong."
    }
    return false
  }
}
