import { httpRouter } from "convex/server";
import { Webhook } from "svix";
import { internal } from "./_generated/api";
import { env, httpAction } from "./_generated/server";
import { esc } from "./emails/templates";
import { isAwsSnsUrl, verifySnsMessage, type SnsMessage } from "./lib/sns";
import { verifyUnsubscribe } from "./lib/unsubscribe";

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

// ---------------------------------------------------------------------------
// SES events (bounce / complaint / delivery) via SNS.
// Set up by `pnpm email:setup`: configuration set -> SNS topic -> this URL.
// ---------------------------------------------------------------------------
http.route({
  path: "/email/events",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const topic = env.EMAIL_SNS_TOPIC_ARN;
    if (!topic) return new Response("Email events not configured", { status: 503 });
    const raw = await request.text();
    if (raw.length > 256 * 1024) return new Response(null, { status: 413 });

    let msg: SnsMessage;
    try {
      msg = JSON.parse(raw) as SnsMessage;
    } catch {
      return new Response("Bad request", { status: 400 });
    }
    // Only our own topic, and only genuinely AWS-signed messages.
    if (msg.TopicArn !== topic) return new Response("Unknown topic", { status: 403 });
    if (!(await verifySnsMessage(msg))) return new Response("Invalid signature", { status: 401 });

    if (msg.Type === "SubscriptionConfirmation") {
      if (!isAwsSnsUrl(msg.SubscribeURL)) return new Response("Bad SubscribeURL", { status: 400 });
      const res = await fetch(msg.SubscribeURL!);
      return new Response(null, { status: res.ok ? 200 : 502 });
    }
    if (msg.Type !== "Notification") return new Response(null, { status: 200 });

    type SesEvent = {
      eventType?: string;
      notificationType?: string;
      mail?: { messageId?: string };
      bounce?: { bounceType?: string; bouncedRecipients?: { emailAddress: string }[] };
      complaint?: { complainedRecipients?: { emailAddress: string }[] };
    };
    let event: SesEvent;
    try {
      event = JSON.parse(msg.Message) as SesEvent;
    } catch {
      return new Response(null, { status: 200 }); // not an SES event; acknowledge and ignore
    }
    const kind = (event.eventType ?? event.notificationType ?? "").toLowerCase();
    const messageId = event.mail?.messageId;
    if (!messageId || !["delivery", "bounce", "complaint"].includes(kind)) {
      return new Response(null, { status: 200 });
    }
    const recipients =
      kind === "bounce"
        ? (event.bounce?.bouncedRecipients ?? []).map((r) => r.emailAddress)
        : kind === "complaint"
          ? (event.complaint?.complainedRecipients ?? []).map((r) => r.emailAddress)
          : [];
    await ctx.runMutation(internal.email.recordEvent, {
      sesMessageId: messageId,
      type: kind as "delivery" | "bounce" | "complaint",
      permanent: event.bounce?.bounceType === "Permanent",
      recipients,
    });
    return new Response(null, { status: 200 });
  }),
});

// ---------------------------------------------------------------------------
// Unsubscribe (product stream). GET shows a confirmation page, so mail
// scanners that pre-fetch links can't unsubscribe people. POST unsubscribes
// (the form button, and RFC 8058 one-click from Gmail/Yahoo/Apple Mail).
// ---------------------------------------------------------------------------
function page(title: string, body: string, status = 200) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:420px;margin:15vh auto;padding:0 16px;color:#111;">${body}</body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store",
      },
    },
  );
}

async function tokenEmail(request: Request): Promise<string | null> {
  const secret = env.EMAIL_UNSUBSCRIBE_SECRET;
  const token = new URL(request.url).searchParams.get("t");
  if (!secret || !token) return null;
  return verifyUnsubscribe(token, secret);
}

http.route({
  path: "/email/unsubscribe",
  method: "GET",
  handler: httpAction(async (_ctx, request) => {
    const email = await tokenEmail(request);
    if (!email) return page("Invalid link", "<h1>This link isn't valid</h1><p>It may be incomplete. Try the link from the email again.</p>", 400);
    const t = esc(new URL(request.url).searchParams.get("t") ?? "");
    return page(
      "Unsubscribe",
      `<h1 style="font-size:20px;">Unsubscribe ${esc(email)}?</h1>
       <p>You'll stop getting newsletters and product updates. Account and payment emails still arrive.</p>
       <form method="post" action="?t=${t}"><button type="submit" style="font-size:16px;padding:10px 16px;">Unsubscribe</button></form>`,
    );
  }),
});

http.route({
  path: "/email/unsubscribe",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const email = await tokenEmail(request);
    if (!email) return page("Invalid link", "<h1>This link isn't valid</h1>", 400);
    await ctx.runMutation(internal.email.unsubscribe, { email });
    return page("Unsubscribed", `<h1 style="font-size:20px;">You're unsubscribed</h1><p>${esc(email)} won't get product updates anymore.</p>`);
  }),
});

export default http;
