/**
 * Public, browser-visible config. Fails fast if a value is missing, or if
 * something that looks like a secret ended up in a VITE_ variable.
 */
const SECRET_PATTERNS = [/^sk_/, /^whsec_/, /^sk-/, /^phx_/, /^prod:|^dev:|^preview:/];

type Name =
  | "VITE_CONVEX_URL"
  | "VITE_CLERK_PUBLISHABLE_KEY"
  | "VITE_POSTHOG_PROJECT_TOKEN"
  | "VITE_POSTHOG_HOST"
  | "VITE_APP_SLUG";

function read(name: Name, required = true): string {
  const value = (import.meta.env[name] as string | undefined) ?? "";
  if (!value && required) throw new Error(`${name} is not set. Run \`pnpm env:sync\`.`);
  if (SECRET_PATTERNS.some((p) => p.test(value))) {
    throw new Error(`${name} looks like a secret. Never ship secrets to the browser.`);
  }
  return value;
}

const posthogToken = read("VITE_POSTHOG_PROJECT_TOKEN", false);
if (posthogToken && !posthogToken.startsWith("phc_")) {
  throw new Error("VITE_POSTHOG_PROJECT_TOKEN must be a phc_ project token.");
}

export const env = {
  convexUrl: read("VITE_CONVEX_URL"),
  clerkPublishableKey: read("VITE_CLERK_PUBLISHABLE_KEY"),
  /** Optional. Analytics is off when empty. */
  posthogToken,
  /** PostHog region ingest host, e.g. https://eu.i.posthog.com. Used to derive the UI host. */
  posthogHost: read("VITE_POSTHOG_HOST", false) || "https://eu.i.posthog.com",
  appSlug: read("VITE_APP_SLUG", false) || "starter",
  isDev: import.meta.env.DEV,
};
