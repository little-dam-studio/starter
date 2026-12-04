/**
 * Example of a user-owned resource. Every read is filtered by the caller's
 * id, and every write checks ownership first. Copy this file when you add a
 * new private table.
 */
import { v } from "convex/values";
import { getOwned, userMutation, userQuery } from "./lib/functions";
import { appError } from "./lib/errors";
import { track } from "./lib/analytics";
import { limit } from "./lib/rateLimits";

const MAX_BODY = 10_000;
const PAGE = 100;

const note = v.object({
  _id: v.id("notes"),
  _creationTime: v.number(),
  body: v.string(),
});

function cleanBody(body: string) {
  const trimmed = body.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_BODY) {
    throw appError("INVALID_INPUT", `Note must be 1–${MAX_BODY} characters.`);
  }
  return trimmed;
}

export const list = userQuery({
  args: {},
  returns: v.array(note),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("notes")
      .withIndex("by_owner", (q) => q.eq("ownerId", ctx.user._id))
      .order("desc")
      .take(PAGE);
    // Return an explicit shape. Never spread whole documents to clients,
    // or new internal fields would leak.
    return rows.map(({ _id, _creationTime, body }) => ({ _id, _creationTime, body }));
  },
});

export const create = userMutation({
  args: { body: v.string() },
  returns: v.id("notes"),
  handler: async (ctx, { body }) => {
    await limit(ctx, "createNote", ctx.user._id);
    const noteId = await ctx.db.insert("notes", {
      ownerId: ctx.user._id, // owner is ALWAYS the caller, never an argument
      body: cleanBody(body),
    });
    // Analytics: counts and metadata only, never the note's content.
    await track(ctx, ctx.user, "note_created", { length: body.trim().length });
    return noteId;
  },
});

export const update = userMutation({
  args: { noteId: v.id("notes"), body: v.string() },
  returns: v.null(),
  handler: async (ctx, { noteId, body }) => {
    await getOwned(ctx, "notes", noteId, ctx.user);
    await ctx.db.patch("notes", noteId, { body: cleanBody(body) });
    return null;
  },
});

export const remove = userMutation({
  args: { noteId: v.id("notes") },
  returns: v.null(),
  handler: async (ctx, { noteId }) => {
    await getOwned(ctx, "notes", noteId, ctx.user);
    await ctx.db.delete("notes", noteId);
    return null;
  },
});
