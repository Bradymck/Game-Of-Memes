"use client";

/**
 * Browser-side helper for `POST /api/lobby/identity` (see that route's own
 * doc comment for the full contract) — shared by `app/page.tsx`'s "Play
 * online (dev)" section (mints once, to create/join a room) and
 * `app/play/online/page.tsx` (mints on load, and again on every
 * `useOnlineMatch` reconnect via `getIdentityToken`). Always
 * `credentials: "include"` — the dev guest path's identity is bound to an
 * HttpOnly cookie (`lib/identity/guestCookie.ts`) the browser must send
 * back on every mint call for the SAME guest id to keep coming back,
 * rather than minting a fresh `guest:<uuid>` every time.
 */
export interface MintedIdentity {
  token: string;
  playerId: string;
  /** Unix seconds. */
  exp: number;
}

export class IdentityMintError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "IdentityMintError";
    this.status = status;
  }
}

export async function mintIdentityToken(): Promise<MintedIdentity> {
  const response = await fetch("/api/lobby/identity", {
    method: "POST",
    credentials: "include",
  });
  if (!response.ok) {
    let message = `identity mint failed with status ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // Non-JSON error body — keep the generic message above.
    }
    throw new IdentityMintError(response.status, message);
  }
  return (await response.json()) as MintedIdentity;
}
