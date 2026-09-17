/**
 * Base64url + HMAC-SHA256 primitives shared by `ticket.ts` (match tickets)
 * and `identity.ts` (identity tokens) — factored out so the two token
 * kinds share exactly one implementation of "how bytes become a signed
 * string" while remaining independently domain-separated at the payload
 * level (see each file's own doc comment: different claim shapes AND a
 * different literal `aud`). Lives in `@gom/protocol` (not `apps/match`)
 * so both the Cloudflare Worker (`apps/match`, verify-only) and the
 * Next.js route that mints tokens (`apps/web/app/api/lobby/identity`)
 * import the identical implementation. Uses the standard Web Crypto API
 * (`crypto.subtle`, global in both the Workers runtime and Node >= 19) —
 * no Node-only `crypto` module, no third-party JWT library.
 */

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

// Explicit `Uint8Array<ArrayBuffer>` (not the bare `Uint8Array`, which
// newer `lib.dom.d.ts` versions widen to `Uint8Array<ArrayBufferLike>` for
// backward compat): `crypto.subtle.verify`'s `BufferSource` parameter
// tightened to require exactly `ArrayBuffer`-backed views, and this return
// type is what lets both call sites below (`verifySignedPayload`) satisfy
// that without a cast, across both the Workers and Node 22 `lib.dom.d.ts`
// typings this package is typechecked under.
export function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padLength = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLength);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function importHmacKey(
  secret: string,
  usages: ("sign" | "verify")[],
): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    usages,
  );
}

/**
 * Signs `<base64url(JSON.stringify(payload))>` and returns the full
 * `<payload>.<signature>` token — the one shape both `mintTicket` and
 * `mintIdentity` produce. Not a JWT (no header, no alg-confusion surface):
 * always HMAC-SHA256, always this shape.
 */
export async function signPayload(
  payload: unknown,
  secret: string,
): Promise<string> {
  const payloadB64 = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  const key = await importHmacKey(secret, ["sign"]);
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payloadB64),
  );
  const signatureB64 = base64UrlEncode(new Uint8Array(signature));
  return `${payloadB64}.${signatureB64}`;
}

export type VerifySignatureResult =
  | { ok: true; payloadJson: string }
  | { ok: false; reason: "MALFORMED" | "BAD_SIGNATURE" };

/**
 * Verifies a `signPayload` token's shape and signature (via
 * `crypto.subtle.verify` — the runtime's own constant-time comparison, not
 * a hand-rolled string diff) and returns the still-JSON-encoded payload
 * string for the caller to `JSON.parse` and shape-check itself (each
 * caller's payload shape, and its own domain-separating `aud` check, is
 * caller-specific — see `ticket.ts`/`identity.ts`).
 */
export async function verifySignedPayload(
  token: string,
  secret: string,
): Promise<VerifySignatureResult> {
  const parts = token.split(".");
  if (parts.length !== 2 || parts[0].length === 0 || parts[1].length === 0) {
    return { ok: false, reason: "MALFORMED" };
  }
  const [payloadB64, signatureB64] = parts;

  const key = await importHmacKey(secret, ["verify"]);
  let signatureValid: boolean;
  try {
    signatureValid = await crypto.subtle.verify(
      "HMAC",
      key,
      base64UrlDecode(signatureB64!),
      new TextEncoder().encode(payloadB64),
    );
  } catch {
    return { ok: false, reason: "MALFORMED" };
  }
  if (!signatureValid) return { ok: false, reason: "BAD_SIGNATURE" };

  try {
    const payloadJson = new TextDecoder().decode(base64UrlDecode(payloadB64!));
    return { ok: true, payloadJson };
  } catch {
    return { ok: false, reason: "MALFORMED" };
  }
}
