import rateLimiter from "@convex-dev/rate-limiter/convex.config.js";
import { defineApp } from "convex/server";
import { v } from "convex/values";

// Every server-side secret or setting is declared here and read through the
// typed `env` object from ./_generated/server. A deploy fails if a required
// one is missing on the deployment. Values live only on the Convex
// deployment (`npx convex env set ...`), never in git or in a client.
const app = defineApp({
  env: {
    CLERK_JWT_ISSUER_DOMAIN: v.string(),
    CLERK_WEBHOOK_SECRET: v.optional(v.string()),
    // Analytics (optional). The phc_ project token is write-only, not a secret.
    POSTHOG_PROJECT_TOKEN: v.optional(v.string()),
    POSTHOG_HOST: v.optional(v.string()),
    // Tags every event so several products and environments can share one PostHog project.
    APP_SLUG: v.optional(v.string()),
    APP_ENV: v.optional(v.union(v.literal("development"), v.literal("production"))),
  },
});

app.use(rateLimiter);

export default app;
