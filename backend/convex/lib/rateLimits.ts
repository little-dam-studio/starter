/**
 * Application-level rate limits (the @convex-dev/rate-limiter component).
 *
 * Applied automatically by the builders in ./functions.ts:
 *   userMutation / userAction  -> "userWrite" per user, on every call
 *   identityMutation           -> "userStore" per identity (users.store)
 *
 * Add a named limit here for anything costly or abusable (sending email,
 * calling an LLM, creating public content), then call
 * `await limit(ctx, "name", ctx.user._id)` at the top of the handler.
 *
 * Queries are not limited. They are read-only and cached, and every query
 * already requires auth. Network-level floods are handled by Convex's
 * infrastructure and Cloudflare, not here.
 *
 * Tune numbers per product. They are deliberately generous for real users
 * and hostile to scripts.
 */
import { HOUR, MINUTE, RateLimiter, type RateLimitConfig } from "@convex-dev/rate-limiter";
import { components } from "../_generated/api";
import type { ActionCtx, MutationCtx } from "../_generated/server";
import { appError } from "./errors";

const limits = {
  // Baseline for ALL writes by one user: about 2 per second sustained, bursts of 40.
  userWrite: { kind: "token bucket", rate: 120, period: MINUTE, capacity: 40 },
  // users.store runs on every sign-in and app launch.
  userStore: { kind: "token bucket", rate: 10, period: MINUTE, capacity: 10 },
  // Global brake on brand-new accounts (bot sign-up waves). Raise it at launch.
  newUser: { kind: "fixed window", rate: 300, period: HOUR },

  // Email: no inbox flooding per address, and stay well under the SES send quota.
  emailPerRecipient: { kind: "token bucket", rate: 20, period: HOUR, capacity: 5 },
  emailGlobal: { kind: "token bucket", rate: 600, period: MINUTE, capacity: 100 },

  // ---- Feature limits -----------------------------------------------------
  createNote: { kind: "token bucket", rate: 30, period: MINUTE, capacity: 10 },
  // Template for paid third-party calls (LLMs, email, SMS) from actions.
  expensiveCall: { kind: "token bucket", rate: 30, period: HOUR, capacity: 5 },
} satisfies Record<string, RateLimitConfig>;

export const rateLimiter = new RateLimiter(components.rateLimiter, limits);
export type RateLimitName = keyof typeof limits;

/**
 * Consume one unit of `name` for `key` (usually the user id). Throws
 * RATE_LIMITED with `retryAfter` (ms) when exhausted. Omit `key` for a
 * global limit.
 */
export async function limit(
  ctx: MutationCtx | ActionCtx,
  name: RateLimitName,
  key?: string,
  count = 1,
) {
  // Every name above is a predefined limit with the same options shape; the
  // cast only helps the library's conditional types resolve for a union.
  const { ok, retryAfter } = await rateLimiter.limit(ctx, name as "userWrite", { key, count });
  if (!ok) {
    const seconds = Math.ceil(retryAfter / 1000);
    throw appError("RATE_LIMITED", `Too many requests. Try again in ${seconds}s.`, {
      retryAfter,
    });
  }
}
