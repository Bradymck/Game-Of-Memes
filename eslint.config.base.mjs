// Shared flat ESLint config for the plain-TypeScript packages
// (`packages/engine`, `packages/ai`) — no React/Next/DOM rules, since
// neither package has any platform dependency at all (that's the whole
// point of `packages/engine`; `packages/ai` mirrors it). `apps/web` has
// its own config (`eslint-config-next`) and does not use this file.
//
// Each package's own `eslint.config.mjs` imports this and re-exports it —
// ESLint's flat config resolves `eslint.config.*` from the CURRENT WORKING
// DIRECTORY only (unlike the old `.eslintrc` cascade), so a package's
// `lint` script (run via `pnpm --filter <pkg> lint`, cwd = that package)
// needs its own config file even when, as here, its contents are shared.
import tseslint from "typescript-eslint";

export const baseConfig = tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.turbo/**",
      // Stage 4b2: `wrangler dev`/`wrangler deploy --dry-run` (both
      // exercised by apps/match's own scripts, and by this repo's
      // Playwright `webServer` for `e2e/online-match.spec.ts`) write
      // generated bundle artifacts here — real build output, not source,
      // and its `this`-aliasing/unused-export patterns are esbuild's, not
      // this repo's, to fix. Never committed (`.gitignore`'s `.wrangler/`
      // entry) but previously still linted if it happened to exist on
      // disk, which made `pnpm -r lint` non-deterministic depending on
      // whether `wrangler dev` had ever run locally.
      "**/.wrangler/**",
    ],
  },
  ...tseslint.configs.recommended,
  {
    rules: {
      // Real, but non-fatal during active development — an unused import
      // or destructured variable shouldn't block `pnpm -r lint`, but it
      // should still show up.
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
);
