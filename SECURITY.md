# Security model

One backend (Convex) holds all data and all secrets. Clients (web, iOS, macOS)
only display data and send requests. They never hold a secret and never decide
who may see what.

```
 web (Vite SPA) ─┐                         ┌─ Clerk: issues short-lived session JWTs (aud: "convex")
 iOS / macOS ────┼── Clerk JWT over WSS ──▶│
                 │                         └─ Convex: verifies JWT → runs function → checks ownership
                 └── public keys only           secrets live here only (`npx convex env set`)
```

## Where each value lives

| Value | Where | Secret? |
| --- | --- | --- |
| `CLERK_PUBLISHABLE_KEY` (`pk_…`) | web `.env.local`, apple `Local.xcconfig` | No, public by design |
| `CONVEX_URL` | web `.env.local`, apple `Local.xcconfig` | No |
| `CLERK_JWT_ISSUER_DOMAIN` | Convex deployment env | No, but server-side |
| `CLERK_WEBHOOK_SECRET`, third-party API keys | Convex deployment env **only** | **Yes** |
| `CLERK_SECRET_KEY` | Not used anywhere. Nothing in this repo needs it | **Yes** |
| `CONVEX_DEPLOY_KEY` | CI secret store only (for `convex deploy`) | **Yes** |

Every `.env*` file except `.env.example` is git-ignored, as is `apple/Config/Local.xcconfig`.
`pnpm env:sync` copies only the two public values into the clients and refuses anything else.

## Guarantees and what enforces them

1. **No anonymous access.** Every public function is built with `userQuery`,
   `userMutation`, `identityMutation`, or `userAction` (`backend/convex/lib/functions.ts`).
   These throw `UNAUTHENTICATED` unless Convex has verified a Clerk JWT
   (signature, issuer, `aud: "convex"`, expiry).
   *Enforced by:* an ESLint rule that blocks importing raw `query` / `mutation` / `action`.
2. **Tenant isolation.** Owned rows carry `ownerId`. Reads go through
   `withIndex("by_owner", q => q.eq("ownerId", ctx.user._id))`. Writes call
   `getOwned()`, which returns the same `NOT_FOUND` for "doesn't exist" and
   "not yours", so ids can't be probed.
   *Enforced by:* `backend/convex/isolation.test.ts` (user A vs. user B).
3. **Identity comes from the token, never from arguments.** `users.store`
   takes no arguments. `ownerId` is always set from `ctx.user`, never from input.
4. **Explicit return shapes.** Every function has a `returns` validator, and
   handlers return picked fields rather than whole documents, so new internal
   fields don't leak.
5. **Backend-only code is `internal*`.** Webhook handlers and future crons or
   jobs can't be called by clients. You can check this on the live deployment:
   the function spec lists them as `internal`.
6. **Webhooks are signature-verified** (Svix HMAC + timestamp, which blocks
   replays). Without `CLERK_WEBHOOK_SECRET` the endpoint returns 503 instead of
   accepting anything.
7. **Secrets never ship to clients, and never reach git.** `web/src/env.ts` and
   `AppConfig.swift` reject secret-looking values at startup.
   `web/scripts/check-bundle.mjs` scans the production bundle. A pre-commit hook
   (`scripts/scan-secrets.mjs`, enabled by `pnpm install`) blocks keys and env files
   before they're committed. CI runs gitleaks, and GitHub push protection is on.
8. **Browser hardening.** `web/Caddyfile` (the production web server) sets a
   strict CSP that allows exactly this app's Clerk and Convex hosts, plus HSTS,
   `frame-ancestors 'none'`, and nosniff. ESLint bans `dangerouslySetInnerHTML`.
   The container runs as a non-root user.
9. **Native hardening.** App Sandbox, Hardened Runtime, and default ATS (HTTPS
   only). Clerk stores its session in the Keychain.
10. **Rate limiting** (`backend/convex/lib/rateLimits.ts`). Every
    `userMutation` / `userAction` charges a per-user `userWrite` budget
    automatically. `users.store` has its own limit, and new-account creation has
    a global cap against bot waves. Costly features add a named limit with
    `limit(ctx, "name", ctx.user._id)`. Over the limit, clients get
    `RATE_LIMITED` with `retryAfter`.
    *Enforced by:* the rate-limit tests in `isolation.test.ts`.
    Layers below this: Clerk's attack protection (account lockout, bot
    detection) on sign-in, and Cloudflare's proxy/WAF in front of the web app.

11. **Privacy-minded analytics.** PostHog identifies users by Clerk user id only, never email
    or name. `track()` properties are counts and metadata, never user content. Session replay is
    off, and masks all inputs if you turn it on (web). Do Not Track is respected, and IPs are
    anonymized in the PostHog project. Only the write-only `phc_` token ships to clients. A `phx_`
    personal API key is rejected by the env checks, the bundle scan and the pre-commit hook.

12. **Email can't be abused.** No public function takes a recipient or content. Mail is sent only from
    backend code with typed templates, where every interpolated value is HTML-escaped and subjects
    are forced to one line (no header injection). SES events are accepted only from the configured
    SNS topic with a valid AWS signature (certificate host checked, replays rejected). Unsubscribe
    links are HMAC-signed, and only a POST unsubscribes, so link scanners can't. Each product gets its
    own least-privilege SES key in its Convex env.

## Checklist when you add a feature

- [ ] New private table → add `ownerId: v.id("users")` and an index starting with `ownerId`.
- [ ] New functions → use `userQuery` / `userMutation`, add `args` and `returns` validators, and call `getOwned()` before every write.
- [ ] Need a third-party API (OpenRouter, Stripe, Resend…)? Call it from a `userAction` or `internalAction`, put the key in `convex.config.ts` `env` and `npx convex env set`, and read it through `env` from `_generated/server`. Add a named rate limit for it (start from `expensiveCall`).
- [ ] Anything costly or abusable (email, SMS, LLM, public posts) → a named limit in `rateLimits.ts`.
- [ ] Add the table to `deleteUserData()` in `users.ts`.
- [ ] Add an A-vs-B block to `isolation.test.ts`.
- [ ] `pnpm check` passes.

## Production (`pnpm ship`)

`pnpm ship --domain <domain>` sets up the Clerk production instance (passwordless, `aud: "convex"`,
iOS app registered), the Convex prod deployment with the production issuer, and Railway
with only public build variables. It writes DNS to Cloudflare: Clerk records DNS-only, and the
site proxied when the zone's SSL mode is "Full".

- The Cloudflare API token lives in the macOS Keychain (item name from `cloudflareKeychainService`),
  never in a file. Scope it to Zone:DNS:Edit + Zone Settings:Read on your product zones only.
- Google sign-in is off in production until you add your own Google OAuth credentials in Clerk.
- Production Convex deployments redact server error details. Dev ones show stack traces.
- Review the numbers in `rateLimits.ts` before a launch. Raise `newUser` if you expect a spike.

## Reporting a vulnerability

Found a security issue in this template? Please don't open a public issue. Use
GitHub's **Report a vulnerability** button (Security tab → Advisories), and we'll
fix it before disclosing.
