#!/usr/bin/env node
/**
 * Create a new, fully wired project from this starter.
 *
 *   pnpm new <slug> ["Display Name"] [--dir <parent>] [--team <convex-team>] [--github]
 *
 * In about a minute you get a sibling folder with:
 *   - a new Clerk app (email code + Google, aud:"convex" token claim, iOS app registered, Native API on)
 *   - a new Convex project (dev deployment, CLERK_JWT_ISSUER_DOMAIN set, functions pushed)
 *   - web/.env.local and apple/Config/Local.xcconfig filled in (incl. optional PostHog analytics)
 *   - deps installed, Xcode project generated, checks run, first git commit
 *
 * One-time machine setup: `npx convex login` and `npx -y clerk@latest auth login`.
 * Your personal defaults (Apple team, bundle id prefix, Convex team) live in
 * starter.config.json (git-ignored); the first run asks for them.
 * Safe to re-run after a failure: finished steps are recorded in .starter-state.json.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { CONFIG_FILE, loadUserConfig } from "./lib/config.mjs";

// ---------------------------------------------------------------- arguments
const STARTER = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return undefined;
  const value = argv[i + 1];
  argv.splice(i, value && !value.startsWith("--") ? 2 : 1);
  return value && !value.startsWith("--") ? value : true;
};
const parentDir = resolve(flag("dir") ?? dirname(STARTER));
const teamFlag = flag("team");
const withGithub = flag("github") === true;
const [slug, displayArg] = argv;

if (!slug || !/^[a-z][a-z0-9-]{1,38}$/.test(slug)) {
  die('Usage: pnpm new <slug> ["Display Name"]   (slug: lowercase letters, digits, dashes)');
}
const config = await ensureUserConfig();
const convexTeam = teamFlag ?? config.convexTeam;
if (!convexTeam) die(`Set "convexTeam" in ${CONFIG_FILE} (your team slug from dashboard.convex.dev) or pass --team.`);
const displayName = displayArg ?? slug.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
const pascal = displayName.replace(/[^A-Za-z0-9]+/g, " ").trim().split(" ")
  .map((w) => w[0].toUpperCase() + w.slice(1)).join("") || "App";
const appleTeam = config.appleTeamId || "";
const bundlePrefix = config.bundleIdPrefix || "com.example";
const bundleId = `${bundlePrefix}.${slug.replace(/-/g, "")}`;
const dest = join(parentDir, slug);
const statePath = join(dest, ".starter-state.json");

// ---------------------------------------------------------------- helpers
function die(msg) { console.error(`\n✖ ${msg}`); process.exit(1); }
function read(p) { return readFileSync(p, "utf8"); }
function step(name) { console.log(`\n▸ ${name}`); }
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: dest, stdio: opts.capture ? "pipe" : "inherit", encoding: "utf8", env: { ...process.env, ...opts.env } });
  if (r.status !== 0 && !opts.allowFail) {
    if (opts.capture) process.stderr.write(r.stderr || r.stdout || "");
    die(`${cmd} ${args.join(" ")} failed`);
  }
  return r;
}
function clerk(args, body) {
  const full = ["-y", "clerk@latest", ...args, "--mode", "agent"];
  if (body) full.push("-d", JSON.stringify(body), "--yes");
  const r = run("npx", full, { capture: true });
  const out = r.stdout.trim();
  const start = out.search(/[{[]/);
  try { return start === -1 ? {} : JSON.parse(out.slice(start)); }
  catch { die(`Unexpected Clerk CLI output for ${args.join(" ")}:\n${out}`); }
}
let state = {};
function save(patch) { state = { ...state, ...patch }; writeFileSync(statePath, JSON.stringify(state, null, 2)); }
function replaceIn(rel, pairs) {
  const p = join(dest, rel);
  if (!existsSync(p)) return;
  let s = read(p);
  for (const [a, b] of pairs) s = s.split(a).join(b);
  writeFileSync(p, s);
}

// ---------------------------------------------------------------- preflight
step(`Creating "${displayName}" in ${dest}`);
for (const [bin, hint] of [["pnpm", "corepack enable"], ["xcodegen", "brew install xcodegen"], ["git", "xcode-select --install"]]) {
  if (spawnSync("which", [bin]).status !== 0) die(`${bin} not found. Install: ${hint}`);
}
if (!existsSync(join(homedir(), ".convex/config.json"))) die("Not logged in to Convex. Run: npx convex login");
const who = spawnSync("npx", ["-y", "clerk@latest", "whoami", "--mode", "agent"], { encoding: "utf8" });
if (/auth_required|Not logged in/.test(who.stdout + who.stderr)) die("Not logged in to Clerk. Run: npx clerk auth login");
if (!appleTeam) console.warn(`  ! No appleTeamId in ${CONFIG_FILE}; skipping Clerk iOS registration.`);

if (existsSync(dest)) {
  if (!existsSync(statePath)) die(`${dest} already exists and wasn't created by this script.`);
  state = JSON.parse(read(statePath));
  console.log("  resuming previous run");
}

// ---------------------------------------------------------------- 1. copy template
if (!state.copied) {
  step("Copying template");
  const files = execFileSync("git", ["-C", STARTER, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
    .split("\0").filter(Boolean)
    // Template-only files stay behind (your products are private and not MIT-licensed by default).
    .filter((f) => !["scripts/new-project.mjs", "backend/.env.local", "LICENSE", "starter.config.example.json", CONFIG_FILE].includes(f))
    .filter((f) => existsSync(join(STARTER, f)));
  mkdirSync(dest, { recursive: true });
  for (const f of files) {
    mkdirSync(dirname(join(dest, f)), { recursive: true });
    cpSync(join(STARTER, f), join(dest, f), { verbatimSymlinks: true });
  }
  save({ copied: true });

  step("Renaming");
  replaceIn("apple/project.yml", [
    ["name: Starter\n", `name: ${pascal}\n`],
    ["\n  Starter:\n", `\n  ${pascal}:\n`],
    ["CFBundleDisplayName: Starter", `CFBundleDisplayName: ${JSON.stringify(displayName)}`],
    ["PRODUCT_NAME: Starter", `PRODUCT_NAME: ${pascal}`],
  ]);
  replaceIn("apple/App/RootView.swift", [['.navigationTitle("Starter")', `.navigationTitle(${JSON.stringify(displayName)})`]]);
  replaceIn("web/index.html", [["<title>Starter</title>", `<title>${displayName}</title>`]]);
  replaceIn("web/src/App.tsx", [[">Starter<", `>${displayName}<`]]);
  for (const f of ["AGENTS.md", ".github/workflows/ci.yml", "package.json"]) {
    replaceIn(f, [["-scheme Starter", `-scheme ${pascal}`], ["Starter.xcodeproj", `${pascal}.xcodeproj`], ['"name": "starter"', `"name": ${JSON.stringify(slug)}`]]);
  }
  // Template-only script entries.
  const pkg = JSON.parse(read(join(dest, "package.json")));
  delete pkg.scripts.new;
  writeFileSync(join(dest, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
}

// ---------------------------------------------------------------- 2. Clerk
if (!state.clerkAppId) {
  step("Creating Clerk app");
  const app = clerk(["api", "--platform", "/platform/applications"], { name: displayName });
  const dev = app.instances?.find((i) => i.environment_type === "development");
  if (!app.application_id || !dev?.publishable_key) die(`Clerk app creation returned no app/key:\n${JSON.stringify(app)}`);
  save({ clerkAppId: app.application_id, clerkPublishableKey: dev.publishable_key });
}
// The project's identity, committed in its (private) repo. Scripts like `ship` read it.
writeFileSync(join(dest, "project.json"), JSON.stringify({
  name: displayName, slug, bundleId, appleTeamId: appleTeam, clerkAppId: state.clerkAppId, convexTeam,
  cloudflareKeychainService: config.cloudflareKeychainService || "starter-cloudflare",
  // Defaults to your shared PostHog project; events carry product=<slug>. Swap in a dedicated phc_ token any time.
  posthog: { projectToken: config.posthog?.projectToken || "", host: config.posthog?.host || "https://eu.i.posthog.com" },
}, null, 2) + "\n");
const issuer = "https://" + Buffer.from(state.clerkPublishableKey.split("_")[2], "base64").toString("utf8").replace(/\$$/, "");

if (!state.clerkConfigured) {
  step("Configuring Clerk (aud:convex claim, passwordless)");
  run("npx", ["-y", "clerk@latest", "config", "patch", "--app", state.clerkAppId, "--instance", "dev", "--yes", "--mode", "agent",
    "--json", JSON.stringify({ session: { claims: { aud: "convex" } }, auth_password: { enabled: false, required: false } })], { capture: true });
  if (appleTeam) {
    const base = `/platform/applications/${state.clerkAppId}/instances/development`;
    clerk(["api", "--platform", `${base}/native_applications/ios`], { bundle_id: bundleId, app_id_prefix: appleTeam });
    clerk(["api", "--platform", "-X", "PATCH", `${base}/native_settings`], { api_enabled: true });
  }
  save({ clerkConfigured: true });
}

// ---------------------------------------------------------------- 3. Convex
const backendEnv = join(dest, "backend/.env.local");
if (!state.convexCreated) {
  step("Installing dependencies");
  run("pnpm", ["install", "--silent"]);

  if (!existsSync(backendEnv)) {
    step("Creating Convex project");
    // The first push fails until CLERK_JWT_ISSUER_DOMAIN is set; the project and
    // .env.local are created before that, which is all we need here.
    const r = spawnSync("npx", ["convex", "dev", "--once", "--configure", "new", "--team", convexTeam, "--project", slug], {
      cwd: join(dest, "backend"), encoding: "utf8", env: { ...process.env, CONVEX_AGENT_MODE: "" },
    });
    if (!existsSync(backendEnv)) {
      die(`Convex project creation failed (check \`npx convex login\` and --team):\n${r.stdout}\n${r.stderr}`);
    }
  }
  rmSync(join(dest, "backend/.gitignore"), { force: true }); // root .gitignore already covers .env.local
  save({ convexCreated: true });
}
if (!state.convexConfigured) {
  step("Configuring Convex");
  const opts = { env: { CONVEX_AGENT_MODE: "" } };
  const set = spawnSync("npx", ["convex", "env", "set", "CLERK_JWT_ISSUER_DOMAIN", issuer], { cwd: join(dest, "backend"), encoding: "utf8" });
  if (set.status !== 0) die(`Setting CLERK_JWT_ISSUER_DOMAIN failed:\n${set.stdout}\n${set.stderr}`);
  const ph = config.posthog ?? {};
  const analyticsEnv = { APP_SLUG: slug, APP_NAME: displayName, APP_ENV: "development",
    ...(ph.projectToken ? { POSTHOG_PROJECT_TOKEN: ph.projectToken, POSTHOG_HOST: new URL(ph.host || "https://eu.i.posthog.com").host } : {}) };
  for (const [k, v] of Object.entries(analyticsEnv)) {
    spawnSync("npx", ["convex", "env", "set", `${k}=${v}`], { cwd: join(dest, "backend"), encoding: "utf8" });
  }
  if (!read(backendEnv).includes("CLERK_PUBLISHABLE_KEY=")) {
    writeFileSync(backendEnv, read(backendEnv).trimEnd() + `\nCLERK_PUBLISHABLE_KEY=${state.clerkPublishableKey}\n`);
  }
  const push = spawnSync("npx", ["convex", "dev", "--once"], { cwd: join(dest, "backend"), encoding: "utf8", env: { ...process.env, ...opts.env } });
  if (push.status !== 0) die(`Convex push failed:\n${push.stdout}\n${push.stderr}`);
  save({ convexConfigured: true });
}

// ---------------------------------------------------------------- 4. clients, checks, git
const convexUrl = /CONVEX_URL=(\S+)/.exec(read(backendEnv))?.[1];
if (!state.finished) {
  step("Wiring clients");
  run("node", ["scripts/sync-env.mjs"]);
  spawnSync("xcodegen", ["generate", "--quiet"], { cwd: join(dest, "apple"), stdio: "inherit" });

  step("Running checks");
  run("pnpm", ["check"], { capture: true });

  writeFileSync(join(dest, "README.md"), projectReadme());
  rmSync(statePath, { force: true });

  step("First commit");
  run("git", ["init", "-q", "-b", "main"]);
  run("git", ["config", "core.hooksPath", ".githooks"]); // secret scan on every commit, starting with this one
  run("git", ["add", "-A"]);
  run("git", ["commit", "-q", "-m", `Start ${displayName} from starter`]);
  if (withGithub) run("gh", ["repo", "create", slug, "--private", "--source", ".", "--push"]);
  state.finished = true;
}

console.log(`
✔ ${displayName} is ready: ${dest}

  cd ${dest}
  pnpm dev        backend + web on http://localhost:5173
  pnpm ios        open the Xcode project (iPhone, iPad, Mac)

  Clerk app:  ${state.clerkAppId ?? "(see README)"}   Convex: ${convexUrl}
  Test sign-in: any +clerk_test email, code 424242
`);

function projectReadme() {
  return `# ${displayName}

Started from the starter template on ${new Date().toISOString().slice(0, 10)}.
Read [SECURITY.md](SECURITY.md) and [AGENTS.md](AGENTS.md) before adding features.

\`\`\`sh
pnpm dev     # Convex (watch + push) and web on http://localhost:5173
pnpm ios     # generate + open the Xcode project
pnpm check   # typecheck, lint, isolation + rate-limit tests
pnpm ship --domain ${slug}.com   # first deploy: Clerk prod, Convex prod, Railway, Cloudflare DNS
pnpm ship    # redeploy
pnpm email:setup [--prod] [--product-domain ${slug}.com]   # Amazon SES email
\`\`\`

| | |
| --- | --- |
| Clerk app | \`${state.clerkAppId}\` (dashboard.clerk.com) |
| Convex | ${convexUrl} |
| Bundle id | \`${bundleId}\` |
| Test sign-in | any \`+clerk_test\` email, code \`424242\` |

Pattern for new features: copy \`backend/convex/notes.ts\`, then add a test to
\`backend/convex/isolation.test.ts\`. Delete the notes example when you no longer need it.
`;
}

/** Load starter.config.json; on first run, ask for the values (only in an interactive terminal). */
async function ensureUserConfig() {
  const existing = loadUserConfig(STARTER);
  if (existing.convexTeam && existing.bundleIdPrefix) return existing;
  if (!process.stdin.isTTY) {
    die(`${CONFIG_FILE} is missing or incomplete. Copy starter.config.example.json to ${CONFIG_FILE} and fill it in.`);
  }
  console.log(`\nFirst run: a few personal defaults, saved to ${CONFIG_FILE} (git-ignored).\n`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (q, def) => (await rl.question(`  ${q}${def ? ` [${def}]` : ""}: `)).trim() || def || "";
  const cfg = {
    convexTeam: await ask("Convex team slug (dashboard.convex.dev URL)", existing.convexTeam),
    bundleIdPrefix: await ask("Bundle id prefix (reverse domain)", existing.bundleIdPrefix || "com.example"),
    appleTeamId: await ask("Apple Team ID (10 chars; empty to skip iOS)", existing.appleTeamId || detectAppleTeam()),
    cloudflareKeychainService: await ask("Keychain item name for your Cloudflare token", existing.cloudflareKeychainService || "starter-cloudflare"),
  };
  rl.close();
  writeFileSync(join(STARTER, CONFIG_FILE), JSON.stringify(cfg, null, 2) + "\n");
  return cfg;
}

/** The Apple team Xcode is signed into, if there is exactly one. */
function detectAppleTeam() {
  const out = spawnSync("defaults", ["read", "com.apple.dt.Xcode", "IDEProvisioningTeamByIdentifier"], { encoding: "utf8" }).stdout ?? "";
  const ids = [...new Set([...out.matchAll(/teamID = (\w{10});/g)].map((m) => m[1]))];
  return ids.length === 1 ? ids[0] : "";
}
