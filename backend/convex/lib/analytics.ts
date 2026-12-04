import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { env, type MutationCtx } from "../_generated/server";

type Props = Record<string, string | number | boolean | null>;

/**
 * Record a product event for `user` from a mutation. No-op when PostHog isn't
 * configured. The event is scheduled, so it's sent only if this mutation commits.
 *
 * The distinct id is the Clerk user id, the same id the web and Apple apps
 * identify with, so server and client events land on one person.
 * Never put emails, names, or user content in `properties`.
 */
export async function track(ctx: MutationCtx, user: Doc<"users">, event: string, properties: Props = {}) {
  if (!env.POSTHOG_PROJECT_TOKEN) return;
  await ctx.scheduler.runAfter(0, internal.analytics.send, {
    event,
    distinctId: user.clerkUserId,
    properties,
  });
}
