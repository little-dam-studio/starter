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
    APP_NAME: v.optional(v.string()),
    // Email via Amazon SES (optional; set by `pnpm email:setup`). Sending is a no-op until these exist.
    AWS_SES_REGION: v.optional(v.string()),
    AWS_SES_ACCESS_KEY_ID: v.optional(v.string()),
    AWS_SES_SECRET_ACCESS_KEY: v.optional(v.string()),
    EMAIL_CONFIGURATION_SET: v.optional(v.string()),
    // "App <notifications@mail.littledam.com>": receipts, security, account mail.
    EMAIL_FROM_TRANSACTIONAL: v.optional(v.string()),
    // "App <news@myapp.com>": newsletters, changelogs, announcements (unsubscribable).
    EMAIL_FROM_PRODUCT: v.optional(v.string()),
    // SNS topic that delivers this product's SES bounce/complaint/delivery events.
    EMAIL_SNS_TOPIC_ARN: v.optional(v.string()),
    // Random secret that signs one-click unsubscribe links.
    EMAIL_UNSUBSCRIBE_SECRET: v.optional(v.string()),
  },
});

app.use(rateLimiter);

export default app;
