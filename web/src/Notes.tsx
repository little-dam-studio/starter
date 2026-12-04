import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useState, type FormEvent } from "react";
import { api } from "@starter/backend/api";

export function Notes() {
  const notes = useQuery(api.notes.list, {});
  const create = useMutation(api.notes.create);
  const remove = useMutation(api.notes.remove);
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await create({ body });
      setBody("");
    } catch (err) {
      setError(err instanceof ConvexError ? (err.data as { message: string }).message : "Something went wrong.");
    }
  }

  return (
    <section className="flex flex-col gap-4">
      <form onSubmit={onSubmit} className="flex gap-2">
        <input
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Write a note"
          maxLength={10_000}
          className="flex-1 rounded-md border border-neutral-300 bg-transparent px-3 py-2 text-sm dark:border-neutral-700"
        />
        <button
          type="submit"
          disabled={!body.trim()}
          className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-40 dark:bg-white dark:text-neutral-900"
        >
          Add
        </button>
      </form>
      {error && <p className="text-sm text-red-600">{error}</p>}

      {notes === undefined ? (
        <p className="text-sm text-neutral-500">Loading…</p>
      ) : notes.length === 0 ? (
        <p className="text-sm text-neutral-500">No notes yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-neutral-200 dark:divide-neutral-800">
          {notes.map((n) => (
            <li key={n._id} className="flex items-center justify-between gap-4 py-3">
              {/* Rendered as text, never as HTML. React escapes it. */}
              <span className="text-sm break-words">{n.body}</span>
              <button
                onClick={() => void remove({ noteId: n._id })}
                className="text-xs text-neutral-500 hover:text-red-600"
                aria-label="Delete note"
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
