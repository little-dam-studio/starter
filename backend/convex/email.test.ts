import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { sendEmail } from "./lib/email";
import { isAwsSnsUrl, stringToSign, type SnsMessage } from "./lib/sns";
import { signUnsubscribe, verifyUnsubscribe } from "./lib/unsubscribe";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const ISSUER = "https://test.clerk.accounts.dev";
const SES_ENV = {
  AWS_SES_REGION: "eu-central-1",
  AWS_SES_ACCESS_KEY_ID: "AKIDEXAMPLETESTONLY",
  AWS_SES_SECRET_ACCESS_KEY: "test-secret-not-real",
  EMAIL_FROM_TRANSACTIONAL: "Starter <notifications@mail.example.com>",
  EMAIL_FROM_PRODUCT: "Starter <news@example.com>",
  EMAIL_CONFIGURATION_SET: "starter-dev",
  EMAIL_SNS_TOPIC_ARN: "arn:aws:sns:eu-central-1:123456789012:ses-events-starter-dev",
  EMAIL_UNSUBSCRIBE_SECRET: "unsubscribe-test-secret",
  CONVEX_SITE_URL: "https://test-123.convex.site",
};

type SesBody = {
  FromEmailAddress: string;
  Destination: unknown;
  ConfigurationSetName?: string;
  Content: {
    Simple: {
      Subject: { Data: string };
      Body: { Html: { Data: string }; Text: { Data: string } };
      Headers?: { Name: string; Value: string }[];
    };
  };
};
type SesCall = { url: string; auth: string | null; body: SesBody };
let sesCalls: SesCall[];
let sesResponses: Response[];

function setup() {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t);
  const as = (sub: string, email?: string) =>
    t.withIdentity({ subject: sub, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${sub}`, email, name: "Ada <script>" });
  return { t, as };
}

async function emailLogs(t: ReturnType<typeof setup>["t"]) {
  return t.run((ctx) => ctx.db.query("emailLog").collect());
}

beforeEach(() => {
  vi.useFakeTimers();
  sesCalls = [];
  sesResponses = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    sesCalls.push({ url: req.url, auth: req.headers.get("authorization"), body: JSON.parse(await req.text()) });
    return sesResponses.shift() ?? new Response(JSON.stringify({ MessageId: `msg-${sesCalls.length}` }), { status: 200 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  for (const k of Object.keys(SES_ENV)) delete process.env[k];
});
const configure = () => Object.assign(process.env, SES_ENV);

describe("sending", () => {
  test("without SES config, email is logged as skipped and nothing is sent", async () => {
    const { t, as } = setup();
    await as("user_a", "a@example.com").mutation(api.users.store, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(sesCalls).toHaveLength(0);
    expect((await emailLogs(t)).map((l) => l.status)).toEqual(["skipped"]);
  });

  test("welcome email: signed SES v2 request, transactional sender, no unsubscribe header, escaped HTML", async () => {
    configure();
    const { t, as } = setup();
    await as("user_a", "A@Example.com").mutation(api.users.store, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(sesCalls).toHaveLength(1);
    const call = sesCalls[0];
    expect(call.url).toBe("https://email.eu-central-1.amazonaws.com/v2/email/outbound-emails");
    expect(call.auth).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLETESTONLY\/\d{8}\/eu-central-1\/ses\/aws4_request/);
    expect(call.body.FromEmailAddress).toBe(SES_ENV.EMAIL_FROM_TRANSACTIONAL);
    expect(call.body.Destination).toEqual({ ToAddresses: ["a@example.com"] });
    expect(call.body.ConfigurationSetName).toBe("starter-dev");
    expect(call.body.Content.Simple.Headers).toBeUndefined();
    const html: string = call.body.Content.Simple.Body.Html.Data;
    expect(html).toContain("Ada &lt;script&gt;");
    expect(html).not.toContain("<script>");

    const [log] = await emailLogs(t);
    expect(log).toMatchObject({ status: "sent", sesMessageId: "msg-1", stream: "transactional" });
  });

  test("product email: from the product address, with one-click unsubscribe, subject stays one line", async () => {
    configure();
    const { t } = setup();
    await t.run((ctx) =>
      sendEmail(ctx, { to: "b@example.com", template: "productUpdate", data: { title: "New\r\nBcc: evil@x.com", paragraphs: ["Hi"] } }),
    );
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const body = sesCalls[0].body;
    expect(body.FromEmailAddress).toBe(SES_ENV.EMAIL_FROM_PRODUCT);
    expect(body.Content.Simple.Subject.Data).not.toMatch(/[\r\n]/);
    const headers = Object.fromEntries((body.Content.Simple.Headers ?? []).map((h) => [h.Name, h.Value]));
    expect(headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(headers["List-Unsubscribe"]).toMatch(/^<https:\/\/test-123\.convex\.site\/email\/unsubscribe\?t=[\w-]+\.[\w-]+>$/);
    expect(body.Content.Simple.Body.Html.Data).not.toContain("{{unsubscribe_url}}");
  });

  test("SES 5xx retries with backoff, then gives up; 4xx fails immediately", async () => {
    configure();
    const { t } = setup();
    sesResponses = [new Response("boom", { status: 500 }), new Response("boom", { status: 500 }), new Response("boom", { status: 500 })];
    await t.run((ctx) => sendEmail(ctx, { to: "c@example.com", template: "welcome", data: {} }));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(sesCalls).toHaveLength(3);
    expect((await emailLogs(t))[0]).toMatchObject({ status: "failed", attempts: 3 });

    sesResponses = [new Response("MessageRejected", { status: 400 })];
    await t.run((ctx) => sendEmail(ctx, { to: "d@example.com", template: "welcome", data: {} }));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(sesCalls).toHaveLength(4);
    expect((await emailLogs(t))[1]).toMatchObject({ status: "failed" });
  });

  test("invalid addresses are dropped without a log or a send", async () => {
    configure();
    const { t } = setup();
    const id = await t.run((ctx) => sendEmail(ctx, { to: "not-an-email\r\nBcc: x@y.z", template: "welcome", data: {} }));
    expect(id).toBeNull();
    expect(await emailLogs(t)).toHaveLength(0);
  });

  test("per-recipient rate limit stops inbox flooding", async () => {
    configure();
    const { t } = setup();
    for (let i = 0; i < 6; i++) await t.run((ctx) => sendEmail(ctx, { to: "e@example.com", template: "welcome", data: {} }));
    const statuses = (await emailLogs(t)).map((l) => l.status);
    expect(statuses.filter((s) => s === "rate_limited")).toHaveLength(1);
  });
});

describe("suppression", () => {
  test("permanent bounces and complaints block every stream; transient bounces don't", async () => {
    configure();
    const { t } = setup();
    await t.mutation(internal.email.recordEvent, { sesMessageId: "x", type: "bounce", permanent: false, recipients: ["soft@example.com"] });
    await t.mutation(internal.email.recordEvent, { sesMessageId: "y", type: "bounce", permanent: true, recipients: ["Hard@Example.com"] });
    await t.mutation(internal.email.recordEvent, { sesMessageId: "z", type: "complaint", permanent: false, recipients: ["angry@example.com"] });

    for (const to of ["soft@example.com", "hard@example.com", "angry@example.com"]) {
      await t.run((ctx) => sendEmail(ctx, { to, template: "welcome", data: {} }));
    }
    const byTo = Object.fromEntries((await emailLogs(t)).map((l) => [l.to, l.status]));
    expect(byTo).toEqual({ "soft@example.com": "queued", "hard@example.com": "suppressed", "angry@example.com": "suppressed" });
  });

  test("unsubscribe blocks product mail only; transactional mail still arrives", async () => {
    configure();
    const { t } = setup();
    await t.mutation(internal.email.unsubscribe, { email: "f@example.com" });
    await t.run((ctx) => sendEmail(ctx, { to: "f@example.com", template: "productUpdate", data: { title: "x", paragraphs: [] } }));
    await t.run((ctx) => sendEmail(ctx, { to: "f@example.com", template: "welcome", data: {} }));
    expect((await emailLogs(t)).map((l) => l.status)).toEqual(["suppressed", "queued"]);
  });

  test("out-of-order events never downgrade an outcome (complaint, then a late delivery)", async () => {
    configure();
    const { t } = setup();
    await t.run((ctx) => sendEmail(ctx, { to: "late@example.com", template: "welcome", data: {} }));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await t.mutation(internal.email.recordEvent, { sesMessageId: "msg-1", type: "complaint", permanent: false, recipients: ["late@example.com"] });
    await t.mutation(internal.email.recordEvent, { sesMessageId: "msg-1", type: "delivery", permanent: false, recipients: [] });
    expect((await emailLogs(t))[0].status).toBe("complained");
  });

  test("delivery events update the log", async () => {
    configure();
    const { t } = setup();
    await t.run((ctx) => sendEmail(ctx, { to: "g@example.com", template: "welcome", data: {} }));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await t.mutation(internal.email.recordEvent, { sesMessageId: "msg-1", type: "delivery", permanent: false, recipients: [] });
    expect((await emailLogs(t))[0].status).toBe("delivered");
  });
});

describe("unsubscribe links", () => {
  test("tokens round-trip and can't be forged or retargeted", async () => {
    const token = await signUnsubscribe("Someone@Example.com", "s3cret");
    expect(await verifyUnsubscribe(token, "s3cret")).toBe("someone@example.com");
    expect(await verifyUnsubscribe(token, "other-secret")).toBeNull();
    const [, sig] = token.split(".");
    const otherPayload = btoa("victim@example.com").replace(/=+$/, "");
    expect(await verifyUnsubscribe(`${otherPayload}.${sig}`, "s3cret")).toBeNull();
    expect(await verifyUnsubscribe("garbage", "s3cret")).toBeNull();
  });

  test("GET shows a confirmation page without unsubscribing; POST unsubscribes", async () => {
    configure();
    const { t } = setup();
    const token = await signUnsubscribe("h@example.com", SES_ENV.EMAIL_UNSUBSCRIBE_SECRET);
    const suppressions = () => t.run((ctx) => ctx.db.query("emailSuppressions").collect());

    const get = await t.fetch(`/email/unsubscribe?t=${token}`, { method: "GET" });
    expect(get.status).toBe(200);
    expect(get.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(await get.text()).toContain('method="post"');
    expect(await suppressions()).toHaveLength(0);

    const post = await t.fetch(`/email/unsubscribe?t=${token}`, { method: "POST", body: "List-Unsubscribe=One-Click" });
    expect(post.status).toBe(200);
    expect(await suppressions()).toMatchObject([{ email: "h@example.com", reason: "unsubscribe" }]);

    const bad = await t.fetch(`/email/unsubscribe?t=${token}x`, { method: "POST" });
    expect(bad.status).toBe(400);
  });
});

describe("SES events endpoint (SNS)", () => {
  const base: SnsMessage = {
    Type: "Notification",
    MessageId: "m1",
    TopicArn: SES_ENV.EMAIL_SNS_TOPIC_ARN,
    Message: JSON.stringify({ eventType: "Complaint", mail: { messageId: "msg-1" }, complaint: { complainedRecipients: [{ emailAddress: "a@b.c" }] } }),
    Timestamp: new Date().toISOString(),
    SignatureVersion: "2",
    Signature: "AAAA",
    SigningCertURL: "https://sns.eu-central-1.amazonaws.com/SimpleNotificationService-abc.pem",
  };
  const post = (t: ReturnType<typeof setup>["t"], body: unknown) =>
    t.fetch("/email/events", { method: "POST", body: JSON.stringify(body) });

  test("rejects when unconfigured, for foreign topics, and for unverifiable signatures", async () => {
    const { t } = setup();
    expect((await post(t, base)).status).toBe(503);

    configure();
    expect((await post(t, { ...base, TopicArn: "arn:aws:sns:eu-central-1:999:other" })).status).toBe(403);

    // Cert on a non-AWS host: rejected before any fetch happens.
    const evil = await post(t, { ...base, SigningCertURL: "https://sns.eu-central-1.amazonaws.com.evil.com/x.pem" });
    expect(evil.status).toBe(401);
    expect(sesCalls.some((c) => c.url.includes("evil"))).toBe(false);

    // Stale message (replay): rejected.
    const stale = await post(t, { ...base, Timestamp: new Date(Date.now() - 2 * 3600_000).toISOString() });
    expect(stale.status).toBe(401);

    // No complaint was recorded from any of these.
    expect(await t.run((ctx) => ctx.db.query("emailSuppressions").collect())).toHaveLength(0);
  });

  test("only AWS SNS hosts are trusted for certificates and subscription URLs", () => {
    expect(isAwsSnsUrl("https://sns.eu-central-1.amazonaws.com/x.pem")).toBe(true);
    expect(isAwsSnsUrl("http://sns.eu-central-1.amazonaws.com/x.pem")).toBe(false);
    expect(isAwsSnsUrl("https://sns.eu-central-1.amazonaws.com.evil.com/x.pem")).toBe(false);
    expect(isAwsSnsUrl("https://evil.com/sns.eu-central-1.amazonaws.com")).toBe(false);
    expect(isAwsSnsUrl("https://sns.eu-central-1.amazonaws.com:8443/x.pem")).toBe(false);
  });

  test("string-to-sign follows the AWS spec (Subject omitted when absent)", () => {
    const s = stringToSign({ ...base, Message: "hi", Timestamp: "T" });
    expect(s).toBe(`Message\nhi\nMessageId\nm1\nTimestamp\nT\nTopicArn\n${base.TopicArn}\nType\nNotification\n`);
  });
});
