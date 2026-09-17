import type { MatchEvent } from "./types/events";
import type { PlayerId } from "./types/state";

/**
 * Rewrites a raw `MatchEvent[]` (the direct output of `applyCommand`/
 * `createMatch`) into what `forPlayerId` is allowed to see. This is the
 * per-player broadcast projection the plan calls for: the match server (or
 * a local single-player match) always sends `projectEvents(events, seatId)`
 * to each seat, never the raw event list.
 *
 * REDACTION TABLE (every `MatchEvent` variant, and why):
 *
 *   CardDrawn            REDACTED when `event.playerId !== forPlayerId`.
 *                        A `CardDrawn` event's card is, by construction,
 *                        already in `event.playerId`'s own hand the moment
 *                        it's emitted (`rules/draw.ts::drawOne` only ever
 *                        draws into its own owner's hand) — covering plain
 *                        per-turn draws, mulligan redraws
 *                        (`rules/mulligan.ts`), and the `draw` effect
 *                        primitive (`effects/resolveQueue.ts`) uniformly,
 *                        since all three paths emit the exact same event
 *                        shape via the same function. Redacted form:
 *                        `{type:"CardDrawn", playerId, hidden:true}` — no
 *                        `instanceId`/`definitionId`.
 *   CardBurned           PUBLIC, always. Hearthstone-style rule: a card
 *                        discarded for a full hand is revealed to both
 *                        players, unlike a normal draw.
 *   MatchStarted         PUBLIC. Match/player identities, never hidden.
 *   TurnStarted          PUBLIC. Turn structure is not hidden information.
 *   FatigueDamage        PUBLIC. Names a player + a damage amount, no card.
 *   CardPlayed           PUBLIC, always. Voluntarily playing a card reveals
 *                        it — the event only ever fires once a card has
 *                        already left hand for board/graveyard/artifact
 *                        slot (see `engine.ts`'s `playCreature`/`playSpell`/
 *                        `playArtifact`), so it never names a hand-zone
 *                        instance.
 *   MinionSummoned       PUBLIC. Board contents are always public,
 *                        regardless of whether the summon came from
 *                        `PlayCard` or the `summon` effect primitive.
 *   AttackDeclared       PUBLIC. References board/hero entities only.
 *   DamageDealt          PUBLIC. References board/hero entities only —
 *                        `TargetRef`/selectors can never target a hand
 *                        card.
 *   HealApplied          PUBLIC, same reasoning as DamageDealt.
 *   MinionDied           PUBLIC. A board-zone transition (board ->
 *                        graveyard); graveyards are public zones.
 *   DeathrattleTriggered PUBLIC. Names an already-public dead instance.
 *   BuffApplied          PUBLIC. Board-only target.
 *   KeywordGranted       PUBLIC. Board-only target.
 *   Silenced             PUBLIC. Board-only target.
 *   Frozen               PUBLIC. Board-only target.
 *   ArtifactDestroyed    PUBLIC. The artifact slot is a public zone.
 *   MatchEnded           PUBLIC. Match-level outcome, never hidden.
 *
 * So `CardDrawn` is the ONLY variant this function ever rewrites — every
 * other `MatchEvent` is returned as-is. This was verified exhaustively
 * above by checking every event's field list against what a `TargetRef`/
 * selector can address (hero or board minion only — never a hand card) and
 * against which zone transition each event represents.
 *
 * HOW THE "IS THIS HIDDEN" HINT IS CARRIED (per the stage-3 brief's two
 * options — a hint set at emission time, or a lookup against
 * post-command state): NEITHER is needed here, and that's a deliberate
 * third choice. A `CardDrawn` event's own `playerId` field already *is*
 * the zone-ownership fact projection needs — the card is, unconditionally,
 * in that player's hand at the moment the event fires (see above) — so
 * `event.playerId !== forPlayerId` is a complete, correct redaction
 * condition on its own. No extra `hidden` hint has to be threaded through
 * emission, and no separate state lookup is required at projection time.
 */
export function projectEvents(
  events: MatchEvent[],
  forPlayerId: PlayerId,
): MatchEvent[] {
  return events.map((event) => projectEvent(event, forPlayerId));
}

function projectEvent(event: MatchEvent, forPlayerId: PlayerId): MatchEvent {
  if (event.type === "CardDrawn" && event.playerId !== forPlayerId) {
    return { type: "CardDrawn", playerId: event.playerId, hidden: true };
  }
  return event;
}
