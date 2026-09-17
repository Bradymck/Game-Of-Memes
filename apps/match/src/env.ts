import type { Lobby } from "./durable/Lobby";
import type { MatchRoom } from "./durable/MatchRoom";

/**
 * Worker bindings, per `wrangler.toml`. `TICKET_HMAC_SECRET`/
 * `ALLOWED_ORIGINS` come from `.dev.vars` locally (see `.dev.vars.
 * example`) and would be real Worker secrets/vars in any deployed
 * environment — stage 4a never deploys, so this repo has no such
 * environment.
 */
export interface Env {
  MATCH_ROOM: DurableObjectNamespace<MatchRoom>;
  LOBBY: DurableObjectNamespace<Lobby>;
  TICKET_HMAC_SECRET: string;
  ALLOWED_ORIGINS: string;
}
