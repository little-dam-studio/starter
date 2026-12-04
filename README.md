# little dam starter

A starter for shipping small products fast: **one Convex backend** shared by a
**web app** and a **native iPhone/iPad/Mac app**, with **Clerk** for sign-in,
deployed to **Railway** behind **Cloudflare**, with optional **PostHog** analytics. Security comes built in: users
can only ever see their own data, every write is rate limited, and no secret
ever reaches a client.

```
backend/   Convex: schema, functions, auth, rate limits, webhooks, tests   (the only place secrets live)
web/       Vite + React SPA (Clerk + Convex React), served by Caddy on Railway
apple/     SwiftUI app for iPhone, iPad, Mac (XcodeGen, ClerkKit + ConvexMobile)
scripts/   pnpm new · pnpm ship · pnpm env:sync · secret scanning
```

Read [SECURITY.md](SECURITY.md) to see how isolation works before adding features.

## What you need

| | |
| --- | --- |
| Accounts (free tiers are fine) | [Convex](https://convex.dev), [Clerk](https://clerk.com), [Railway](https://railway.com), [Cloudflare](https://cloudflare.com) for DNS |
| Tools | Node 22+, `corepack enable` (pnpm), `brew install xcodegen railway` |
| Apple apps (optional) | Xcode, plus an Apple Developer account to run on real devices |

Log in once on your machine:

```sh
npx convex login
npx -y clerk@latest auth login
railway login                     # only needed to ship
```

## Start a project (about 20 seconds)

```sh
git clone <this repo> starter && cd starter
pnpm install
pnpm new my-idea "My Idea"        # add --github to create a private GitHub repo too
cd ../my-idea
pnpm dev                          # backend + web on http://localhost:5173
pnpm ios                          # opens Xcode: run on iPhone or My Mac
```

The first `pnpm new` asks for a few personal defaults: your Convex team, a bundle id
prefix like `com.yourname`, and your Apple Team ID. It saves them to
`starter.config.json`, which is git-ignored. See `starter.config.example.json`.

Each `pnpm new` creates a sibling folder with its own **Clerk app**: passwordless,
with the token claim Convex needs, and the iOS app registered. It also gets its own
**Convex project** with functions pushed, client env files filled in, dependencies
installed, the Xcode project generated, tests run, and a first commit. If it stops
halfway, re-run the same command and it resumes.

Test sign-in without real email: any `+clerk_test` address (e.g. `you+clerk_test@example.com`)
with code **424242**.

**Keep your product repos private.** This template is public; the projects you make from it
hold your business logic and production setup.

## Ship to production

Run this inside a project created with `pnpm new`:

```sh
pnpm ship --domain myidea.com     # first time: Clerk prod + Convex prod + Railway + Cloudflare DNS
pnpm ship                         # every deploy after that
pnpm ship --status                # Clerk / domain verification progress
pnpm ship --domain x.com --dry-run
```

To let `ship` write DNS records for you, create a Cloudflare API token with
**Zone → DNS → Edit** and **Zone → Zone Settings → Read** (limited to your product zones).
Store it in the macOS Keychain from a regular terminal window. The hidden prompt
doesn't work through an AI tool's shell. Use the item name from `cloudflareKeychainService`
in your config:

```sh
security add-generic-password -U -s starter-cloudflare -a "$USER" -w
```

Without a token, `ship` prints the records for you to add by hand. Google sign-in is off
in production until you add your own Google OAuth credentials in Clerk.

## Analytics (PostHog, optional)

Put a PostHog **project token** (`phc_…`, write-only and public by design) in `starter.config.json`
under `posthog`, and every new project starts with analytics on. Leave it empty and analytics is off.

- **Web:** `posthog-js`, sent through `/ingest` on your own domain (Caddy in production,
  the Vite proxy in dev). Ad-blockers don't drop it, and the CSP stays `'self'`.
- **iOS/macOS:** `posthog-ios`.
- **Backend:** `track(ctx, ctx.user, "event_name", { … })` from mutations. It's sent only if
  the write commits, and ad-blockers can't touch it.
- Everyone is identified by their Clerk user id only, never email or name, and identity is reset on sign-out.
  Every event carries `product` and `environment`, so several products can share one PostHog
  project (the free plan allows one). To give a product its own PostHog project, put that
  project's token in its `project.json`.

PostHog drops events from headless/automated browsers as bots, so check analytics in a real browser.

## Email (Amazon SES, optional)

Two streams, sent only from backend code with typed templates (`backend/convex/emails/templates.ts`):

| Stream | From | For | Unsubscribe |
| --- | --- | --- | --- |
| `transactional` | one shared sender, e.g. `App <notifications@mail.yourdomain.com>` | receipts, payments, account and security mail | no (required mail) |
| `product` | the app's own domain, e.g. `news@myapp.com` | newsletters, changelogs, announcements | one-click (RFC 8058) |

```ts
await sendEmail(ctx, { to: user.email, userId: user._id, template: "welcome", data: { name } });
```

Set it up per project (idempotent, so safe to re-run):

```sh
pnpm email:setup                                   # dev deployment
pnpm email:setup --prod                            # production, after `pnpm ship`
pnpm email:setup --product-domain myapp.com        # also verify the app's domain for the product stream
pnpm email:setup --test success@simulator.amazonses.com
```

It verifies the shared sending domain (DKIM, bounce domain, DMARC if none exists, with DNS written to
Cloudflare). It creates the project's configuration set, SNS topic and subscription, and a sending key
that may **only** send, **only** as this project's addresses (stored straight into Convex). New AWS
accounts start in the SES **sandbox**, where project keys can reach only the
[mailbox simulator](https://docs.aws.amazon.com/ses/latest/dg/send-an-email-from-console.html#send-email-simulator).
Request production access in the SES console before launch.

Mail is logged and sent only if the mutation commits, retried with backoff, and rate limited per
recipient. Addresses that bounce or complain are suppressed automatically (SES events arrive through
SNS, and the signatures are verified). Until SES is configured, sends are logged as `skipped`, so local
dev and the tests need no AWS account.

## Everyday commands

| | |
| --- | --- |
| `pnpm dev` | Convex (watch + push) and web dev server |
| `pnpm ios` | generate and open the Xcode project |
| `pnpm check` | typecheck + lint + isolation and rate-limit tests |
| `pnpm secrets:scan` | scan all tracked files for secrets (runs on every commit automatically) |
| `pnpm env:sync` | re-copy public client config after the backend changes |

## Adding a feature

Copy `backend/convex/notes.ts`: `userQuery` / `userMutation`, an index on `ownerId`,
`getOwned()` before writes, explicit `returns`. Then add an A-vs-B case to
`isolation.test.ts`. Record what matters with `track()` (counts and metadata, never user content).
Anything costly (LLM, email, SMS) gets a named limit in
`backend/convex/lib/rateLimits.ts`. Web imports `api` from `@starter/backend/api` with
full types. Swift calls functions by name (`"notes:list"`).

Paid APIs (OpenRouter, Stripe, Resend…) are called only from Convex actions, with keys
declared in `backend/convex/convex.config.ts` and set via `npx convex env set`.

AI coding assistants: [AGENTS.md](AGENTS.md) (also `CLAUDE.md`) lists the rules they must follow.

## Working on the template itself

`pnpm dev` and `pnpm ios` also work in the template folder once you wire it to a Convex
dev deployment (`cd backend && npx convex dev`) and add `CLERK_PUBLISHABLE_KEY` to
`backend/.env.local`, then run `pnpm env:sync`. Improvements here flow into every new project.

**Branches:** `main` is the released template; it's protected and only changes through a
pull request from `develop` with green CI. Do the work on `develop` (or a short branch off it),
test it there, then open a `develop → main` PR to release.

**Dropping an idea:** delete its Clerk app (dashboard.clerk.com) and its Convex project
(dashboard.convex.dev → project settings).

## License

[MIT](LICENSE)
