import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * MINOR regression (finding #11): `content:verify` (the round-trip
 * gate's own permanent regression check, `pipeline/verify.ts`) used to
 * run only when a developer happened to invoke it by hand — CI itself
 * never ran it, so a content change that broke the join could merge with
 * a fully green CI run. Fixed by wiring it into `.github/workflows/
 * ci.yml`. This test can't execute the workflow (no GitHub Actions
 * runner here), so it asserts the wiring exists in the committed YAML —
 * a real, if narrow, regression check: it fails on the pre-fix workflow
 * file and passes once the step is added.
 *
 * `content:verify` itself is network-free by construction (its
 * round-trip gate replays the join against COMMITTED `raw/`/`raw/
 * tokens/*.json` samples only — see `pipeline/roundTrip.ts` and
 * `__tests__/roundTrip.test.ts`) — this test also asserts the CI job
 * never invokes the network-dependent `content:probe-live` script,
 * which per the finding must stay a separate, opt-in tool.
 */
describe("CI wiring (finding #11)", () => {
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const ciWorkflowPath = join(
    __dirname,
    "..",
    "..",
    "..",
    ".github",
    "workflows",
    "ci.yml",
  );
  const workflow = readFileSync(ciWorkflowPath, "utf8");

  it("runs content:verify as part of CI", () => {
    expect(workflow).toMatch(/content:verify/);
  });

  it("never runs the network-dependent content:probe-live script in CI", () => {
    // A comment MENTIONING probe-live (documenting why it's excluded) is
    // fine and expected — only an actual `run:` step invoking it would
    // be the regression this guards against.
    expect(workflow).not.toMatch(/run:\s*.*content:probe-live/);
  });
});
