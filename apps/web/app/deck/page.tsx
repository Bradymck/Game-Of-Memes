"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { usePrivy } from "@privy-io/react-auth";
import {
  STARTER_SET,
  UNRESTRICTED_FORMAT,
  collectionLabelForDefinition,
  deriveDeckFacets,
  isStarterDefinitionId,
  validateDeckAgainstFormat,
} from "@gom/content";
import type { CardDefinition } from "@gom/engine";
import { DEFAULT_RULESET } from "@gom/engine";
import { useCollection } from "@/lib/useCollection";
import { cardImageSrc } from "@/lib/viewModels";
import { setBuiltDeck } from "@/lib/deckStore";
import { Button } from "@/components/ui/button";

const DECK_SIZE = DEFAULT_RULESET.deckSize;

/**
 * Stage 2b: wired to the real collection read path (`useCollection`,
 * backed by `/api/collection`) instead of the pre-classifier
 * `useVibeMarketCards`/`adaptLegacyCards` bridge (deleted this stage).
 * Owned cards are grouped BY COLLECTION (`collectionLabelForDefinition`)
 * with facet counts (`deriveDeckFacets`) for type/cost/collection/rarity/
 * keyword; the starter set is always its own group, rendered even with
 * no wallet connected — a player can build (and save) a fully legal
 * starter-only deck before ever connecting a wallet. Validation runs
 * through `validateDeckAgainstFormat` (the same function the online
 * lobby and the match server use), not the bare structural `validateDeck`.
 * "Start match" still just persists the chosen definition ids (see
 * `lib/deckStore.ts`) and returns to the pre-match screen.
 */
export default function DeckBuilderPage() {
  const router = useRouter();
  const { authenticated, login } = usePrivy();
  const { instances, definitions, registry, loading, error, pending } =
    useCollection();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeCollection, setActiveCollection] = useState<string | null>(null);

  // One definition per owned instance's definitionId (de-duplicated —
  // this page's selection model is per-DEFINITION, same as before this
  // stage; `buildCollectionDeck` is what actually gives per-token slots
  // for generic ids when a wallet's own collection is used to auto-fill
  // a deck instead of hand-picked here).
  const ownedDefinitions = useMemo(() => {
    const ownedIds = new Set(instances.map((i) => i.definitionId));
    return definitions.filter(
      (d) => ownedIds.has(d.id) && !isStarterDefinitionId(d.id),
    );
  }, [instances, definitions]);

  const allSelectable = useMemo(
    () => [...ownedDefinitions, ...STARTER_SET],
    [ownedDefinitions],
  );
  const facets = useMemo(
    () => deriveDeckFacets(allSelectable),
    [allSelectable],
  );

  const groupedOwned = useMemo(() => {
    const groups = new Map<string, CardDefinition[]>();
    for (const def of ownedDefinitions) {
      const label = collectionLabelForDefinition(def);
      const group = groups.get(label);
      if (group) group.push(def);
      else groups.set(label, [def]);
    }
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [ownedDefinitions]);

  const toggle = (definitionId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(definitionId)) {
        next.delete(definitionId);
      } else if (next.size < DECK_SIZE) {
        next.add(definitionId);
      }
      return next;
    });
  };

  const deck = Array.from(selectedIds);
  const validation = validateDeckAgainstFormat(
    deck,
    registry,
    UNRESTRICTED_FORMAT,
  );
  const canStart = deck.length === DECK_SIZE && validation.ok;

  const handleStartMatch = () => {
    if (!canStart) return;
    setBuiltDeck({ definitionIds: deck });
    router.push("/");
  };

  if (loading) {
    return (
      <main className="min-h-screen bg-black flex items-center justify-center p-4">
        <div className="text-center">
          <div className="text-6xl mb-4 animate-spin">🎴</div>
          <p className="text-white">Loading your cards...</p>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-black p-8 pb-32">
      <div className="max-w-7xl mx-auto">
        <div className="mb-8">
          <h1 className="text-4xl font-bold text-white mb-2">Deck Builder</h1>
          <p className="text-gray-400">
            Select exactly {DECK_SIZE} cards from your collection and the
            starter set &bull; {selectedIds.size}/{DECK_SIZE} selected
          </p>

          {!authenticated && (
            <div className="mt-3 flex items-center gap-3">
              <p className="text-amber-400 text-sm">
                Connect your wallet to build with your own collection: you can
                still build and save a starter-only deck below.
              </p>
              <Button
                onClick={login}
                className="bg-amber-600 hover:bg-amber-500"
              >
                Connect Wallet
              </Button>
            </div>
          )}

          {authenticated && error && (
            <p className="text-red-400 text-sm mt-2">{error}</p>
          )}

          {authenticated && !error && ownedDefinitions.length < DECK_SIZE && (
            <p className="text-amber-400 text-sm mt-2">
              Your collection has {ownedDefinitions.length} card
              {ownedDefinitions.length === 1 ? "" : "s"}: add starter cards
              below to reach {DECK_SIZE}.
            </p>
          )}

          {pending > 0 && (
            <p
              className="text-amber-300/70 text-xs mt-1"
              data-testid="pending-note"
            >
              {pending} card{pending === 1 ? "" : "s"} still pending review: not
              shown here yet, but usable directly from Play with my collection
              for solo practice, or online — verified at match start.
            </p>
          )}
        </div>

        {facets.collections.length > 0 && (
          <div
            className="flex flex-wrap gap-2 mb-6"
            data-testid="collection-facets"
          >
            <button
              onClick={() => setActiveCollection(null)}
              className={`px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wide border ${
                activeCollection === null
                  ? "bg-amber-600 border-amber-400 text-white"
                  : "border-slate-600 text-slate-300"
              }`}
            >
              All
            </button>
            {facets.collections.map((facet) => (
              <button
                key={facet.value}
                onClick={() => setActiveCollection(facet.value)}
                className={`px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wide border ${
                  activeCollection === facet.value
                    ? "bg-amber-600 border-amber-400 text-white"
                    : "border-slate-600 text-slate-300"
                }`}
              >
                {facet.value} ({facet.count})
              </button>
            ))}
          </div>
        )}

        {groupedOwned
          .filter(
            ([label]) =>
              activeCollection === null || activeCollection === label,
          )
          .map(([label, defs]) => (
            <section className="mb-10" key={label}>
              <h2 className="text-lg font-bold text-white mb-3 capitalize">
                {label}
              </h2>
              <CardGrid
                definitions={defs}
                selectedIds={selectedIds}
                onToggle={toggle}
              />
            </section>
          ))}

        {(activeCollection === null || activeCollection === "starter") && (
          <section className="mb-8" data-testid="starter-group">
            <h2 className="text-lg font-bold text-white mb-3">Starter Set</h2>
            <CardGrid
              definitions={STARTER_SET}
              selectedIds={selectedIds}
              onToggle={toggle}
            />
          </section>
        )}

        <div className="fixed bottom-0 left-0 right-0 bg-slate-900 border-t border-slate-700 p-4">
          <div className="max-w-7xl mx-auto flex items-center justify-between">
            <div className="text-white">
              <span className="text-2xl font-bold text-amber-400">
                {selectedIds.size}
              </span>
              <span className="text-gray-400">/{DECK_SIZE} cards</span>
              {!validation.ok && deck.length === DECK_SIZE && (
                <p className="text-red-400 text-xs mt-1 max-w-md">
                  {validation.errors.map((e) => e.message).join(" ")}
                </p>
              )}
            </div>
            <div className="flex gap-4">
              <Button
                onClick={() => setSelectedIds(new Set())}
                variant="outline"
                className="border-slate-600"
              >
                Clear
              </Button>
              <Button
                onClick={handleStartMatch}
                disabled={!canStart || loading}
                className="bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-500 hover:to-orange-500 disabled:opacity-50"
              >
                {loading
                  ? "Loading..."
                  : deck.length < DECK_SIZE
                    ? `Need ${DECK_SIZE - deck.length} more`
                    : "Save deck"}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}

function CardGrid({
  definitions,
  selectedIds,
  onToggle,
}: {
  definitions: CardDefinition[];
  selectedIds: Set<string>;
  onToggle: (definitionId: string) => void;
}) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4">
      {definitions.map((def) => (
        <button
          key={def.id}
          onClick={() => onToggle(def.id)}
          className={`relative aspect-[2/3] rounded-lg overflow-hidden transition-all ${
            selectedIds.has(def.id)
              ? "ring-4 ring-amber-500 scale-105"
              : "hover:scale-105 opacity-70"
          }`}
        >
          <img
            src={cardImageSrc(def.id, def.metadata.image)}
            alt={def.name}
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/80 to-transparent" />
          <div className="absolute bottom-0 left-0 right-0 p-2">
            <p className="text-white text-xs font-bold truncate">{def.name}</p>
            <p className="text-amber-400 text-xs">{def.rarity}</p>
          </div>
          {selectedIds.has(def.id) && (
            <div className="absolute top-2 right-2 w-6 h-6 bg-amber-500 rounded-full flex items-center justify-center text-black font-bold text-sm">
              ✓
            </div>
          )}
        </button>
      ))}
    </div>
  );
}
