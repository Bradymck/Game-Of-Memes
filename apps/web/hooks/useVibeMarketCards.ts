"use client";

import { useEffect, useState } from "react";
import { usePrivy } from "@privy-io/react-auth";
import type { LegacyCard } from "@gom/content";

interface ApiCard {
  id: string;
  name: string;
  image: string;
  rarity: string;
  attack: number;
  health: number;
  mana: number;
  ticker?: string;
  contractAddress: string;
  tokenId: string;
}

interface ApiCardsResponse {
  cards?: ApiCard[];
  packImage?: string;
  error?: string;
}

export interface UseVibeMarketCardsResult {
  /** Raw `LegacyCard`s — the exact shape `@gom/content`'s
   * `adaptLegacyCards`/`decks.ts`'s `buildLegacyDeck` consume. This hook no
   * longer maps cards into any UI-only shape; that mapping now lives in
   * `lib/viewModels.ts`, applied once a `ContentRegistry` exists. */
  cards: LegacyCard[];
  loading: boolean;
  error: string | null;
  packImage: string;
  contractAddresses: string[];
}

export function useVibeMarketCards(): UseVibeMarketCardsResult {
  const { authenticated, user } = usePrivy();
  const [cards, setCards] = useState<LegacyCard[]>([]);
  const [contractAddresses, setContractAddresses] = useState<string[]>([]);
  const [packImage, setPackImage] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load cached pack image after hydration (avoids SSR mismatch).
  useEffect(() => {
    try {
      const cached = window.localStorage.getItem("gom:playerPackImage");
      if (cached) setPackImage(cached);
    } catch {
      // localStorage may be unavailable (private mode) — non-critical.
    }
  }, []);

  useEffect(() => {
    const address = user?.wallet?.address;
    if (!authenticated || !address) {
      setCards([]);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch(`/api/cards?owner=${address}`)
      .then((res) => res.json())
      .then((data: ApiCardsResponse) => {
        if (cancelled) return;
        if (data.error) throw new Error(data.error);

        const apiCards = data.cards ?? [];
        const legacyCards: LegacyCard[] = apiCards.map((card) => ({
          id: card.id,
          name: card.name,
          image: card.image,
          rarity: card.rarity,
          attack: card.attack,
          health: card.health,
          mana: card.mana,
          ticker: card.ticker ?? "",
          contractAddress: card.contractAddress,
          tokenId: card.tokenId,
        }));
        setCards(legacyCards);

        const contracts = [
          ...new Set(apiCards.map((c) => c.contractAddress).filter(Boolean)),
        ];
        setContractAddresses(contracts);

        if (data.packImage) {
          setPackImage(data.packImage);
          try {
            window.localStorage.setItem("gom:playerPackImage", data.packImage);
          } catch {
            // non-critical
          }
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.error("Failed to load cards:", err);
        setCards([]);
        setError(err instanceof Error ? err.message : "Failed to load cards");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [authenticated, user?.wallet?.address]);

  return { cards, loading, error, packImage, contractAddresses };
}
