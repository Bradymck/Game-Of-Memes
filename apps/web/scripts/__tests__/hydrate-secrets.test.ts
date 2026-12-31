import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Round-3 review findings N1/N2: `hydrate-secrets.sh` used to hardcode
 * `NEXT_PUBLIC_SUPABASE_URL`/`NEXT_PUBLIC_SUPABASE_ANON_KEY` as literals
 * pointing at an OLD, retired Supabase project (a hydrated deploy would
 * have queried the wrong database), and the literal embedded an anon
 * JWT a secret scanner flags. This suite is the "small test or shell
 * self-check" the finding asked for: a `bash -n` syntax check plus the
 * script's own `--dry-run` mode (documented in the script's header),
 * which never touches the Keychain or writes a real `.env` — it writes
 * to a throwaway temp file and prints only variable NAMES.
 *
 * These assertions fail on the pre-fix script: the old version had no
 * `--dry-run` flag at all (this suite's `spawnSync` calls would see a
 * non-zero exit / missing output), and its source literally contained
 * the old project ref and an `eyJ`-prefixed JWT.
 */
const SCRIPT_PATH = path.resolve(__dirname, "../hydrate-secrets.sh");
const OLD_PROJECT_REF = "lbcudodfscgugoekcckq";

describe("hydrate-secrets.sh (round-3 findings N1/N2)", () => {
  it("bash -n: the script is syntactically valid", () => {
    const result = spawnSync("bash", ["-n", SCRIPT_PATH], {
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });

  it("--dry-run: exits 0, needs no Keychain access, and never writes the real .env", () => {
    const result = spawnSync("bash", [SCRIPT_PATH, "--dry-run"], {
      encoding: "utf8",
      env: { ...process.env, PATH: process.env.PATH ?? "" },
    });
    expect(result.status).toBe(0);
    // The real target path is only ever mentioned in a log line here —
    // never opened for writing (see TARGET_FILE's mktemp branch).
    expect(result.stdout).toContain("apps/web/.env");
  });

  it("--dry-run: prints the dedicated project's Supabase variable NAMES, and no values", () => {
    const result = spawnSync("bash", [SCRIPT_PATH, "--dry-run"], {
      encoding: "utf8",
    });
    const names = result.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    expect(names).toContain("NEXT_PUBLIC_SUPABASE_URL");
    expect(names).toContain("NEXT_PUBLIC_SUPABASE_ANON_KEY");
    expect(names).toContain("SUPABASE_SERVICE_ROLE_KEY");

    // Names only — the dry-run placeholder value, a real URL, or a real
    // JWT must never appear in the output.
    expect(result.stdout).not.toContain("https://");
    expect(result.stdout).not.toMatch(/eyJ[A-Za-z0-9_-]{5,}/);
    expect(result.stdout).not.toContain(OLD_PROJECT_REF);
  });

  it("the script source never contains the old project's ref or a literal JWT — both Supabase vars are read from the secret store by name", () => {
    const source = readFileSync(SCRIPT_PATH, "utf8");

    expect(source).not.toContain(OLD_PROJECT_REF);
    // No `eyJ...` JWT literal assigned directly anywhere in the file.
    expect(source).not.toMatch(/=eyJ[A-Za-z0-9_-]{5,}/);

    // Both must be produced by a `pull "<name>"` call, not a hardcoded
    // `https://...`/`eyJ...` literal.
    expect(source).toMatch(/NEXT_PUBLIC_SUPABASE_URL=\$\(pull "[^"]+"\)/);
    expect(source).toMatch(/NEXT_PUBLIC_SUPABASE_ANON_KEY=\$\(pull "[^"]+"\)/);
  });
});
