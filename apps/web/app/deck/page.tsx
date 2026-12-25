"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { usePrivy } from "@privy-io/react-auth";
import {
  adaptLegacyCards,
  createRegistry,
  STARTER_SET,
  validateDeck,
} from "@gom/content";
import { DEFAULT_RULESET } from "@gom/engine";
import { useVibeMarketCards } from "@/hooks/useVibeMarketCards";
import { setBuiltDeck } from "@/lib/deckStore";
import { Button } from "@/components/ui/button";

const DECK_SIZE = DEFAULT_RULESET.deckSize;

/**
 * Wired to the SAME collection read path the game itself uses
 * (`useVibeMarketCards` -> `@gom/content`'s `adaptLegacyCards`), validated
 * with the same `validateDeck` the engine's own rules use, per the plan.
 * "Start match" persists the chosen definition ids (not the registry —
 * see `lib/deckStore.ts`) and returns to the pre-match screen, which
 * offers "Play with my built deck" once a selection exists.
 */
export default function DeckBuilderPage() {
  const router = useRouter();
  const { authenticated, login } = usePrivy();
  const { cards, loading, error } = useVibeMarketCards();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Owned cards AND the free starter set are both selectable here — a
  // wallet with fewer than DECK_SIZE owned cards used to be unable to
  // build ANY deck on this screen (only `adapted.definitions` was ever
  // offered), forcing it to "Play with my collection" on the home screen
  // instead just to get starter-card filler. Offering both pools directly
  // means every wallet, sparse or not, can build and save a legal 30-card
  // deck here.
  const { ownedDefinitions, registry } = useMemo(() => {
    const adapted = adaptLegacyCards(cards);
    const registry = createRegistry([...adapted.definitions, ...STARTER_SET]);
    return { ownedDefinitions: adapted.definitions, registry };
  }, [cards]);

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
  const validation = validateDeck(deck, registry);
  const canStart = deck.length === DECK_SIZE && validation.ok;

  const handleStartMatch = () => {
    if (!canStart) return;
    setBuiltDeck({ definitionIds: deck });
    router.push("/");
  };

  if (!authenticated) {
    return (
      <main className="min-h-screen bg-black flex items-center justify-center p-4">
        <div className="text-center">
          <h1 className="text-3xl font-bold text-white mb-4">Deck Builder</h1>
          <p className="text-gray-400 mb-6">
            Connect wallet to build your deck
          </p>
          <Button onClick={login} className="bg-amber-600 hover:bg-amber-500">
            Connect Wallet
          </Button>
        </div>
      </main>
    );
  }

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

  if (error) {
    return (
      <main className="min-h-screen bg-black flex items-center justify-center p-4">
        <div className="text-center">
          <p className="text-red-400 mb-4">{error}</p>
          <Button onClick={() => router.push("/")}>Back to Game</Button>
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
            starter set • {selectedIds.size}/{DECK_SIZE} selected
          </p>
          {ownedDefinitions.length < DECK_SIZE && (
            <p className="text-amber-400 text-sm mt-2">
              Your collection has {ownedDefinitions.length} card
              {ownedDefinitions.length === 1 ? "" : "s"}: add starter cards
              below to reach {DECK_SIZE}.
            </p>
          )}
        </div>

        {ownedDefinitions.length > 0 && (
          <section className="mb-10">
            <h2 className="text-lg font-bold text-white mb-3">
              Your Collection
            </h2>
            <CardGrid
              definitions={ownedDefinitions}
              selectedIds={selectedIds}
              onToggle={toggle}
            />
          </section>
        )}

        <section className="mb-8">
          <h2 className="text-lg font-bold text-white mb-3">Starter Set</h2>
          <CardGrid
            definitions={STARTER_SET}
            selectedIds={selectedIds}
            onToggle={toggle}
          />
        </section>

        <div className="fixed bottom-0 left-0 right-0 bg-slate-900 border-t border-slate-700 p-4">
          <div className="max-w-7xl mx-auto flex items-center justify-between">
            <div className="text-white">
              <span className="text-2xl font-bold text-amber-400">
                {selectedIds.size}
              </span>
              <span className="text-gray-400">/{DECK_SIZE} cards</span>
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
  definitions: ReturnType<typeof adaptLegacyCards>["definitions"];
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
            src={def.metadata.image}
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
