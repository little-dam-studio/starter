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

  // Every email the backend sends, with its delivery outcome (from SES events).
  emailLog: defineTable({
    to: v.string(),
    userId: v.optional(v.id("users")),
    stream: v.union(v.literal("transactional"), v.literal("product")),
    template: v.string(),
    status: v.union(
      v.literal("queued"),
      v.literal("sent"),
      v.literal("delivered"),
      v.literal("bounced"),
      v.literal("complained"),
      v.literal("failed"),
      v.literal("suppressed"),
      v.literal("rate_limited"),
      v.literal("skipped"), // SES not configured (e.g. local dev)
    ),
    sesMessageId: v.optional(v.string()),
    attempts: v.number(),
    error: v.optional(v.string()),
  })
    .index("by_message_id", ["sesMessageId"])
    .index("by_user", ["userId"]),

  // Addresses we must not email. Bounces and complaints block every stream.
  // An unsubscribe only blocks the "product" stream (newsletters, updates).
  emailSuppressions: defineTable({
    email: v.string(), // lowercased
    reason: v.union(v.literal("bounce"), v.literal("complaint"), v.literal("unsubscribe")),
  }).index("by_email", ["email"]),

  // Example user-owned resource. Copy this pattern for every private table:
  // an `ownerId` field plus an index that starts with it.
  notes: defineTable({
    ownerId: v.id("users"),
    body: v.string(),
  }).index("by_owner", ["ownerId"]),
});
