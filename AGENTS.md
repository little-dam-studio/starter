# Agent rules for this repo

These rules are security invariants. Do not relax them to make something work. Stop and ask instead.

1. All data access goes through Convex (`backend/convex`). Clients never talk to a third-party API with a secret, and never get a secret.
2. Public Convex functions use `userQuery` / `userMutation` / `identityMutation` / `userAction` from `convex/lib/functions.ts`. Never import raw `query` / `mutation` / `action`; ESLint will fail. `publicQuery` / `publicMutation` need an explicit reason in a code comment and the user's OK.
3. Every function has `args` and `returns` validators. Return picked fields, not whole documents.
4. Owned tables have `ownerId: v.id("users")` plus a `by_owner` index. Reads filter by `ctx.user._id`. Writes call `getOwned()` first. Never take an owner or user id from arguments.
5. Backend-only logic (webhooks, crons, scheduled jobs) uses `internalQuery` / `internalMutation` / `internalAction`.
6. Server secrets: declare them in `convex/convex.config.ts` `env`, set them with `npx convex env set`, and read them through `env` from `./_generated/server`. Never write them into any file in the repo, including `.env.local`.
7. Writes are rate limited automatically through the builders. Anything costly or abusable (LLM, email, SMS, public content) also gets a named limit in `convex/lib/rateLimits.ts`, called at the top of the handler. Never remove or bypass a limit to make a test pass.
8. Analytics: server events go through `track()` from `convex/lib/analytics.ts`, client events through `web/src/analytics.ts` / `apple/App/Analytics.swift`. Identify by Clerk user id only. Never send emails, names, or user content as properties. Only `phc_` project tokens may appear in clients; a `phx_` personal key is a secret.
9. Email: only via `sendEmail()` from `convex/lib/email.ts` with a template in `convex/emails/templates.ts`. Never add a public function that takes a recipient or email content. Interpolate into HTML only through `esc()`. Newsletters and updates use the `product` stream (unsubscribable); receipts and account mail use `transactional`.
10. Clients get only `VITE_CONVEX_URL` / `VITE_CLERK_PUBLISHABLE_KEY` (web) and `CONVEX_DEPLOYMENT_HOST` / `CLERK_PUBLISHABLE_KEY` (apple), plus the optional PostHog `phc_` token, via `pnpm env:sync`.
11. When you add an owned table: update `deleteUserData()` in `users.ts` and add an A-vs-B case to `isolation.test.ts`.
12. Before saying you're done: `pnpm check` passes. For web changes, also `pnpm --filter @starter/web build`. For Swift changes, `cd apple && xcodegen && xcodebuild -scheme Starter -destination 'generic/platform=iOS Simulator' build`.
