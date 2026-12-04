import SwiftUI

struct NotesView: View {
  @State private var model = NotesModel()
  @State private var draft = ""

  var body: some View {
    List {
      Section {
        HStack {
          TextField("Write a note", text: $draft)
            .onSubmit(add)
          Button("Add", action: add)
            .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        if let message = model.errorMessage {
          Text(message).font(.footnote).foregroundStyle(.red)
        }
      }

      Section {
        if let notes = model.notes {
          if notes.isEmpty {
            Text("No notes yet.").foregroundStyle(.secondary)
          }
          ForEach(notes) { note in
            Text(note.body)
              .swipeActions {
                Button("Delete", role: .destructive) { Task { await model.remove(note) } }
              }
              .contextMenu {
                Button("Delete", role: .destructive) { Task { await model.remove(note) } }
              }
          }
        } else {
          ProgressView()
        }
      }
    }
    .onAppear { model.start() }
    .onDisappear { model.stop() }
  }

  private func add() {
    let body = draft
    Task {
      if await model.create(body) { draft = "" }
    }
  }
}
