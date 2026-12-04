// Fails if anything secret-looking made it into the built web bundle.
// Runs after `vite build` (in CI) and from `pnpm test` if dist/ exists.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const dist = new URL("../dist", import.meta.url).pathname;
if (!existsSync(dist)) {
  if (process.argv.includes("--if-built")) process.exit(0);
  console.error("dist/ not found. Run `pnpm build` first.");
  process.exit(1);
}

const PATTERNS = [
  [/sk_(live|test)_[A-Za-z0-9]{10,}/, "Clerk secret key"],
  [/whsec_[A-Za-z0-9+/=]{10,}/, "webhook signing secret"],
  [/sk-or-v1-[A-Za-z0-9]{10,}/, "OpenRouter key"],
  [/sk-ant-[A-Za-z0-9-]{10,}/, "Anthropic key"],
  [/(prod|dev|preview):[a-z0-9-]+\|[A-Za-z0-9+/=]{20,}/, "Convex deploy key"],
  [/phx_[A-Za-z0-9]{20,}/, "PostHog personal API key"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key"],
];

const files = [];
(function walk(dir) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    statSync(p).isDirectory() ? walk(p) : files.push(p);
  }
})(dist);

let failed = false;
for (const file of files) {
  const text = readFileSync(file, "utf8");
  for (const [re, label] of PATTERNS) {
    if (re.test(text)) {
      console.error(`✖ ${label} found in ${file.replace(dist, "dist")}`);
      failed = true;
    }
  }
}
if (failed) process.exit(1);
console.log(`✔ No secrets in ${files.length} bundle files.`);
