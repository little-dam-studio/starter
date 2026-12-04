/**
 * Email delivery through Amazon SES (API v2), plus the internal mutations that
 * record outcomes. Everything here is internal: clients can't call it.
 */
import { AwsClient } from "aws4fetch";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { env, internalAction, internalMutation, internalQuery } from "./_generated/server";
import { templates, type TemplateName } from "./emails/templates";
import { sendEmail } from "./lib/email";
import { signUnsubscribe } from "./lib/unsubscribe";

const MAX_ATTEMPTS = 3;
// Higher = more final. Used so out-of-order SES events can't overwrite a worse outcome.
const OUTCOME_RANK: Record<string, number> = {
  skipped: 0, rate_limited: 0, suppressed: 0, failed: 0, queued: 1, sent: 2, delivered: 3, bounced: 4, complained: 5,
};

export const getLog = internalQuery({
  args: { logId: v.id("emailLog") },
  returns: v.union(v.null(), v.object({ to: v.string(), stream: v.string(), attempts: v.number(), status: v.string() })),
  handler: async (ctx, { logId }) => {
    const row = await ctx.db.get("emailLog", logId);
    return row && { to: row.to, stream: row.stream, attempts: row.attempts, status: row.status };
  },
});

export const deliver = internalAction({
  args: { logId: v.id("emailLog"), template: v.string(), data: v.record(v.string(), v.any()) },
  returns: v.null(),
  handler: async (ctx, { logId, template, data }) => {
    const log = await ctx.runQuery(internal.email.getLog, { logId });
    if (!log || log.status !== "queued") return null;

    const tpl = templates[template as TemplateName];
    if (!tpl) {
      await ctx.runMutation(internal.email.markResult, { logId, status: "failed", error: `unknown template ${template}` });
      return null;
    }
    const rendered = tpl.render(data as never);
    // Header injection guard: a subject must be a single line.
    const subject = rendered.subject.replace(/[\r\n]+/g, " ").slice(0, 200);

    const headers: { Name: string; Value: string }[] = [];
    let html = rendered.html;
    let text = rendered.text;
    if (tpl.stream === "product") {
      // RFC 8058 one-click unsubscribe (required by Gmail/Yahoo for bulk mail).
      const secret = env.EMAIL_UNSUBSCRIBE_SECRET;
      const site = siteUrl();
      if (!secret || !site) {
        await ctx.runMutation(internal.email.markResult, { logId, status: "failed", error: "unsubscribe not configured" });
        return null;
      }
      const url = `${site}/email/unsubscribe?t=${await signUnsubscribe(log.to, secret)}`;
      headers.push({ Name: "List-Unsubscribe", Value: `<${url}>` });
      headers.push({ Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" });
      html = html.replaceAll("{{unsubscribe_url}}", url); // url is base64url + our own host: HTML-safe
      text = text.replaceAll("{{unsubscribe_url}}", url);
    }

    const from = tpl.stream === "product" ? env.EMAIL_FROM_PRODUCT : env.EMAIL_FROM_TRANSACTIONAL;
    const aws = new AwsClient({
      accessKeyId: env.AWS_SES_ACCESS_KEY_ID ?? "",
      secretAccessKey: env.AWS_SES_SECRET_ACCESS_KEY ?? "",
      service: "ses",
      region: env.AWS_SES_REGION ?? "eu-central-1",
      retries: 0, // we retry ourselves via the scheduler (with backoff), never inside one action
    });

    let error: string;
    try {
      const res = await aws.fetch(`https://email.${env.AWS_SES_REGION}.amazonaws.com/v2/email/outbound-emails`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          FromEmailAddress: from,
          Destination: { ToAddresses: [log.to] },
          Content: {
            Simple: {
              Subject: { Data: subject, Charset: "UTF-8" },
              Body: { Html: { Data: html, Charset: "UTF-8" }, Text: { Data: text, Charset: "UTF-8" } },
              ...(headers.length ? { Headers: headers } : {}),
            },
          },
          ...(env.EMAIL_CONFIGURATION_SET ? { ConfigurationSetName: env.EMAIL_CONFIGURATION_SET } : {}),
          EmailTags: [
            { Name: "stream", Value: tpl.stream },
            { Name: "template", Value: template },
          ],
        }),
      });
      if (res.ok) {
        const { MessageId } = (await res.json()) as { MessageId: string };
        await ctx.runMutation(internal.email.markResult, { logId, status: "sent", sesMessageId: MessageId });
        return null;
      }
      error = `SES ${res.status}: ${(await res.text()).slice(0, 300)}`;
      // 4xx (except throttling) won't succeed on retry: bad address, unverified identity, sandbox.
      if (res.status < 500 && res.status !== 429) {
        await ctx.runMutation(internal.email.markResult, { logId, status: "failed", error });
        return null;
      }
    } catch (e) {
      error = `network: ${String(e).slice(0, 200)}`;
    }

    const attempts = log.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await ctx.runMutation(internal.email.markResult, { logId, status: "failed", error, attempts });
    } else {
      await ctx.runMutation(internal.email.markResult, { logId, status: "queued", error, attempts });
      await ctx.scheduler.runAfter(2 ** attempts * 30_000, internal.email.deliver, { logId, template, data });
    }
    return null;
  },
});

export const markResult = internalMutation({
  args: {
    logId: v.id("emailLog"),
    status: v.union(v.literal("queued"), v.literal("sent"), v.literal("failed")),
    sesMessageId: v.optional(v.string()),
    error: v.optional(v.string()),
    attempts: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { logId, ...patch }) => {
    await ctx.db.patch("emailLog", logId, patch);
    return null;
  },
});

/** Called from http.ts after an SNS message's signature checks out. */
export const recordEvent = internalMutation({
  args: {
    sesMessageId: v.string(),
    type: v.union(v.literal("delivery"), v.literal("bounce"), v.literal("complaint")),
    permanent: v.boolean(),
    recipients: v.array(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { sesMessageId, type, permanent, recipients }) => {
    const log = await ctx.db
      .query("emailLog")
      .withIndex("by_message_id", (q) => q.eq("sesMessageId", sesMessageId))
      .unique();
    if (log) {
      // SNS doesn't guarantee order (a Delivery can arrive after a Complaint). Never move backwards.
      const next = type === "delivery" ? "delivered" : type === "bounce" ? (permanent ? "bounced" : log.status) : "complained";
      if (OUTCOME_RANK[next] > OUTCOME_RANK[log.status]) await ctx.db.patch("emailLog", log._id, { status: next });
    }
    // Permanent bounces and complaints: never email this address again, on any stream.
    if (type === "complaint" || (type === "bounce" && permanent)) {
      for (const raw of recipients) await suppress(ctx, raw, type);
    }
    return null;
  },
});

/**
 * Admin-only test send (internal: run it from the Convex dashboard or
 * `npx convex run email:sendTest '{"to":"success@simulator.amazonses.com"}'`).
 * SES's mailbox simulator addresses work even in the sandbox:
 * success@, bounce@, complaint@simulator.amazonses.com
 */
export const sendTest = internalMutation({
  args: { to: v.string(), stream: v.optional(v.union(v.literal("transactional"), v.literal("product"))) },
  returns: v.union(v.id("emailLog"), v.null()),
  handler: async (ctx, { to, stream }) => {
    return stream === "product"
      ? await sendEmail(ctx, { to, template: "productUpdate", data: { title: "Test update", paragraphs: ["This is a test of the product stream."] } })
      : await sendEmail(ctx, { to, template: "welcome", data: { name: "Test" } });
  },
});

export const unsubscribe = internalMutation({
  args: { email: v.string() },
  returns: v.null(),
  handler: async (ctx, { email }) => {
    await suppress(ctx, email, "unsubscribe");
    return null;
  },
});

async function suppress(
  ctx: { db: import("./_generated/server").MutationCtx["db"] },
  raw: string,
  reason: "bounce" | "complaint" | "unsubscribe",
) {
  const email = raw.trim().toLowerCase();
  const existing = await ctx.db
    .query("emailSuppressions")
    .withIndex("by_email", (q) => q.eq("email", email))
    .collect();
  if (!existing.some((s) => s.reason === reason)) {
    await ctx.db.insert("emailSuppressions", { email, reason });
  }
}

/** The deployment's public HTTP Actions URL (https://<name>.convex.site), provided by Convex. */
function siteUrl(): string | undefined {
  // Built-in system variable; not declarable in convex.config.ts.
  // eslint-disable-next-line @convex-dev/no-process-env
  return process.env.CONVEX_SITE_URL?.replace(/\/$/, "");
}
