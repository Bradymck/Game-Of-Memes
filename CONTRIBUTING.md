# Contributing to Game of Memes

Thanks for your interest in contributing! This guide will help you get set up and understand our development workflow.

## Getting Started

### Prerequisites

- Node.js 22+
- pnpm 9+ (`corepack enable && corepack prepare pnpm@9 --activate`, or `npm i -g pnpm@9`)
- Git

### Development Setup

1. **Fork the repo** on GitHub

2. **Clone your fork:**
   ```bash
   git clone https://github.com/YOUR_USERNAME/Game-Of-Memes.git
   cd Game-Of-Memes
   ```

3. **Install dependencies (workspace root, installs for every package):**
   ```bash
   pnpm install
   ```

4. **Set up environment:**
   ```bash
   cp apps/web/.env.example apps/web/.env
   ```
   Fill in the required API keys. At minimum you need Supabase and Privy credentials. See the README for details on where to get each key. Never commit a filled-in `.env`.

5. **Start the dev server:**
   ```bash
   pnpm --filter @gom/web dev
   ```

6. **Run tests:**
   ```bash
   pnpm -r test                        # Unit tests everywhere (Vitest)
   pnpm --filter @gom/web test:e2e     # E2E tests (Playwright)
   ```

## Repo layout

This is a pnpm workspace (`pnpm-workspace.yaml`: `apps/*`, `packages/*`).
Dependency direction is one-way: `content -> engine -> protocol`, and
`apps/*` depend on `packages/*` — never the reverse. See
[docs/TDD.md](docs/TDD.md) for the full architecture and
[STATE.md](STATE.md) for what's actually built versus scaffolded.

## Development Workflow

### Branch Naming

Use descriptive branch names:
- `feat/card-abilities` - New features
- `fix/mana-calculation` - Bug fixes
- `docs/api-reference` - Documentation
- `refactor/game-context` - Code refactoring

### Making Changes

1. Create a branch from `main`:
   ```bash
   git checkout -b feat/your-feature
   ```

2. Make your changes

3. Run the checks CI will run:
   ```bash
   pnpm -r typecheck
   pnpm -r lint
   pnpm -r test
   pnpm --filter @gom/web build
   ```

4. Commit with [Conventional Commits](https://www.conventionalcommits.org/):
   ```
   feat: add spell card mechanics
   fix: correct damage calculation for armor
   docs: add API route documentation
   chore: bump a dependency
   refactor: extract shared validation
   ```

5. Push and open a PR against `main` using the PR template
   (`.github/PULL_REQUEST_TEMPLATE.md`) — it asks what changed, why, how you
   verified it, and what got deleted. Fill in all four sections.

### Pull Request Guidelines

- Keep PRs focused on a single change
- If a PR replaces something, delete the old path in the **same** PR — don't
  leave two implementations of the same thing alive at once
- Add tests for new functionality
- Update `docs/TDD.md`/`STATE.md` if you changed the architecture or shipped
  a phase milestone
- CI must be green before requesting review: typecheck, lint, test, and a
  real `@gom/web` build all run on every PR (`.github/workflows/ci.yml`)

## Code Style

### TypeScript

- Strict mode is enabled (`tsconfig.base.json`, extended by every package)
- Use explicit types for function parameters and return values
- Prefer `interface` over `type` for object shapes
- Use `const` assertions for enum-like objects

### React (apps/web)

- Functional components only
- Use hooks for state and effects
- Components live in `apps/web/components/`
- Shared hooks live in `apps/web/hooks/`
- Business logic lives in `apps/web/lib/`

### Styling

- Tailwind CSS 4 for all styling
- Radix UI primitives for accessible components (in `apps/web/components/ui/`)
- Use `cn()` utility from `apps/web/lib/utils.ts` for conditional classes

### Engine/protocol/content/ai packages

- Zero platform dependencies in `packages/engine` — no React, no DOM, no
  Node built-ins, no `fetch`, no wall-clock reads (see
  `docs/adr/001-pure-engine.md`)
- `packages/protocol`'s zod schemas are the source of truth; don't
  hand-declare a type that duplicates a schema's inferred type

## Testing

- **Unit tests:** Vitest, run per-package (`pnpm -r test`)
- **E2E tests:** Playwright, `apps/web/e2e/`
- Tests go next to the code they test, or in `e2e/` for end-to-end
- Aim for meaningful coverage of game logic and API routes — an inline test
  that only imports a type and re-implements the logic under test is not
  coverage (see `docs/TDD.md`'s testing-strategy section)

## Web3 Development

- Auth is wallet-based via Privy (no passwords, no OAuth)
- NFT data comes from VibeMarket's Wield API
- Chain interactions use viem + wagmi on Base mainnet
- Rarity is on-chain `getTokenRarity()` only — never market-derived (see
  `docs/adr/003-onchain-rarity-source-of-truth.md`)
- Server-side secrets (API keys) must never have a `NEXT_PUBLIC_` prefix

## Getting Help

- Open a [Discussion](https://github.com/Bradymck/Game-Of-Memes/discussions) for questions
- Check existing [Issues](https://github.com/Bradymck/Game-Of-Memes/issues) before filing new ones
- Tag issues with appropriate labels

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
