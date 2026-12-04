import { httpRouter } from "convex/server";
import { Webhook } from "svix";
import { internal } from "./_generated/api";
import { env, httpAction } from "./_generated/server";

const http = httpRouter();

type ClerkUserData = {
  id: string;
  first_name?: string | null;
  last_name?: string | null;
  image_url?: string | null;
  primary_email_address_id?: string | null;
  email_addresses?: { id: string; email_address: string }[];
};

type ClerkEvent =
  | { type: "user.created" | "user.updated"; data: ClerkUserData }
  | { type: "user.deleted"; data: { id?: string } }
  | { type: string; data: unknown };

/**
 * Clerk -> Convex user sync. OPTIONAL: the app works without it, because
 * users.store builds the user row from the JWT. Turn it on to delete user
 * data when an account is deleted in Clerk.
 *
 * Setup: Clerk Dashboard > Webhooks > add endpoint
 *   https://<deployment>.convex.site/clerk-webhook
 *   events: user.created, user.updated, user.deleted
 * then: npx convex env set CLERK_WEBHOOK_SECRET whsec_...
 */
http.route({
  path: "/clerk-webhook",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const secret = env.CLERK_WEBHOOK_SECRET;
    if (!secret) return new Response("Webhook not configured", { status: 503 });

    const payload = await request.text();
    if (payload.length > 256 * 1024) return new Response(null, { status: 413 });

    let event: ClerkEvent;
    try {
      event = new Webhook(secret).verify(payload, {
        "svix-id": request.headers.get("svix-id") ?? "",
        "svix-timestamp": request.headers.get("svix-timestamp") ?? "",
        "svix-signature": request.headers.get("svix-signature") ?? "",
      }) as unknown as ClerkEvent;
    } catch {
      // Bad or missing signature, or a replayed or expired timestamp.
      return new Response("Invalid signature", { status: 401 });
    }

    switch (event.type) {
      case "user.created":
      case "user.updated": {
        const u = event.data as ClerkUserData;
        const issuer = env.CLERK_JWT_ISSUER_DOMAIN.replace(/\/$/, "");
        const email = u.email_addresses?.find(
          (e) => e.id === u.primary_email_address_id,
        )?.email_address;
        const name = [u.first_name, u.last_name].filter(Boolean).join(" ") || undefined;
        await ctx.runMutation(internal.users.upsertFromClerk, {
          clerkUserId: u.id,
          tokenIdentifier: `${issuer}|${u.id}`,
          email,
          name,
          imageUrl: u.image_url ?? undefined,
        });
        break;
      }
      case "user.deleted": {
        const id = (event.data as { id?: string }).id;
        if (id) await ctx.runMutation(internal.users.deleteFromClerk, { clerkUserId: id });
        break;
      }
      default:
        // Ignore events we don't handle, but still acknowledge them.
        break;
    }
    return new Response(null, { status: 200 });
  }),
});

export default http;
