import type { AuthConfig } from "convex/server";

// Convex checks every client token against Clerk's public keys (JWKS) at this
// issuer, and also requires `aud === "convex"`. Clerk's session token
// carries that claim, set in Clerk under session claims or Integrations > Convex.
//
// A forged, expired, or wrong-audience token gives `ctx.auth.getUserIdentity()
// === null`. Every function in this backend rejects that (see lib/functions.ts).
export default {
  providers: [
    {
      // auth.config.ts is evaluated outside the function runtime, so it
      // reads process.env directly. The var is declared in convex.config.ts.
      // eslint-disable-next-line @convex-dev/no-process-env
      domain: process.env.CLERK_JWT_ISSUER_DOMAIN!,
      applicationID: "convex",
    },
  ],
} satisfies AuthConfig;
