// Shared config for the scripts.
//
//   project.json          committed. This project's identity (name, bundle id, Clerk app...).
//                         Empty fields fall back to starter.config.json.
//   starter.config.json   git-ignored. YOUR personal defaults (Apple team, bundle prefix, Convex team...).
//                         `pnpm new` creates it on first run. See starter.config.example.json.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const CONFIG_FILE = "starter.config.json";

export function readJson(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return undefined; }
}

export function loadUserConfig(root) {
  return readJson(join(root, CONFIG_FILE)) ?? {};
}

/** Project values, with personal defaults filled in for anything the project leaves empty. */
export function loadProject(root) {
  const project = readJson(join(root, "project.json")) ?? {};
  const user = loadUserConfig(root);
  const slug = project.slug || "starter";
  return {
    name: project.name || "Starter",
    slug,
    clerkAppId: project.clerkAppId || "",
    appleTeamId: project.appleTeamId || user.appleTeamId || "",
    bundleId: project.bundleId || `${user.bundleIdPrefix || "com.example"}.${slug.replace(/-/g, "")}`,
    convexTeam: project.convexTeam || user.convexTeam || "",
    cloudflareKeychainService:
      project.cloudflareKeychainService || user.cloudflareKeychainService || "starter-cloudflare",
    // Optional analytics. phc_ tokens are public (write-only). Empty = analytics off.
    posthogToken: project.posthog?.projectToken || user.posthog?.projectToken || "",
    posthogHost: project.posthog?.host || user.posthog?.host || "https://eu.i.posthog.com",
    // Email (Amazon SES). Shared transactional sender from your config; product sender per project.
    email: {
      region: user.email?.region || "eu-central-1",
      awsProfile: user.email?.awsProfile || "",
      transactionalDomain: user.email?.transactionalDomain || "",
      transactionalLocalPart: user.email?.transactionalLocalPart || "notifications",
      productDomain: project.email?.productDomain || "",
      productLocalPart: project.email?.productLocalPart || "news",
    },
  };
}
