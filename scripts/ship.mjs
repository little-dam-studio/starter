#!/usr/bin/env node
/**
 * Ship this project to production on Railway (web) + Convex (backend) + Clerk,
 * with DNS on Cloudflare.
 *
 *   pnpm ship --domain myidea.com          first time: sets everything up, then deploys
 *   pnpm ship                              later: redeploy backend + web
 *   pnpm ship --status                     show Clerk / domain verification status
 *   pnpm ship --domain x.com --dry-run     print the plan and DNS records, change nothing
 *
 * Options: --workspace <railway workspace>  --no-dns (print records instead of writing them)
 *
 * One-time machine setup:
 *   railway login
 *   npx -y clerk@latest auth login        (already needed for `pnpm new`)
 *   Cloudflare API token, scoped to "Zone:DNS:Edit" + "Zone:Zone Settings:Read" on your zones,
 *   stored in the macOS Keychain, NOT in a file:
 *     security add-generic-password -U -s starter-cloudflare -a "$USER" -w
 *   (use the item name from "cloudflareKeychainService" in starter.config.json / project.json)
 *   Run it in a real terminal window (the prompt needs a TTY). -w with no value prompts for the
 *   token so it never lands in shell history; -U replaces an existing (e.g. empty) entry.
 *
 * What it does on first run (resumable; progress is kept in .ship-state.json, git-ignored):
 *   1. Clerk production instance for --domain, passwordless, aud:"convex" claim, iOS app registered
 *   2. Clerk DNS records -> Cloudflare (DNS-only, as Clerk requires)
 *   3. Convex production: CLERK_JWT_ISSUER_DOMAIN set, functions deployed
 *   4. Railway project + "web" service, PUBLIC build variables set, deployed from this folder
 *   5. Custom domain on Railway -> Cloudflare record (proxied when the zone's SSL mode is "Full")
 *   6. apple/Config/Production.xcconfig for App Store builds
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadProject } from "./lib/config.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const has = (f) => argv.includes(`--${f}`);
const opt = (f) => { const i = argv.indexOf(`--${f}`); return i === -1 ? undefined : argv[i + 1]; };

const manifest = loadProject(ROOT);
if (!manifest.clerkAppId) die("project.json has no clerkAppId. Ship projects created with `pnpm new`, not the template itself.");
const statePath = join(ROOT, ".ship-state.json");
let state = readJson(statePath) ?? {};
const domain = (opt("domain") ?? state.domain)?.toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, "");
const dryRun = has("dry-run");
const writeDns = !has("no-dns");

// ------------------------------------------------------------------ helpers
function die(msg) { console.error(`\n✖ ${msg}`); process.exit(1); }
function readJson(p) { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return undefined; } }
function save(patch) { state = { ...state, ...patch }; if (!dryRun) writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n"); }
function step(s) { console.log(`\n▸ ${s}`); }
function sh(cmd, args, { cwd = ROOT, allowFail = false, inherit = false, input } = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", stdio: inherit ? "inherit" : "pipe", input, env: { ...process.env, CONVEX_AGENT_MODE: "" } });
  if (r.status !== 0 && !allowFail) die(`${cmd} ${args.join(" ")} failed:\n${r.stdout ?? ""}${r.stderr ?? ""}`);
  return r;
}
function json(text) {
  const i = text.search(/[{[]/);
  if (i === -1) return undefined;
  try { return JSON.parse(text.slice(i)); } catch { return undefined; }
}
const clerk = (args, opts) => sh("npx", ["-y", "clerk@latest", ...args, "--mode", "agent"], opts);
const clerkJson = (args, opts) => json(clerk(args, opts).stdout) ?? {};
const railway = (args, opts) => sh("railway", args, opts);

/** Find DNS-record-shaped objects anywhere in a JSON blob (CLI output shapes vary). */
function findRecords(node, out = []) {
  if (Array.isArray(node)) node.forEach((n) => findRecords(n, out));
  else if (node && typeof node === "object") {
    const type = String(node.type ?? node.recordType ?? node.record_type ?? "").toUpperCase();
    const name = node.name ?? node.host ?? node.hostname ?? node.fqdn ?? node.from;
    const value = node.value ?? node.target ?? node.content ?? node.requiredValue ?? node.to;
    if (["CNAME", "TXT", "A", "AAAA", "MX"].includes(type) && name && value) {
      out.push({ type, name: String(name), content: String(value) });
    } else Object.values(node).forEach((v) => findRecords(v, out));
  }
  return out;
}

// ------------------------------------------------------------------ Cloudflare
function cfToken() {
  if (process.env.CLOUDFLARE_API_TOKEN) return process.env.CLOUDFLARE_API_TOKEN;
  try {
    return execFileSync("security", ["find-generic-password", "-s", manifest.cloudflareKeychainService, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch { return undefined; }
}
async function cf(path, init = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${cfToken()}`, "Content-Type": "application/json", ...init.headers },
  });
  const body = await res.json();
  if (!body.success) die(`Cloudflare ${path}: ${JSON.stringify(body.errors)}`);
  return body.result;
}
async function cfZone() {
  const labels = domain.split(".");
  for (let i = 0; i < labels.length - 1; i++) {
    const name = labels.slice(i).join(".");
    const [zone] = await cf(`/zones?name=${name}`);
    if (zone) return zone;
  }
  die(`No Cloudflare zone found for ${domain}. Add the domain to Cloudflare first.`);
}
/** Make record names fully qualified. Relative names are relative to the app domain. */
function fqdn(name, zoneName) {
  const n = name.replace(/\.$/, "").toLowerCase();
  if (n === "@" || n === "") return domain;
  if (n === domain || n.endsWith(`.${domain}`) || n === zoneName || n.endsWith(`.${zoneName}`)) return n;
  return `${n}.${domain}`;
}
async function applyDns(records, { proxied }) {
  if (records.length === 0) return;
  if (!writeDns || dryRun || !cfToken()) {
    console.log(`  ${dryRun ? "(dry run) " : ""}Add these DNS records in Cloudflare:`);
    for (const r of records) console.log(`    ${r.type.padEnd(5)} ${r.name}  ->  ${r.content}${r.type === "CNAME" ? (proxied ? "  (proxied)" : "  (DNS only)") : ""}`);
    if (!cfToken() && writeDns && !dryRun) console.log("  (No Cloudflare token in Keychain, so add them by hand or see the setup notes at the top of scripts/ship.mjs.)");
    return;
  }
  const zone = await cfZone();
  for (const r of records) {
    const name = fqdn(r.name, zone.name);
    const want = { type: r.type, name, content: r.content, ttl: 1, proxied: r.type === "CNAME" ? proxied : false };
    const existing = await cf(`/zones/${zone.id}/dns_records?type=${r.type}&name=${encodeURIComponent(name)}`);
    const same = existing.find((e) => e.content.replace(/^"|"$/g, "") === r.content.replace(/^"|"$/g, ""));
    if (same) { console.log(`  = ${r.type} ${name} already set`); continue; }
    if (existing.length && r.type === "CNAME") {
      if (!has("force-dns")) die(`${name} already has a CNAME to ${existing[0].content}. Re-run with --force-dns to replace it.`);
      await cf(`/zones/${zone.id}/dns_records/${existing[0].id}`, { method: "PUT", body: JSON.stringify(want) });
      console.log(`  ~ ${r.type} ${name} -> ${r.content} (replaced)`);
      continue;
    }
    await cf(`/zones/${zone.id}/dns_records`, { method: "POST", body: JSON.stringify(want) });
    console.log(`  + ${r.type} ${name} -> ${r.content}${want.proxied ? " (proxied)" : ""}`);
  }
}

// ------------------------------------------------------------------ status only
if (has("status")) {
  clerk(["link", "--app", manifest.clerkAppId]);
  const s = clerkJson(["deploy", "status"], { allowFail: true });
  console.log(`Clerk: ${s.complete ? "✔ verified" : `pending (${s.state})`}`);
  if (s.nextAction) console.log(`  next: ${s.nextAction}`);
  if (state.domain) console.log(sh("railway", ["domain", "status", state.domain, "--service", "web"], { allowFail: true }).stdout);
  process.exit(0);
}

// ------------------------------------------------------------------ preflight
if (!domain) die("First ship needs a domain: pnpm ship --domain myidea.com");
if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) die(`"${domain}" doesn't look like a domain.`);
if (state.domain && state.domain !== domain) die(`This project already ships to ${state.domain}. Edit .ship-state.json to change it.`);
step(`Shipping ${manifest.name} -> https://${domain}${dryRun ? "  (dry run)" : ""}`);
if (dryRun) {
  console.log(`
  Plan:
    Clerk   production instance for ${domain} (Frontend API: clerk.${domain}), DNS-only records in Cloudflare
    Convex  prod deployment, CLERK_JWT_ISSUER_DOMAIN=https://clerk.${domain}, deploy functions
    Railway project "${manifest.slug}", service "web" (web/Dockerfile via railway.json), domain ${domain}
    Apple   apple/Config/Production.xcconfig with the pk_live key and prod Convex host
  Nothing was changed.`);
  process.exit(0);
}
if (spawnSync("which", ["railway"]).status !== 0) die("Railway CLI missing: brew install railway");
if (sh("railway", ["whoami"], { allowFail: true }).status !== 0) die("Not logged in to Railway. Run: railway login");
if (/auth_required|Not logged in/.test(clerk(["whoami"], { allowFail: true }).stdout)) die("Not logged in to Clerk. Run: npx -y clerk@latest auth login");
if (writeDns && !cfToken()) console.log("  ! No Cloudflare token found. DNS records will be printed for you to add by hand.");
if (!state.domain) save({ domain });


// ------------------------------------------------------------------ 1. Clerk production
if (!state.clerkProdKey) {
  step("Clerk: production instance");
  clerk(["link", "--app", manifest.clerkAppId]);
  const res = clerkJson(["deploy", "--domain", domain, "--yes"], { allowFail: true });
  if (res.nextAction) console.log(`  ${res.nextAction}`);
  const app = clerkJson(["api", "--platform", `/platform/applications/${manifest.clerkAppId}`]);
  const prod = app.instances?.find((i) => i.environment_type === "production");
  if (!prod?.publishable_key) die("Clerk did not create a production instance. See the message above, fix it, and re-run.");
  const fapiHost = Buffer.from(prod.publishable_key.split("_")[2], "base64").toString("utf8").replace(/\$$/, "");
  save({ clerkProdKey: prod.publishable_key, clerkFapiHost: fapiHost });
}

if (!state.clerkProdConfigured) {
  step("Clerk: production settings");
  clerk(["config", "patch", "--app", manifest.clerkAppId, "--instance", "prod", "--yes", "--json", JSON.stringify({
    session: { claims: { aud: "convex" } },
    auth_password: { enabled: false, required: false },
    // Google in production needs your own OAuth credentials. Off until you add them.
    connection_oauth_google: { enabled: false },
  })]);
  const team = manifest.appleTeamId;
  if (team) {
    const base = `/platform/applications/${manifest.clerkAppId}/instances/production`;
    const ios = clerkJson(["api", "--platform", `${base}/native_applications/ios`]);
    if (!JSON.stringify(ios).includes(manifest.bundleId)) {
      clerk(["api", "--platform", `${base}/native_applications/ios`, "-d", JSON.stringify({ bundle_id: manifest.bundleId, app_id_prefix: team }), "--yes"]);
    }
    clerk(["api", "--platform", "-X", "PATCH", `${base}/native_settings`, "-d", JSON.stringify({ api_enabled: true }), "--yes"]);
  }
  save({ clerkProdConfigured: true });
}

if (!state.clerkDns) {
  step("Clerk: DNS records");
  const status = clerkJson(["deploy", "status"], { allowFail: true });
  const records = findRecords(status.pendingDnsRecords ?? status);
  if (records.length === 0 && !status.complete) console.log("  Clerk reported no pending DNS records yet. Re-run `pnpm ship` in a minute if verification stalls.");
  await applyDns(records, { proxied: false }); // Clerk records must never be proxied
  save({ clerkDns: true });
}

// ------------------------------------------------------------------ 2. Convex production
step("Convex: production deploy");
const backend = join(ROOT, "backend");
if (!state.convexIssuerSet) {
  sh("npx", ["convex", "env", "set", "--prod", "CLERK_JWT_ISSUER_DOMAIN", `https://${state.clerkFapiHost}`], { cwd: backend });
  save({ convexIssuerSet: true });
}
const posthogIngestHost = new URL(manifest.posthogHost).host; // e.g. eu.i.posthog.com
const prodEnv = { APP_SLUG: manifest.slug, APP_NAME: manifest.name, APP_ENV: "production",
  ...(manifest.posthogToken ? { POSTHOG_PROJECT_TOKEN: manifest.posthogToken, POSTHOG_HOST: posthogIngestHost } : {}) };
for (const [k, v] of Object.entries(prodEnv)) sh("npx", ["convex", "env", "set", "--prod", `${k}=${v}`], { cwd: backend });
const deployOut = sh("npx", ["convex", "deploy"], { cwd: backend });
const convexProdUrl = /https:\/\/[a-z0-9-]+\.convex\.cloud/.exec(deployOut.stdout + deployOut.stderr)?.[0] ?? state.convexProdUrl;
if (!convexProdUrl) die(`Couldn't find the production Convex URL in the deploy output:\n${deployOut.stdout}`);
save({ convexProdUrl });
console.log(`  ✔ ${convexProdUrl}`);

// ------------------------------------------------------------------ 3. Railway
if (!state.railwayProject) {
  step("Railway: project + web service");
  // Scripts must name the workspace explicitly. Use the only one, or --workspace.
  let ws = opt("workspace");
  if (!ws) {
    const projects = json(railway(["list", "--json"], { allowFail: true }).stdout) ?? [];
    const names = [...new Set(projects.map((p) => (p.workspace ?? p.team)?.name).filter(Boolean))];
    if (names.length === 1) ws = names[0];
    else if (names.length > 1) die(`You have several Railway workspaces (${names.join(", ")}). Re-run with --workspace "<name>".`);
  }
  const init = json(railway(["init", "--name", manifest.slug, "--json", ...(ws ? ["--workspace", ws] : [])]).stdout);
  railway(["add", "--service", "web", "--json"]);
  railway(["link", "--service", "web"], { allowFail: true });
  save({ railwayProject: init?.id ?? init?.projectId ?? true });
}

step("Railway: variables (public values only)");
const convexHost = new URL(convexProdUrl).host;
railway(["variable", "set", "--service", "web", "--skip-deploys",
  `VITE_CONVEX_URL=${convexProdUrl}`,
  `VITE_CLERK_PUBLISHABLE_KEY=${state.clerkProdKey}`,
  `CLERK_FAPI_HOST=${state.clerkFapiHost}`,
  `CONVEX_HOST=${convexHost}`,
  // Analytics (optional, public phc_ token). Caddy proxies /ingest to these hosts.
  `VITE_POSTHOG_PROJECT_TOKEN=${manifest.posthogToken}`,
  `VITE_POSTHOG_HOST=${manifest.posthogHost}`,
  `VITE_APP_SLUG=${manifest.slug}`,
  `POSTHOG_HOST=${posthogIngestHost}`,
  `POSTHOG_ASSETS_HOST=${posthogIngestHost.replace(".i.posthog.com", "-assets.i.posthog.com")}`,
  "PORT=8080",
]);

step("Railway: build + deploy web");
railway(["up", "--service", "web", "--ci"], { inherit: true });

if (!state.railwayDomain) {
  step("Railway: custom domain");
  const out = railway(["domain", domain, "--service", "web", "--port", "8080", "--json"], { allowFail: true });
  const records = findRecords(json(out.stdout) ?? {});
  if (records.length === 0) console.log(`  Railway output:\n${out.stdout}${out.stderr}`);
  let proxied = false;
  if (cfToken()) {
    const zone = await cfZone();
    const ssl = await cf(`/zones/${zone.id}/settings/ssl`);
    proxied = ssl.value === "full"; // Railway needs "Full" (not "Full (strict)") behind the proxy
    if (!proxied) console.log(`  Cloudflare SSL mode is "${ssl.value}", so the record stays DNS-only. Set it to "Full" to put the site behind Cloudflare's proxy/WAF.`);
  }
  await applyDns(records, { proxied });
  save({ railwayDomain: true });
}

// ------------------------------------------------------------------ 4. Apple
const xcconfig = join(ROOT, "apple/Config/Production.xcconfig");
writeFileSync(xcconfig, `// Generated by \`pnpm ship\`. Git-ignored. PUBLIC values only.\nCONVEX_DEPLOYMENT_HOST = ${convexHost}\nCLERK_PUBLISHABLE_KEY = ${state.clerkProdKey}\n` +
  `POSTHOG_PROJECT_TOKEN = ${manifest.posthogToken}\nPOSTHOG_HOST = ${posthogIngestHost}\n`);

// ------------------------------------------------------------------ summary
const status = clerkJson(["deploy", "status"], { allowFail: true });
console.log(`
✔ Shipped ${manifest.name}

  Web       https://${domain}   (SSL can take a few minutes after DNS)
  Backend   ${convexProdUrl}
  Clerk     ${status.complete ? "verified" : `waiting for verification (${status.state ?? "pending"})`}
  Apple     Release builds now use apple/Config/Production.xcconfig

  Check progress:   pnpm ship --status
  Redeploy later:   pnpm ship
${status.complete ? "" : `\n  Clerk says: ${status.nextAction ?? "re-run `pnpm ship --status` in a few minutes."}\n`}`);
