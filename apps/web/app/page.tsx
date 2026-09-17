"use client";

import { Suspense, useEffect, useState } from "react";
import { usePrivy } from "@privy-io/react-auth";
import type { Difficulty } from "@gom/ai";
import type { ContentRegistry } from "@gom/engine";
import {
  adaptLegacyCards,
  createRegistry,
  STARTER_SET,
  validateDeck,
} from "@gom/content";
import { toast } from "sonner";
import { GameBoard } from "@/components/game-board";
import { ArcadeWalletButton } from "@/components/arcade-wallet-button";
import { useVibeMarketCards } from "@/hooks/useVibeMarketCards";
import { getStarterDeck, buildLegacyDeck } from "@/lib/decks";
import { getBuiltDeck } from "@/lib/deckStore";
import { useLocalMatch } from "@/lib/useLocalMatch";
import { cn } from "@/lib/utils";

interface MatchConfig {
  playerDeck: string[];
  aiDeck: string[];
  registry: ContentRegistry;
}

function randomSeed(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

const DIFFICULTIES: Difficulty[] = ["easy", "normal", "hard"];

function DifficultySelector({
  difficulty,
  onChange,
}: {
  difficulty: Difficulty;
  onChange: (d: Difficulty) => void;
}) {
  return (
    <div
      className="flex flex-col items-center gap-2"
      data-testid="difficulty-selector"
    >
      <span className="text-amber-200/70 text-xs uppercase tracking-wide font-bold">
        AI Difficulty
      </span>
      <div className="flex gap-2">
        {DIFFICULTIES.map((d) => (
          <button
            key={d}
            onClick={() => onChange(d)}
            className={cn(
              "px-4 py-2 rounded-lg text-sm font-bold uppercase tracking-wider transition-all border-2 shadow-lg",
              difficulty === d
                ? "bg-gradient-to-b from-yellow-500 to-yellow-700 border-yellow-400 text-white scale-105"
                : "bg-gradient-to-b from-stone-600 to-stone-800 border-stone-500 text-stone-300 hover:scale-105 active:scale-95",
            )}
          >
            {d}
          </button>
        ))}
      </div>
    </div>
  );
}

function PreMatchScreen({
  onStart,
}: {
  onStart: (config: MatchConfig, difficulty: Difficulty) => void;
}) {
  const { authenticated, login } = usePrivy();
  const { cards, loading, error } = useVibeMarketCards();
  const [difficulty, setDifficulty] = useState<Difficulty>("normal");
  const [collectionError, setCollectionError] = useState<string | null>(null);
  const [hasBuiltDeck, setHasBuiltDeck] = useState(false);

  useEffect(() => {
    setHasBuiltDeck(getBuiltDeck() !== null);
  }, []);

  function startWithStarterDeck() {
    const player = getStarterDeck(randomSeed());
    const ai = getStarterDeck(randomSeed());
    onStart(
      { playerDeck: player.deck, aiDeck: ai.deck, registry: player.registry },
      difficulty,
    );
  }

  function startWithCollection() {
    if (!authenticated) {
      login();
      return;
    }
    if (cards.length === 0) {
      setCollectionError(
        error ??
          "No cards found in your wallet yet: try the starter deck instead.",
      );
      return;
    }
    const built = buildLegacyDeck(cards);
    if (!built.info.validation.ok) {
      setCollectionError(
        built.info.validation.errors.map((e) => e.message).join(" "),
      );
      return;
    }
    if (built.info.starterFillerCount > 0) {
      toast.info(
        `${built.info.starterFillerCount} starter card${built.info.starterFillerCount === 1 ? "" : "s"} added to reach a full ${built.deck.length}-card deck.`,
      );
    }
    const ai = getStarterDeck(randomSeed());
    onStart(
      { playerDeck: built.deck, aiDeck: ai.deck, registry: built.registry },
      difficulty,
    );
  }

  function startWithBuiltDeck() {
    const stored = getBuiltDeck();
    if (!stored) return;
    // Rebuild the SAME registry the deck builder used (its own collection
    // data + the starter set) rather than trusting a serialized one —
    // only definition ids are persisted (see `lib/deckStore.ts`).
    const { definitions } = adaptLegacyCards(cards);
    const registry = createRegistry([...definitions, ...STARTER_SET]);
    const validation = validateDeck(stored.definitionIds, registry);
    if (!validation.ok) {
      setCollectionError(
        `Your built deck is no longer valid: ${validation.errors.map((e) => e.message).join(" ")}`,
      );
      return;
    }
    const ai = getStarterDeck(randomSeed());
    onStart(
      { playerDeck: stored.definitionIds, aiDeck: ai.deck, registry },
      difficulty,
    );
  }

  return (
    <main className="min-h-screen w-full bg-gradient-to-b from-slate-950 via-emerald-950/40 to-slate-950 flex flex-col items-center justify-center gap-10 p-8">
      <div className="text-center">
        <h1 className="text-5xl font-bold text-amber-200 mb-3 drop-shadow-lg">
          Game of Memes
        </h1>
        <p className="text-amber-100/60 max-w-md">
          A Hearthstone-style card game running entirely on the pure engine.
        </p>
      </div>

      <DifficultySelector difficulty={difficulty} onChange={setDifficulty} />

      <div className="flex flex-col gap-4 w-full max-w-sm">
        <button
          data-testid="play-starter-deck-button"
          onClick={startWithStarterDeck}
          className="px-6 py-4 rounded-xl font-bold text-lg uppercase tracking-wider border-2 shadow-xl bg-gradient-to-b from-green-500 to-green-700 border-green-400 text-white hover:scale-105 active:scale-95 transition-all"
        >
          Play with starter deck
        </button>

        <button
          data-testid="play-collection-button"
          onClick={startWithCollection}
          disabled={loading}
          className={cn(
            "px-6 py-4 rounded-xl font-bold text-lg uppercase tracking-wider border-2 shadow-xl transition-all",
            loading
              ? "bg-stone-700 border-stone-600 text-stone-400 cursor-not-allowed"
              : "bg-gradient-to-b from-amber-500 to-amber-700 border-amber-400 text-white hover:scale-105 active:scale-95",
          )}
        >
          {!authenticated
            ? "Connect wallet & play collection"
            : loading
              ? "Loading your collection..."
              : "Play with my collection"}
        </button>

        {hasBuiltDeck && (
          <button
            data-testid="play-built-deck-button"
            onClick={startWithBuiltDeck}
            className="px-6 py-4 rounded-xl font-bold text-lg uppercase tracking-wider border-2 shadow-xl bg-gradient-to-b from-purple-500 to-purple-700 border-purple-400 text-white hover:scale-105 active:scale-95 transition-all"
          >
            Play with my built deck
          </button>
        )}

        <a
          href="/deck"
          className="text-center text-amber-200/60 text-sm underline hover:text-amber-200"
        >
          Build a custom deck
        </a>

        {collectionError && (
          <p
            className="text-red-400 text-sm text-center"
            data-testid="collection-error"
          >
            {collectionError}
          </p>
        )}
      </div>

      <ArcadeWalletButton />
    </main>
  );
}

function Match({
  config,
  difficulty,
}: {
  config: MatchConfig;
  difficulty: Difficulty;
}) {
  // `difficulty` is fixed for this match's whole life — chosen on the
  // pre-match screen above, displayed read-only inside GameBoard. Leave
  // Match reloads the page (back to the pre-match screen) to pick a
  // different one; Play Again keeps this exact value. See
  // GameBoardProps' doc comment for why this is no longer mutable state.
  //
  // Stage 4b2: `useLocalMatch` moved OUT of `GameBoard` and up here — the
  // board now renders a `session: MatchSession` prop instead of owning
  // its data source, so the identical component also renders
  // `useOnlineMatch`'s result from `app/play/online/page.tsx`. See
  // `lib/matchSession.ts` for the shared shape.
  const local = useLocalMatch({
    playerDeck: config.playerDeck,
    aiDeck: config.aiDeck,
    registry: config.registry,
    difficulty,
  });
  return (
    <main className="h-screen w-screen overflow-hidden">
      <GameBoard
        session={local}
        registry={config.registry}
        difficulty={difficulty}
        onPlayAgain={() =>
          local.restart({
            playerDeck: config.playerDeck,
            aiDeck: config.aiDeck,
            registry: config.registry,
            difficulty,
          })
        }
        onExit={() => window.location.reload()}
      />
    </main>
  );
}

function HomeContent() {
  const [match, setMatch] = useState<{
    config: MatchConfig;
    difficulty: Difficulty;
  } | null>(null);

  if (match) {
    return <Match config={match.config} difficulty={match.difficulty} />;
  }

  return (
    <PreMatchScreen
      onStart={(config, difficulty) => setMatch({ config, difficulty })}
    />
  );
}

export default function Home() {
  return (
    <Suspense
      fallback={
        <main className="h-screen w-screen overflow-hidden bg-black flex items-center justify-center">
          <div className="text-white text-2xl animate-pulse">
            Loading game...
          </div>
        </main>
      }
    >
      <HomeContent />
    </Suspense>
  );
}
