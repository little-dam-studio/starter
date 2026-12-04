/**
 * Server-side analytics: the one place the backend talks to PostHog.
 * Call `track()` from lib/analytics.ts in mutations. Events are sent from this
 * internal action, so they only go out if the mutation commits, and
 * ad-blockers can't drop them.
 */
import { v } from "convex/values";
import { env, internalAction } from "./_generated/server";

export const send = internalAction({
  args: {
    event: v.string(),
    distinctId: v.string(),
    properties: v.record(v.string(), v.union(v.string(), v.number(), v.boolean(), v.null())),
  },
  returns: v.null(),
  handler: async (_ctx, { event, distinctId, properties }) => {
    const token = env.POSTHOG_PROJECT_TOKEN;
    if (!token) return null;
    const host = (env.POSTHOG_HOST ?? "eu.i.posthog.com").replace(/^https?:\/\//, "").replace(/\/$/, "");
    const res = await fetch(`https://${host}/i/v0/e/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: token,
        event,
        distinct_id: distinctId,
        properties: {
          ...properties,
          product: env.APP_SLUG ?? null,
          environment: env.APP_ENV ?? "development",
          $lib: "convex",
        },
      }),
    });
    // Analytics must never break the app: log and move on.
    if (!res.ok) console.warn(`PostHog capture failed: ${res.status}`);
    return null;
  },
});
