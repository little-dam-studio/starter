import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  // One row per Clerk user. Rows are created only from the verified JWT
  // (users.store) or from a signature-verified Clerk webhook. Client-supplied
  // profile data is never trusted.
  users: defineTable({
    // `${issuer}|${subject}`: unique across identity providers.
    tokenIdentifier: v.string(),
    // Clerk user id (`user_...`), used to match webhook events.
    clerkUserId: v.string(),
    email: v.optional(v.string()),
    name: v.optional(v.string()),
    imageUrl: v.optional(v.string()),
  })
    .index("by_token", ["tokenIdentifier"])
    .index("by_clerk_user_id", ["clerkUserId"]),

  // Example user-owned resource. Copy this pattern for every private table:
  // an `ownerId` field plus an index that starts with it.
  notes: defineTable({
    ownerId: v.id("users"),
    body: v.string(),
  }).index("by_owner", ["ownerId"]),
});
