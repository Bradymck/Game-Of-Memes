import { getPolicy } from "../src/index";
import type { Difficulty } from "../src/index";
import { runMatches } from "./aiVsAi";
import { VANILLA_SET } from "./fixtures/vanillaSet";

/**
 * Node script entry point for the headless AI-vs-AI sim: `pnpm --filter
 * @gom/ai sim -- --matches 1000 --seed 42 --a hard --b normal` (the root
 * `pnpm sim` script forwards to this). Uses `process.argv`/`process.stdout`
 * deliberately — this is the one place in `packages/ai` allowed to (see
 * this file's HARD RULE carve-out) — and is excluded from
 * `tsconfig.json`'s `include` (same treatment `packages/engine/scripts/
 * make-golden.ts` gets) so `pnpm -r typecheck` never needs `@types/node`
 * for the package's actual library code. `tsx` runs this without type
 * checking at all, same as `make-golden.ts`.
 *
 * Prints exactly one line: the `SimStats` JSON. Nothing else goes to
 * stdout, so `pnpm --filter @gom/ai sim -- ... | jq .` (or a diff between
 * two runs) works without any filtering.
 */

const DIFFICULTIES: Difficulty[] = ["easy", "normal", "hard"];

function isDifficulty(value: string): value is Difficulty {
  return (DIFFICULTIES as string[]).includes(value);
}

interface CliArgs {
  matches: number;
  seed: string;
  a: Difficulty;
  b: Difficulty;
}

function parseArgs(argv: string[]): CliArgs {
  let matches = 100;
  let seed = "sim";
  let a: Difficulty = "normal";
  let b: Difficulty = "normal";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const takeValue = (flag: string): string => {
      const value = argv[++i];
      if (value === undefined) {
        throw new Error(`sim/cli: missing value for "${flag}"`);
      }
      return value;
    };

    switch (arg) {
      case "--matches":
        matches = Number(takeValue(arg));
        break;
      case "--seed":
        seed = takeValue(arg);
        break;
      case "--a": {
        const value = takeValue(arg);
        if (!isDifficulty(value)) {
          throw new Error(
            `sim/cli: --a must be easy|normal|hard, got "${value}"`,
          );
        }
        a = value;
        break;
      }
      case "--b": {
        const value = takeValue(arg);
        if (!isDifficulty(value)) {
          throw new Error(
            `sim/cli: --b must be easy|normal|hard, got "${value}"`,
          );
        }
        b = value;
        break;
      }
      default:
        throw new Error(`sim/cli: unknown argument "${arg}"`);
    }
  }

  if (!Number.isFinite(matches) || matches <= 0) {
    throw new Error(
      `sim/cli: --matches must be a positive number, got "${matches}"`,
    );
  }

  return { matches, seed, a, b };
}

function main(): void {
  // `pnpm --filter @gom/ai sim -- --matches ...` (the invocation the
  // plan's own gate command uses) forwards the literal `--` separator into
  // argv along with everything after it — strip it rather than treating it
  // as an unknown flag.
  const rawArgs = process.argv.slice(2).filter((arg) => arg !== "--");
  const args = parseArgs(rawArgs);
  const stats = runMatches({
    matches: args.matches,
    seed: args.seed,
    policyA: getPolicy(args.a),
    policyB: getPolicy(args.b),
    content: VANILLA_SET,
  });
  process.stdout.write(`${JSON.stringify(stats)}\n`);
}

main();
