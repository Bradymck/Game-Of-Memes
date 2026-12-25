/**
 * Thin re-export. The 41 plain-data card definitions that used to live
 * directly in this file now live in `packages/content` as `STARTER_SET`
 * (content owns card data, per the plan's layering rule — `packages/
 * content/src/starter.ts` has the full definition list, human-readable
 * names, and doc comments). This file stays in place, still exporting
 * `VANILLA_SET`, purely so `packages/ai`'s existing relative imports
 * (`__tests__/sim.test.ts`, `sim/cli.ts`) and anything importing this
 * exact path keep working unchanged.
 */
export { STARTER_SET as VANILLA_SET } from "@gom/content";
