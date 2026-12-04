import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { identityMutation, userQuery } from "./lib/functions";
import { sendEmail } from "./lib/email";
import { limit } from "./lib/rateLimits";
import type { MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";

const publicUser = v.object({
  _id: v.id("users"),
  email: v.optional(v.string()),
  name: v.optional(v.string()),
  imageUrl: v.optional(v.string()),
});

/**
 * Create or refresh the caller's user row from their VERIFIED token.
 * Clients call this once after sign-in and wait for it before showing
 * signed-in content.
 *
 * It takes no arguments on purpose. Identity comes only from the JWT, so a
 * client cannot claim to be someone else or set another user's profile.
 */
export const store = identityMutation({
  args: {},
  returns: v.id("users"),
  handler: async (ctx): Promise<Id<"users">> => {
    const { identity } = ctx;
    const profile = {
      email: identity.email,
      name: identity.name ?? identity.nickname,
      imageUrl: identity.pictureUrl,
    };

    const existing = await ctx.db
      .query("users")
      .withIndex("by_token", (q) =>
        q.eq("tokenIdentifier", identity.tokenIdentifier),
      )
      .unique();

    if (existing !== null) {
      await ctx.db.patch("users", existing._id, profile);
      return existing._id;
    }
    await limit(ctx, "newUser"); // global, not per user
    const userId = await ctx.db.insert("users", {
      tokenIdentifier: identity.tokenIdentifier,
      clerkUserId: identity.subject,
      ...profile,
    });
    // Transactional welcome. A no-op until SES is configured, and never blocks sign-up.
    if (profile.email) {
      await sendEmail(ctx, { to: profile.email, userId, template: "welcome", data: { name: profile.name } });
    }
    return userId;
  },
});

/** The caller's own profile. There is no endpoint that reads another user. */
export const me = userQuery({
  args: {},
  returns: publicUser,
  handler: async (ctx) => {
    const { _id, email, name, imageUrl } = ctx.user;
    return { _id, email, name, imageUrl };
  },
});

// ---------------------------------------------------------------------------
// Internal: only reachable from http.ts after the webhook signature checks out.
// ---------------------------------------------------------------------------

export const upsertFromClerk = internalMutation({
  args: {
    clerkUserId: v.string(),
    tokenIdentifier: v.string(),
    email: v.optional(v.string()),
    name: v.optional(v.string()),
    imageUrl: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("users")
      .withIndex("by_clerk_user_id", (q) => q.eq("clerkUserId", args.clerkUserId))
      .unique();
    if (existing === null) {
      await ctx.db.insert("users", args);
    } else {
      const { email, name, imageUrl } = args;
      await ctx.db.patch("users", existing._id, { email, name, imageUrl });
    }
    return null;
  },
});

export const deleteFromClerk = internalMutation({
  args: { clerkUserId: v.string() },
  returns: v.null(),
  handler: async (ctx, { clerkUserId }) => {
    const user = await ctx.db
      .query("users")
      .withIndex("by_clerk_user_id", (q) => q.eq("clerkUserId", clerkUserId))
      .unique();
    if (user === null) return null;
    await deleteUserData(ctx, user._id);
    await ctx.db.delete("users", user._id);
    return null;
  },
});

/** Remove everything a user owns. Add every new owned table here. */
async function deleteUserData(ctx: MutationCtx, userId: Id<"users">) {
  const notes = await ctx.db
    .query("notes")
    .withIndex("by_owner", (q) => q.eq("ownerId", userId))
    .collect();
  for (const note of notes) await ctx.db.delete("notes", note._id);
  // Email history is personal data. Suppressions stay (they prevent emailing this address again).
  const emails = await ctx.db
    .query("emailLog")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  for (const e of emails) await ctx.db.delete("emailLog", e._id);
}
