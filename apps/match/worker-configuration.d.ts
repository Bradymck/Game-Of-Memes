// Hand-written (not `wrangler types`-generated, since that command's local
// codegen path wasn't exercised for this stage) equivalent of what that
// command would produce: it augments the ambient `Cloudflare.Env`/
// `Cloudflare.Exports` types `@cloudflare/workers-types` declares as empty
// defaults, so `import { env, exports } from "cloudflare:workers"` (used
// throughout `__tests__/`) is typed against this Worker's REAL bindings
// and its REAL default export, not `{}`.
import type { Env as AppEnv } from "./src/env";
import type * as WorkerModule from "./src/index";

declare global {
  namespace Cloudflare {
    // This empty-bodied `extends` is the standard TS declaration-merging
    // idiom for augmenting an ambient interface declared elsewhere
    // (`@cloudflare/workers-types`' own `interface Env {}`) — a `type`
    // alias can't merge into it the way `wrangler types`-generated files
    // rely on, so the "equivalent to its supertype" lint is a false
    // positive here specifically.
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- see comment above
    interface Env extends AppEnv {}
    interface GlobalProps {
      mainModule: typeof WorkerModule;
      durableNamespaces: "MatchRoom" | "Lobby";
    }
  }
}

export {};
