// Minimal Cloudflare DNS client for the setup scripts.
// The API token is read from the macOS Keychain (or CLOUDFLARE_API_TOKEN), never from a file.
import { execFileSync } from "node:child_process";

export function cfToken(keychainService) {
  if (process.env.CLOUDFLARE_API_TOKEN) return process.env.CLOUDFLARE_API_TOKEN;
  try {
    return execFileSync("security", ["find-generic-password", "-s", keychainService, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim() || undefined;
  } catch {
    return undefined;
  }
}

export function cloudflare(token) {
  async function api(path, init = {}) {
    const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...init.headers },
    });
    const body = await res.json();
    if (!body.success) {
      const msg = body.errors?.map((e) => e.message).join("; ") ?? res.status;
      throw new Error(`Cloudflare ${path.split("?")[0]}: ${msg}. The token needs Zone:DNS:Edit and Zone:Zone Settings:Read on this zone.`);
    }
    return body.result;
  }

  /** The Cloudflare zone that contains `fqdn` (walks up the labels). */
  async function zoneFor(fqdn) {
    const labels = fqdn.split(".");
    for (let i = 0; i < labels.length - 1; i++) {
      const [zone] = await api(`/zones?name=${labels.slice(i).join(".")}`);
      if (zone) return zone;
    }
    throw new Error(`No Cloudflare zone found for ${fqdn}.`);
  }

  const norm = (v) => String(v).replace(/^"|"$/g, "").replace(/\.$/, "").toLowerCase();

  /**
   * Create a record if it's missing. Never silently overwrites a record that points somewhere
   * else (except with { replace: true }). TXT records with a different value are left alone,
   * because a name can legitimately hold several TXT values.
   */
  async function ensure(zone, { type, name, content, priority, proxied = false }, { replace = false } = {}) {
    const existing = await api(`/zones/${zone.id}/dns_records?type=${type}&name=${encodeURIComponent(name)}`);
    if (existing.some((r) => norm(r.content) === norm(content))) return `= ${type} ${name}`;
    const record = { type, name, content, ttl: 1, proxied: type === "CNAME" ? proxied : false, ...(priority ? { priority } : {}) };
    if (existing.length && (type === "CNAME" || type === "MX")) {
      if (!replace) throw new Error(`${name} already has a ${type} -> ${existing[0].content}. Remove it or re-run with --force-dns.`);
      await api(`/zones/${zone.id}/dns_records/${existing[0].id}`, { method: "PUT", body: JSON.stringify(record) });
      return `~ ${type} ${name} -> ${content} (replaced)`;
    }
    await api(`/zones/${zone.id}/dns_records`, { method: "POST", body: JSON.stringify(record) });
    return `+ ${type} ${name} -> ${content}`;
  }

  async function txtValues(zone, name) {
    return (await api(`/zones/${zone.id}/dns_records?type=TXT&name=${encodeURIComponent(name)}`)).map((r) => norm(r.content));
  }

  return { api, zoneFor, ensure, txtValues };
}
