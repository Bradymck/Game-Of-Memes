# CLAUDE.md — Game of Memes

## Engineering standard

This repo follows the studio-wide game engineering standard. The 14 rules
it holds this repo to (source of truth: this section — no external path):

1. Layering — `content -> engine -> protocol -> server -> client`, one-way deps
2. Simulation-first — no UI for a mechanic until it runs headless with tests
3. Authority — anything with stakes is computed server-side
4. Determinism — seeded RNG, no wall-clock in rules, `fold(commands) == final state`
5. Single source of truth — one schema per concept, no parallel read paths
6. Definition of Done — wired end-to-end, tested, documented, old path deleted
7. Vertical slice first — one thin complete path before breadth
8. Testing pyramid — unit/property, replay goldens, headless sim, protocol, e2e
9. Repo hygiene — monorepo layout, conventional commits, PR template, CI gates
10. Docs-as-code — `docs/TDD.md`, `docs/adr/`, `STATE.md` updated per milestone
11. Scope isolation — one game per repo/app; shared infra is a versioned dep
12. Content versioning — semver content, pinned per match, immutable snapshots
13. Observability — structured per-match logs, error tracking from day one
14. Web3 security basics — never trust the client for ownership or outcome

See `docs/TDD.md` and `docs/adr/` in this repo for how these rules apply
specifically to Game of Memes.

## Build & test commands

```bash
pnpm install
pnpm -r typecheck
pnpm -r lint
pnpm -r test
pnpm --filter @gom/web dev      # dev server
pnpm --filter @gom/web build    # production build
```

## Canonical docs (read before changing architecture)

1. `docs/TDD.md` — target architecture and phased plan
2. `docs/adr/` — decisions and why
3. `STATE.md` — what's actually built vs. scaffolded, updated per phase
