/**
 * THE ONLY PLACE raw `query` / `mutation` / `action` may be imported.
 * (ESLint enforces this: see eslint.config.js.)
 *
 * Every public function goes through one of these builders, so a function
 * cannot forget to check auth:
 *
 *   userQuery                  signed in and synced; `ctx.user` is the caller's row
 *   userMutation               same, plus the per-user "userWrite" rate limit
 *   identityMutation           signed in, "userStore" rate limit; only `users.store` uses it
 *   userAction                 signed in, "userWrite" rate limit; `ctx.identity` set (no db in actions)
 *   publicQuery / publicMutation  NO AUTH. Only for intentionally public data.
 *                                 Every use must be justified in review.
 *
 * Use internalQuery / internalMutation / internalAction (from
 * ../_generated/server) for anything only the backend itself may call:
 * webhooks, crons, scheduled jobs. Clients cannot reach internal functions.
 */
import {
  customAction,
  customCtx,
  customMutation,
  customQuery,
} from "convex-helpers/server/customFunctions";
import type { UserIdentity } from "convex/server";
import {
  action,
  mutation,
  query,
  type QueryCtx,
} from "../_generated/server";
import type { Doc, Id, TableNames } from "../_generated/dataModel";
import { appError } from "./errors";
import { limit } from "./rateLimits";

async function requireIdentity(ctx: {
  auth: { getUserIdentity(): Promise<UserIdentity | null> };
}): Promise<UserIdentity> {
  const identity = await ctx.auth.getUserIdentity();
  if (identity === null) throw appError("UNAUTHENTICATED");
  return identity;
}

async function requireUser(ctx: QueryCtx) {
  const identity = await requireIdentity(ctx);
  const user = await ctx.db
    .query("users")
    .withIndex("by_token", (q) =>
      q.eq("tokenIdentifier", identity.tokenIdentifier),
    )
    .unique();
  // Clients call `users.store` right after sign-in and wait for it.
  if (user === null) throw appError("USER_NOT_SYNCED");
  return { identity, user };
}

export const userQuery = customQuery(query, customCtx(requireUser));

export const userMutation = customMutation(
  mutation,
  customCtx(async (ctx) => {
    const caller = await requireUser(ctx);
    await limit(ctx, "userWrite", caller.user._id);
    return caller;
  }),
);

export const identityMutation = customMutation(
  mutation,
  customCtx(async (ctx) => {
    const identity = await requireIdentity(ctx);
    await limit(ctx, "userStore", identity.tokenIdentifier);
    return { identity };
  }),
);

export const userAction = customAction(
  action,
  customCtx(async (ctx) => {
    const identity = await requireIdentity(ctx);
    await limit(ctx, "userWrite", identity.tokenIdentifier);
    return { identity };
  }),
);

/** No auth check. Think twice; prefer userQuery. */
export const publicQuery = query;
/** No auth check. Think twice; prefer userMutation. */
export const publicMutation = mutation;

type OwnedTable = {
  [T in TableNames]: Doc<T> extends { ownerId: Id<"users"> } ? T : never;
}[TableNames];

/**
 * Load a document by id, but only if `user` owns it.
 *
 * A missing document and someone else's document give the SAME error, so
 * a caller cannot probe which ids exist.
 */
export async function getOwned<T extends OwnedTable>(
  ctx: QueryCtx,
  table: T,
  id: Id<T>,
  user: Doc<"users">,
): Promise<Doc<T>> {
  const doc = await ctx.db.get(table, id);
  if (doc === null || (doc as unknown as { ownerId: Id<"users"> }).ownerId !== user._id) {
    throw appError("NOT_FOUND");
  }
  return doc;
}
