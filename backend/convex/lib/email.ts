/**
 * Send email from backend code ONLY. There is deliberately no public function
 * that takes a recipient or arbitrary content, so the app can't be used as
 * a spam relay. Callers pick a template and pass typed data.
 *
 *   await sendEmail(ctx, { to: user.email, userId: user._id, template: "welcome", data: { name } });
 *
 * The email is logged and scheduled; it goes out only if the calling mutation
 * commits. Never throws for delivery reasons (suppressed, rate-limited, SES not
 * configured), so a sign-up or payment never fails because of email.
 */
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { env, type MutationCtx } from "../_generated/server";
import { templates, type TemplateData, type TemplateName } from "../emails/templates";
import { rateLimiter } from "./rateLimits";

const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;

export function emailConfigured(): boolean {
  return Boolean(
    env.AWS_SES_REGION && env.AWS_SES_ACCESS_KEY_ID && env.AWS_SES_SECRET_ACCESS_KEY && env.EMAIL_FROM_TRANSACTIONAL,
  );
}

export async function sendEmail<T extends TemplateName>(
  ctx: MutationCtx,
  args: { to: string; userId?: Id<"users">; template: T; data: TemplateData<T> },
): Promise<Id<"emailLog"> | null> {
  const to = args.to.trim().toLowerCase();
  if (!EMAIL.test(to) || to.length > 254) return null;
  const stream = templates[args.template].stream;
  const base = { to, userId: args.userId, stream, template: args.template, attempts: 0 };

  // 1. Suppression: bounces/complaints block everything; unsubscribes block the product stream.
  const suppressions = await ctx.db
    .query("emailSuppressions")
    .withIndex("by_email", (q) => q.eq("email", to))
    .collect();
  if (suppressions.some((s) => s.reason !== "unsubscribe" || stream === "product")) {
    return await ctx.db.insert("emailLog", { ...base, status: "suppressed" });
  }

  // 2. Rate limits: per recipient (no inbox flooding) and global (stay under SES quotas).
  const perRecipient = await rateLimiter.limit(ctx, "emailPerRecipient", { key: to });
  const global = perRecipient.ok ? await rateLimiter.limit(ctx, "emailGlobal") : perRecipient;
  if (!perRecipient.ok || !global.ok) {
    return await ctx.db.insert("emailLog", { ...base, status: "rate_limited" });
  }

  // 3. Not configured (local dev, students without AWS): record and stop.
  if (!emailConfigured() || (stream === "product" && !env.EMAIL_FROM_PRODUCT)) {
    console.log(`[email] SES not configured; skipped "${args.template}"`);
    return await ctx.db.insert("emailLog", { ...base, status: "skipped" });
  }

  const logId = await ctx.db.insert("emailLog", { ...base, status: "queued" });
  await ctx.scheduler.runAfter(0, internal.email.deliver, {
    logId,
    template: args.template,
    data: args.data as Record<string, unknown>,
  });
  return logId;
}
