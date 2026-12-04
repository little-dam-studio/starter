#!/usr/bin/env node
/**
 * Set up Amazon SES email for this project. Safe to re-run: it only creates what's missing.
 *
 *   pnpm email:setup                                  dev deployment
 *   pnpm email:setup --prod                           production deployment (after `pnpm ship`)
 *   pnpm email:setup --product-domain myapp.com       also verify the app's domain for newsletters/updates
 *   pnpm email:setup --rotate-key                     issue a new SES key (and delete the old one)
 *   pnpm email:setup --test success@simulator.amazonses.com   send a test email at the end
 *
 * Needs: AWS CLI logged in with an admin profile (starter.config.json -> email.awsProfile),
 * and the Cloudflare token in the Keychain for DNS (otherwise the records are printed).
 *
 * What it sets up:
 *   SHARED (all products)  mail.<your domain>: DKIM, custom MAIL FROM (bounce.), DMARC if none exists
 *   PER PRODUCT + ENV      configuration set "<slug>-<env>" -> SNS topic -> this deployment's /email/events
 *                          IAM user "ses-sender-<slug>-<env>": may ONLY send, ONLY from this product's
 *                          addresses, ONLY through its configuration set. Its key goes straight into Convex.
 *   CONVEX ENV             AWS_SES_*, EMAIL_FROM_*, EMAIL_CONFIGURATION_SET, EMAIL_SNS_TOPIC_ARN,
 *                          EMAIL_UNSUBSCRIBE_SECRET (generated once, kept stable)
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cfToken, cloudflare } from "./lib/cloudflare.mjs";
import { loadProject, readJson } from "./lib/config.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BACKEND = join(ROOT, "backend");
const argv = process.argv.slice(2);
const has = (f) => argv.includes(`--${f}`);
const opt = (f) => { const i = argv.indexOf(`--${f}`); return i === -1 ? undefined : argv[i + 1]; };

const project = loadProject(ROOT);
const em = project.email;
const prod = has("prod");
const envName = prod ? "prod" : "dev";
const productDomain = (opt("product-domain") ?? em.productDomain).toLowerCase();
const name = `${project.slug}-${envName}`;

function die(msg) { console.error(`\n✖ ${msg}`); process.exit(1); }
function step(s) { console.log(`\n▸ ${s}`); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!em.transactionalDomain) die('Set email.transactionalDomain (e.g. "mail.yourdomain.com") in starter.config.json.');
if (spawnSync("which", ["aws"]).status !== 0) die("AWS CLI missing: brew install awscli");

/** Run the AWS CLI; returns parsed JSON. `{ allowFail }` returns null on error instead of exiting. */
function aws(args, { allowFail = false } = {}) {
  const profile = em.awsProfile ? ["--profile", em.awsProfile] : [];
  const r = spawnSync("aws", [...args, "--region", em.region, ...profile, "--output", "json"], { encoding: "utf8" });
  if (r.status !== 0) {
    if (allowFail) return null;
    die(`aws ${args.slice(0, 2).join(" ")} failed:\n${r.stderr.trim()}`);
  }
  return r.stdout.trim() ? JSON.parse(r.stdout) : {};
}
function convexEnv(nameVar, value) {
  // Value goes through stdin: never on a command line, in a file, or in this script's output.
  const r = spawnSync("npx", ["convex", "env", "set", ...(prod ? ["--prod"] : []), nameVar], {
    cwd: BACKEND, input: value, encoding: "utf8", env: { ...process.env, CONVEX_AGENT_MODE: "" },
  });
  if (r.status !== 0) die(`Setting ${nameVar} on Convex failed:\n${r.stderr || r.stdout}`);
}
function convexEnvExists(nameVar) {
  const r = spawnSync("npx", ["convex", "env", "list", ...(prod ? ["--prod"] : [])], { cwd: BACKEND, encoding: "utf8" });
  return r.stdout.split("\n").some((l) => l.trim().split("=")[0] === nameVar);
}
function displayName(local, domain) {
  const label = /^[A-Za-z0-9 ]+$/.test(project.name) ? project.name : `"${project.name.replace(/["\\\r\n]/g, "")}"`;
  return `${label} <${local}@${domain}>`;
}

// ------------------------------------------------------------------ preflight
const who = aws(["sts", "get-caller-identity"], { allowFail: true });
if (!who) die(`AWS CLI isn't logged in${em.awsProfile ? ` for profile "${em.awsProfile}"` : ""}. Run: aws sso login${em.awsProfile ? ` --profile ${em.awsProfile}` : ""}`);
const account = who.Account;
const siteUrl = prod
  ? (readJson(join(ROOT, ".ship-state.json"))?.convexProdUrl ?? "").replace(".convex.cloud", ".convex.site")
  : /CONVEX_SITE_URL=(\S+)/.exec(existsSync(join(BACKEND, ".env.local")) ? readFileSync(join(BACKEND, ".env.local"), "utf8") : "")?.[1];
if (!siteUrl) die(prod ? "Run `pnpm ship` first, so the production deployment exists." : "backend/.env.local has no CONVEX_SITE_URL. Run `pnpm dev:backend` once.");

const txFrom = `${em.transactionalLocalPart}@${em.transactionalDomain}`;
const productFrom = productDomain ? `${em.productLocalPart}@${productDomain}` : "";
console.log(`Email setup for ${project.name} (${envName}) in AWS account ${account}, ${em.region}`);
console.log(`  transactional: ${txFrom}${productFrom ? `\n  product:       ${productFrom}` : ""}\n  events ->      ${siteUrl}/email/events`);

const token = cfToken(project.cloudflareKeychainService);
const cf = token ? cloudflare(token) : null;

// ------------------------------------------------------------------ 1. sending domains
async function setUpDomain(domain) {
  step(`Domain ${domain}`);
  let identity = aws(["sesv2", "get-email-identity", "--email-identity", domain], { allowFail: true });
  if (!identity) {
    aws(["sesv2", "create-email-identity", "--email-identity", domain, "--dkim-signing-attributes", "NextSigningKeyLength=RSA_2048_BIT"]);
    identity = aws(["sesv2", "get-email-identity", "--email-identity", domain]);
    console.log("  + SES identity created");
  }
  const mailFrom = `bounce.${domain}`;
  if (identity.MailFromAttributes?.MailFromDomain !== mailFrom) {
    aws(["sesv2", "put-email-identity-mail-from-attributes", "--email-identity", domain, "--mail-from-domain", mailFrom, "--behavior-on-mx-failure", "USE_DEFAULT_VALUE"]);
  }
  const records = [
    ...(identity.DkimAttributes?.Tokens ?? []).map((t) => ({ type: "CNAME", name: `${t}._domainkey.${domain}`, content: `${t}.dkim.amazonses.com` })),
    { type: "MX", name: mailFrom, content: `feedback-smtp.${em.region}.amazonses.com`, priority: 10 },
    { type: "TXT", name: mailFrom, content: "v=spf1 include:amazonses.com ~all" },
  ];

  if (!cf) {
    console.log("  No Cloudflare token: add these DNS records (DNS only, not proxied):");
    for (const r of records) console.log(`    ${r.type.padEnd(5)} ${r.name}  ->  ${r.priority ? `${r.priority} ` : ""}${r.content}`);
  } else {
    const zone = await cf.zoneFor(domain);
    for (const r of records) console.log(`  ${await cf.ensure(zone, r, { replace: has("force-dns") })}`);
    // DMARC: Gmail/Yahoo require one. Respect an existing policy on the domain or its parent zone.
    const own = await cf.txtValues(zone, `_dmarc.${domain}`);
    const org = await cf.txtValues(zone, `_dmarc.${zone.name}`);
    if (![...own, ...org].some((v) => v.startsWith("v=dmarc1"))) {
      console.log(`  ${await cf.ensure(zone, { type: "TXT", name: `_dmarc.${domain}`, content: "v=DMARC1; p=none; adkim=r; aspf=r" })}`);
      console.log("    (DMARC starts in monitoring mode, p=none. Tighten to p=quarantine once mail flows cleanly.)");
    } else {
      console.log(`  = DMARC already published (${own.length ? domain : zone.name})`);
    }
  }
  return `arn:aws:ses:${em.region}:${account}:identity/${domain}`;
}

const identityArns = [await setUpDomain(em.transactionalDomain)];
if (productDomain) identityArns.push(await setUpDomain(productDomain));

// ------------------------------------------------------------------ 2. configuration set + SNS
step(`Configuration set ${name} -> SNS`);
const configSetArn = `arn:aws:ses:${em.region}:${account}:configuration-set/${name}`;
if (!aws(["sesv2", "get-configuration-set", "--configuration-set-name", name], { allowFail: true })) {
  aws(["sesv2", "create-configuration-set", "--configuration-set-name", name,
    "--sending-options", "SendingEnabled=true",
    "--reputation-options", "ReputationMetricsEnabled=true",
    "--suppression-options", "SuppressedReasons=BOUNCE,COMPLAINT"]);
  console.log("  + configuration set created");
}
const { TopicArn: topicArn } = aws(["sns", "create-topic", "--name", `ses-events-${name}`]); // idempotent
aws(["sns", "set-topic-attributes", "--topic-arn", topicArn, "--attribute-name", "Policy", "--attribute-value", JSON.stringify({
  Version: "2012-10-17",
  Statement: [
    { Sid: "OwnerAccess", Effect: "Allow", Principal: { AWS: `arn:aws:iam::${account}:root` }, Action: ["SNS:GetTopicAttributes", "SNS:SetTopicAttributes", "SNS:Subscribe", "SNS:ListSubscriptionsByTopic", "SNS:Publish", "SNS:DeleteTopic"], Resource: topicArn },
    // Only SES, only from this account, only for this product's configuration set (confused-deputy safe).
    { Sid: "SesPublish", Effect: "Allow", Principal: { Service: "ses.amazonaws.com" }, Action: "SNS:Publish", Resource: topicArn,
      Condition: { StringEquals: { "aws:SourceAccount": account }, ArnLike: { "aws:SourceArn": configSetArn } } },
  ],
})]);
const destination = JSON.stringify({ Enabled: true, MatchingEventTypes: ["BOUNCE", "COMPLAINT", "DELIVERY", "REJECT"], SnsDestination: { TopicArn: topicArn } });
const existingDest = aws(["sesv2", "get-configuration-set-event-destinations", "--configuration-set-name", name]).EventDestinations ?? [];
aws(["sesv2", existingDest.some((d) => d.Name === "events") ? "update-configuration-set-event-destination" : "create-configuration-set-event-destination",
  "--configuration-set-name", name, "--event-destination-name", "events", "--event-destination", destination]);
console.log(`  = events -> ${topicArn}`);

// ------------------------------------------------------------------ 3. least-privilege sender
step(`IAM sender ses-sender-${name}`);
const userName = `ses-sender-${name}`;
if (!aws(["iam", "get-user", "--user-name", userName], { allowFail: true })) {
  aws(["iam", "create-user", "--user-name", userName, "--tags", `Key=project,Value=${project.slug}`, `Key=env,Value=${envName}`]);
  console.log("  + user created");
}
aws(["iam", "put-user-policy", "--user-name", userName, "--policy-name", "ses-send-only", "--policy-document", JSON.stringify({
  Version: "2012-10-17",
  Statement: [{
    Effect: "Allow",
    Action: ["ses:SendEmail"],
    // Sender identities only. (In the SES sandbox, sending to a *verified recipient* also needs
    // permission on that recipient's identity; we deliberately don't grant that, so in the sandbox
    // product keys send to the mailbox simulator only. Production access removes that check.)
    Resource: [...identityArns, configSetArn],
    Condition: { StringEquals: { "ses:FromAddress": [txFrom, ...(productFrom ? [productFrom] : [])] } },
  }],
})]);
console.log(`  = may send only as ${[txFrom, productFrom].filter(Boolean).join(", ")}`);

const keys = aws(["iam", "list-access-keys", "--user-name", userName]).AccessKeyMetadata ?? [];
const haveKeyInConvex = convexEnvExists("AWS_SES_SECRET_ACCESS_KEY");
if (keys.length === 0 || has("rotate-key") || !haveKeyInConvex) {
  // At most 2 keys per user: make room, then create, store, and drop the old ones.
  if (keys.length >= 2) aws(["iam", "delete-access-key", "--user-name", userName, "--access-key-id", keys[0].AccessKeyId]);
  const { AccessKey } = aws(["iam", "create-access-key", "--user-name", userName]);
  convexEnv("AWS_SES_ACCESS_KEY_ID", AccessKey.AccessKeyId);
  convexEnv("AWS_SES_SECRET_ACCESS_KEY", AccessKey.SecretAccessKey);
  for (const k of keys) if (k.AccessKeyId !== AccessKey.AccessKeyId) {
    aws(["iam", "delete-access-key", "--user-name", userName, "--access-key-id", k.AccessKeyId], { allowFail: true });
  }
  console.log(`  + new access key stored in Convex (${envName}); not printed, not written to disk`);
} else {
  console.log("  = existing access key kept (use --rotate-key to replace it)");
}

// ------------------------------------------------------------------ 4. Convex env
step(`Convex env (${envName})`);
convexEnv("AWS_SES_REGION", em.region);
convexEnv("EMAIL_CONFIGURATION_SET", name);
convexEnv("EMAIL_FROM_TRANSACTIONAL", displayName(em.transactionalLocalPart, em.transactionalDomain));
if (productFrom) convexEnv("EMAIL_FROM_PRODUCT", displayName(em.productLocalPart, productDomain));
convexEnv("EMAIL_SNS_TOPIC_ARN", topicArn);
if (!convexEnvExists("EMAIL_UNSUBSCRIBE_SECRET")) {
  convexEnv("EMAIL_UNSUBSCRIBE_SECRET", randomBytes(32).toString("base64url")); // stable: old links keep working
}
console.log("  = done");

// ------------------------------------------------------------------ 5. subscribe the endpoint
step("SNS subscription");
const endpoint = `${siteUrl}/email/events`;
const subs = () => (aws(["sns", "list-subscriptions-by-topic", "--topic-arn", topicArn]).Subscriptions ?? []).filter((s) => s.Endpoint === endpoint);
if (!subs().some((s) => s.SubscriptionArn.startsWith("arn:"))) {
  if (!subs().length) aws(["sns", "subscribe", "--topic-arn", topicArn, "--protocol", "https", "--notification-endpoint", endpoint]);
  // The endpoint confirms only after verifying AWS's signature on the confirmation message.
  let confirmed = false;
  for (let i = 0; i < 20 && !confirmed; i++) {
    await sleep(3000);
    confirmed = subs().some((s) => s.SubscriptionArn.startsWith("arn:"));
  }
  console.log(confirmed ? "  ✔ confirmed (signature verified by the backend)" : "  ! still pending: check `npx convex logs`; is the backend deployed?");
} else {
  console.log("  = already confirmed");
}

// ------------------------------------------------------------------ 6. status
step("Status");
for (const d of [em.transactionalDomain, productDomain].filter(Boolean)) {
  let id;
  for (let i = 0; i < 10; i++) {
    id = aws(["sesv2", "get-email-identity", "--email-identity", d]);
    if (id.VerifiedForSendingStatus) break;
    await sleep(6000);
  }
  console.log(`  ${d}: DKIM ${id.DkimAttributes?.Status}, sending ${id.VerifiedForSendingStatus ? "✔ verified" : "pending (DNS can take a few minutes; re-run to check)"}`);
}
const acct = aws(["sesv2", "get-account"]);
console.log(`  SES account: ${acct.ProductionAccessEnabled ? "✔ production" : `SANDBOX (only verified recipients and simulator addresses; ${acct.SendQuota?.Max24HourSend}/day)`}`);
if (!acct.ProductionAccessEnabled) console.log("    Request production access: AWS console > SES > Account dashboard > Request production access.");

const testTo = opt("test");
if (testTo) {
  step(`Test send to ${testTo}`);
  const r = spawnSync("npx", ["convex", "run", ...(prod ? ["--prod"] : []), "email:sendTest", JSON.stringify({ to: testTo })], { cwd: BACKEND, encoding: "utf8" });
  console.log(r.status === 0 ? "  ✔ queued. Check the emailLog table, or `npx convex logs`." : `  ✖ ${r.stderr || r.stdout}`);
}
console.log("\n✔ Email is set up.");
