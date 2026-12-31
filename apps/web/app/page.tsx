"use client";

import { Suspense, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { usePrivy } from "@privy-io/react-auth";
import type { Difficulty } from "@gom/ai";
import type { ContentRegistry } from "@gom/engine";
import { validateDeck } from "@gom/content";
import { deckEntryDefinitionId } from "@gom/protocol";
import { toast } from "sonner";
import { GameBoard } from "@/components/game-board";
import { ArcadeWalletButton } from "@/components/arcade-wallet-button";
import { useCollection } from "@/lib/useCollection";
import {
  fullCatalogRegistry,
  getAiDeck,
  getStarterDeck,
  buildCollectionDeck,
} from "@/lib/decks";
import { getBuiltDeck } from "@/lib/deckStore";
import { useLocalMatch } from "@/lib/useLocalMatch";
import { isPvpDevEnabled } from "@/lib/matchServerConfig";
import { createLobby } from "@/lib/lobbyApi";
import { mintIdentityToken } from "@/lib/identityClient";
import { describeLobbyFailure } from "@/lib/onlineLobby";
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

/**
 * Stage 4b2: the Milestone B dev-flagged entry into PVP-online play — only
 * ever rendered when `isPvpDevEnabled()` (see that function's doc comment
 * on why this is `NEXT_PUBLIC_PVP_DEV === "true"` exactly, not merely
 * truthy). Two independent actions, per the plan's client contract:
 * "Create room" mints a dev guest identity, creates a room on
 * `@gom/match`'s Worker, and navigates straight into `/play/online?room=`
 * for it (that page's own lobby screen is where the room code/share link
 * actually get shown and copied — see its doc comment); "Join room" just
 * navigates there with a caller-typed code. Neither talks to the Worker's
 * `/lobby/:code/join` here — auto-join is `/play/online`'s job so both the
 * creator and a joiner go through the identical code path.
 */
function PvpDevSection() {
  const router = useRouter();
  const [joinCode, setJoinCode] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleCreateRoom() {
    setCreating(true);
    setError(null);
    try {
      const identity = await mintIdentityToken();
      const { roomCode } = await createLobby(identity.token);
      router.push(`/play/online?room=${roomCode}`);
    } catch (err) {
      // Regression: this used to be a hardcoded "Is the match server
      // running?" for EVERY failure (rate limited, expired session,
      // rejected deck, an actually-unreachable server — all identical
      // copy) — found by stage 4c's rate-limit-spam verification, which
      // hit this exact path via a 429 from `mintIdentityToken` while the
      // match server was fine. `describeLobbyFailure` (already used by
      // `app/play/online/page.tsx` for the same two error types) gives
      // real per-status copy instead.
      setError(describeLobbyFailure(err));
      setCreating(false);
    }
  }

  function handleJoinRoom(e: FormEvent) {
    e.preventDefault();
    const code = joinCode.trim().toUpperCase();
    if (code.length === 0) return;
    router.push(`/play/online?room=${code}`);
  }

  return (
    <div
      className="flex flex-col gap-3 w-full max-w-sm border-t border-amber-800/30 pt-6 mt-2"
      data-testid="pvp-dev-section"
    >
      <span className="text-amber-200/50 text-xs uppercase tracking-wide font-bold text-center">
        Play online (dev)
      </span>
      <button
        data-testid="create-room-button"
        onClick={handleCreateRoom}
        disabled={creating}
        className={cn(
          "px-6 py-3 rounded-xl font-bold text-sm uppercase tracking-wider border-2 shadow-xl transition-all",
          creating
            ? "bg-stone-700 border-stone-600 text-stone-400 cursor-not-allowed"
            : "bg-gradient-to-b from-sky-500 to-sky-700 border-sky-400 text-white hover:scale-105 active:scale-95",
        )}
      >
        {creating ? "Creating room..." : "Create room"}
      </button>

      <form onSubmit={handleJoinRoom} className="flex gap-2">
        <input
          data-testid="join-room-code-input"
          value={joinCode}
          onChange={(e) => setJoinCode(e.target.value)}
          placeholder="ROOM CODE"
          maxLength={6}
          className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-stone-900 border-2 border-stone-600 text-white uppercase tracking-widest text-sm placeholder:text-stone-500 placeholder:tracking-normal"
        />
        <button
          type="submit"
          data-testid="join-room-button"
          className="px-4 py-2 rounded-lg font-bold text-sm uppercase tracking-wider border-2 shadow-xl bg-gradient-to-b from-stone-600 to-stone-800 border-stone-500 text-stone-200 hover:scale-105 active:scale-95"
        >
          Join
        </button>
      </form>

      {error && (
        <p
          className="text-red-400 text-sm text-center"
          data-testid="pvp-dev-error"
        >
          {error}
        </p>
      )}
    </div>
  );
}

function PreMatchScreen({
  onStart,
}: {
  onStart: (config: MatchConfig, difficulty: Difficulty) => void;
}) {
  const { authenticated, login } = usePrivy();
  const { instances, definitions, registry, loading, error } = useCollection();
  const [difficulty, setDifficulty] = useState<Difficulty>("normal");
  const [collectionError, setCollectionError] = useState<string | null>(null);
  const [hasBuiltDeck, setHasBuiltDeck] = useState(false);

  useEffect(() => {
    setHasBuiltDeck(getBuiltDeck() !== null);
  }, []);

  function startWithStarterDeck() {
    const player = getStarterDeck(randomSeed());
    const ai = getAiDeck(randomSeed());
    onStart(
      {
        playerDeck: player.deck,
        aiDeck: ai.deck,
        registry: fullCatalogRegistry(),
      },
      difficulty,
    );
  }

  function startWithCollection() {
    if (!authenticated) {
      login();
      return;
    }
    if (instances.length === 0) {
      setCollectionError(
        error ??
          "No cards found in your wallet yet: try the starter deck instead.",
      );
      return;
    }
    // Default UNRESTRICTED_FORMAT (allowPending: true): solo practice may
    // include a card whose design resolved but isn't published yet —
    // it plays with placeholder art until the next content publish.
    const built = buildCollectionDeck({ instances, definitions }, randomSeed());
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
    if (built.info.pendingExcludedCount > 0) {
      toast.info(
        `${built.info.pendingExcludedCount} card${built.info.pendingExcludedCount === 1 ? "" : "s"} still pending review, playable here with placeholder art.`,
      );
    }
    // Review finding #3 (MAJOR): a visible, honest reason for a
    // NO_METADATA exclusion — never a card that just silently vanishes
    // from the deck with no explanation.
    if (built.info.noMetadataExcludedCount > 0) {
      toast.info(
        `${built.info.noMetadataExcludedCount} card${built.info.noMetadataExcludedCount === 1 ? "" : "s"} could not be identified yet and ${built.info.noMetadataExcludedCount === 1 ? "was" : "were"} left out of this deck.`,
      );
    }
    const ai = getAiDeck(randomSeed());
    onStart(
      {
        // Solo/local play never needs a pending card's token reference
        // (there's no server to verify a claim against — this wallet's
        // own `/api/collection` read is already the full trust boundary
        // here) — `deckEntryDefinitionId` drops it back to a plain id.
        playerDeck: built.deck.map(deckEntryDefinitionId),
        aiDeck: ai.deck,
        registry: fullCatalogRegistry(definitions),
      },
      difficulty,
    );
  }

  function startWithBuiltDeck() {
    const stored = getBuiltDeck();
    if (!stored) return;
    // Validate against the SAME registry the deck builder used to save
    // it (the wallet's own collection + the starter set, via
    // `useCollection`) — only definition ids are persisted (see
    // `lib/deckStore.ts`), never a serialized registry.
    const validation = validateDeck(stored.definitionIds, registry);
    if (!validation.ok) {
      setCollectionError(
        `Your built deck is no longer valid: ${validation.errors.map((e) => e.message).join(" ")}`,
      );
      return;
    }
    const ai = getAiDeck(randomSeed());
    onStart(
      {
        playerDeck: stored.definitionIds,
        aiDeck: ai.deck,
        registry: fullCatalogRegistry(definitions),
      },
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

        <a
          href="/leaderboard"
          data-testid="leaderboard-link"
          className="text-center text-amber-200/60 text-sm underline hover:text-amber-200"
        >
          Leaderboard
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

      {isPvpDevEnabled() && <PvpDevSection />}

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
