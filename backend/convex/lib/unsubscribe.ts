/**
 * Signed one-click unsubscribe tokens (HMAC-SHA256, WebCrypto).
 * token = base64url(email) + "." + base64url(HMAC(secret, "unsubscribe:" + email))
 * Nobody can forge a token for an address without EMAIL_UNSUBSCRIBE_SECRET.
 */
const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function key(secret: string) {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signUnsubscribe(email: string, secret: string): Promise<string> {
  const normalized = email.trim().toLowerCase();
  const sig = await crypto.subtle.sign("HMAC", await key(secret), enc.encode(`unsubscribe:${normalized}`));
  return `${b64url(enc.encode(normalized))}.${b64url(new Uint8Array(sig))}`;
}

/** Returns the email if the token is valid, otherwise null. Constant-time via subtle.verify. */
export async function verifyUnsubscribe(token: string, secret: string): Promise<string | null> {
  const [payload, sig] = token.split(".");
  if (!payload || !sig || token.length > 2048) return null;
  try {
    const email = new TextDecoder().decode(fromB64url(payload));
    const ok = await crypto.subtle.verify("HMAC", await key(secret), fromB64url(sig), enc.encode(`unsubscribe:${email}`));
    return ok ? email : null;
  } catch {
    return null;
  }
}
