/**
 * Product analytics (PostHog). Off when VITE_POSTHOG_PROJECT_TOKEN is empty.
 *
 * Events go to `/ingest` on our OWN origin. Caddy (production) and Vite (dev)
 * proxy them to PostHog, so ad-blockers don't drop them and the CSP stays 'self'.
 *
 * Privacy defaults: users are identified by their Clerk user id only (no email
 * or name), Do Not Track is respected, IPs are anonymized in the PostHog
 * project, and session replay masks every input if you turn it on.
 */
import posthog from "posthog-js";
import { env } from "./env";

export const analyticsEnabled = Boolean(env.posthogToken);

if (analyticsEnabled) {
  posthog.init(env.posthogToken, {
    api_host: `${window.location.origin}/ingest`,
    ui_host: env.posthogHost.replace(".i.posthog.com", ".posthog.com"),
    defaults: "2026-08-30",
    person_profiles: "identified_only",
    respect_dnt: true,
    session_recording: { maskAllInputs: true, maskTextSelector: "[data-private]" },
  });
  // Lets several products and environments share one PostHog project.
  posthog.register({ product: env.appSlug, environment: env.isDev ? "development" : "production" });
}

export { posthog };
