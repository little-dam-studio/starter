/**
 * Amazon SNS message signature verification (WebCrypto, runs in Convex's default runtime).
 * https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html
 *
 * Nothing from an SNS POST is trusted until verifySnsMessage() returns true:
 * 1. SigningCertURL must be https://sns.<region>.amazonaws.com/....pem (no other host)
 * 2. the canonical string-to-sign is rebuilt from the message fields
 * 3. the RSA signature (SHA1 for v1, SHA256 for v2) is checked against the cert's public key
 * 4. messages older than 1 hour are rejected (replay protection)
 */
export type SnsMessage = {
  Type: "Notification" | "SubscriptionConfirmation" | "UnsubscribeConfirmation" | string;
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  SubscribeURL?: string;
  Token?: string;
};

const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;
const MAX_AGE_MS = 60 * 60 * 1000;
const certCache = new Map<string, CryptoKey>();

export function isAwsSnsUrl(raw: string | undefined): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && SNS_HOST.test(u.hostname) && u.port === "";
  } catch {
    return false;
  }
}

export function stringToSign(m: SnsMessage): string {
  const keys =
    m.Type === "Notification"
      ? ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"]
      : ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];
  let out = "";
  for (const k of keys) {
    const value = (m as Record<string, string | undefined>)[k];
    if (k === "Subject" && value === undefined) continue;
    out += `${k}\n${value ?? ""}\n`;
  }
  return out;
}

export async function verifySnsMessage(m: SnsMessage, now = Date.now()): Promise<boolean> {
  if (!m || typeof m !== "object") return false;
  if (!["1", "2"].includes(m.SignatureVersion)) return false;
  if (!isAwsSnsUrl(m.SigningCertURL) || !new URL(m.SigningCertURL).pathname.endsWith(".pem")) return false;
  const ts = Date.parse(m.Timestamp);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > MAX_AGE_MS) return false;

  const hash = m.SignatureVersion === "1" ? "SHA-1" : "SHA-256";
  try {
    const key = await publicKey(m.SigningCertURL, hash);
    return await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      base64ToBytes(m.Signature),
      new TextEncoder().encode(stringToSign(m)),
    );
  } catch {
    return false;
  }
}

async function publicKey(certUrl: string, hash: "SHA-1" | "SHA-256"): Promise<CryptoKey> {
  const cacheKey = `${hash} ${certUrl}`;
  const cached = certCache.get(cacheKey);
  if (cached) return cached;
  const res = await fetch(certUrl);
  if (!res.ok) throw new Error(`cert fetch ${res.status}`);
  const der = pemToDer(await res.text());
  const key = await crypto.subtle.importKey(
    "spki",
    extractSpki(der),
    { name: "RSASSA-PKCS1-v1_5", hash },
    false,
    ["verify"],
  );
  certCache.set(cacheKey, key);
  return key;
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function pemToDer(pem: string): Uint8Array<ArrayBuffer> {
  const body = pem.replace(/-----(BEGIN|END) CERTIFICATE-----/g, "").replace(/\s+/g, "");
  return base64ToBytes(body);
}

/** Minimal DER walk: Certificate -> tbsCertificate -> subjectPublicKeyInfo. */
export function extractSpki(der: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  type Tlv = { tag: number; start: number; content: number; end: number };
  const read = (o: number): Tlv => {
    let len = der[o + 1];
    let header = 2;
    if (len & 0x80) {
      const n = len & 0x7f;
      if (n > 4) throw new Error("DER length too large");
      len = 0;
      for (let i = 0; i < n; i++) len = len * 256 + der[o + 2 + i];
      header = 2 + n;
    }
    const end = o + header + len;
    if (end > der.length) throw new Error("DER out of bounds");
    return { tag: der[o], start: o, content: o + header, end };
  };
  const children = (t: Tlv): Tlv[] => {
    const out: Tlv[] = [];
    for (let o = t.content; o < t.end; ) {
      const c = read(o);
      out.push(c);
      o = c.end;
    }
    return out;
  };
  const cert = read(0);
  const [tbs] = children(cert);
  const fields = children(tbs);
  // [0] version is optional; then serial, signature alg, issuer, validity, subject, SPKI.
  const offset = fields[0]?.tag === 0xa0 ? 1 : 0;
  const spki = fields[offset + 5];
  if (!spki || spki.tag !== 0x30) throw new Error("SPKI not found");
  return der.slice(spki.start, spki.end);
}
