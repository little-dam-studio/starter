#!/usr/bin/env node
// Blocks commits that contain secrets. Runs as a git pre-commit hook (.githooks/pre-commit,
// enabled by `pnpm install`). It needs no extra tools, so it works on every machine.
//
//   node scripts/scan-secrets.mjs           scan staged changes (what the hook does)
//   node scripts/scan-secrets.mjs --all     scan every tracked file
//
// GitHub push protection and gitleaks in CI are the next layers. This one stops
// the secret before it ever leaves your laptop.
import { execFileSync } from "node:child_process";

const all = process.argv.includes("--all");
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

const CONTENT = [
  [/sk_(live|test)_[A-Za-z0-9]{20,}/, "Clerk secret key"],
  [/whsec_[A-Za-z0-9+/=]{20,}/, "webhook signing secret"],
  [/(prod|dev|preview|project):[a-z0-9-]+\|[A-Za-z0-9+/=]{20,}/, "Convex deploy key"],
  [/sk-or-v1-[A-Za-z0-9]{20,}/, "OpenRouter key"],
  [/sk-ant-[A-Za-z0-9_-]{20,}/, "Anthropic key"],
  [/sk-(proj-)?[A-Za-z0-9_-]{40,}/, "OpenAI key"],
  [/re_[A-Za-z0-9]{8}_[A-Za-z0-9]{20,}/, "Resend key"],
  [/(sk|rk)_live_[A-Za-z0-9]{20,}/, "Stripe live key"],
  [/gh[pousr]_[A-Za-z0-9]{36,}/, "GitHub token"],
  [/AKIA[0-9A-Z]{16}/, "AWS access key"],
  [/phx_[A-Za-z0-9]{20,}/, "PostHog personal API key"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key"],
];
const FILENAMES = [
  [/(^|\/)\.env(\.(?!example$)[^/]+)?$/, "env file"],
  [/(^|\/)(Local|Production)\.xcconfig$/, "local Xcode config"],
  [/\.(p8|p12|pem|key|mobileprovision)$/, "key/certificate file"],
  [/(^|\/)starter\.config\.json$/, "personal starter config"],
];
// Files that legitimately contain the patterns above as detection rules.
const SKIP = new Set(["scripts/scan-secrets.mjs", "web/scripts/check-bundle.mjs", ".gitleaks.toml"]);

const files = (all ? git("ls-files", "-z") : git("diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"))
  .split("\0").filter(Boolean);

const problems = [];
for (const file of files) {
  for (const [re, label] of FILENAMES) if (re.test(file)) problems.push(`${file}: ${label} should not be committed`);
  if (SKIP.has(file)) continue;
  let text;
  try { text = all ? git("show", `HEAD:${file}`) : git("show", `:${file}`); } catch { continue; }
  if (text.includes("\0")) continue; // binary
  text.split("\n").forEach((line, i) => {
    for (const [re, label] of CONTENT) if (re.test(line)) problems.push(`${file}:${i + 1}: looks like a ${label}`);
  });
}

if (problems.length) {
  console.error("✖ Commit blocked: possible secrets\n");
  for (const p of problems) console.error(`  ${p}`);
  console.error("\nSecrets belong in `npx convex env set` (server) or your Keychain, never in git.");
  console.error("If this is a false positive, fix the pattern in scripts/scan-secrets.mjs.");
  process.exit(1);
}
if (all) console.log(`✔ No secrets in ${files.length} tracked files.`);
