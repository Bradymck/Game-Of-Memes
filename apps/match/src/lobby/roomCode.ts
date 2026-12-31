/**
 * 6-character room codes from an alphabet without `0/O/1/I/L` (glyphs easy
 * to mis-key or mis-read when read aloud/typed on a phone), generated with
 * `crypto.getRandomValues` (never `Math.random` — this is server-side
 * identifier generation, not game RNG, but the plan is explicit that the
 * whole codebase avoids `Math.random` for anything security- or
 * fairness-adjacent).
 */

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function generateRoomCode(length = 6): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let code = "";
  for (let i = 0; i < length; i++) {
    code += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return code;
}
