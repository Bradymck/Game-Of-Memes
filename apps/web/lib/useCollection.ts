"use client";

import { useEffect, useMemo, useState } from "react";
import { usePrivy } from "@privy-io/react-auth";
import { STARTER_SET, createRegistry } from "@gom/content";
import type { CardInstance, DroppedOwnedItem } from "@gom/content";
import type { CardDefinition, ContentRegistry } from "@gom/engine";

/**
 * Replaces `useVibeMarketCards` (deleted this stage) — fetches the
 * connected wallet's real collection from `/api/collection`, the one
 * read path per the plan, instead of the old Creature-only `/api/cards`.
 */
export interface UseCollectionResult {
  instances: CardInstance[];
  /** Every definition an owned instance references, plus the starter
   * set — exactly what `/api/collection` returns, ready to build a
   * `ContentRegistry` from directly (see `registry` below). */
  definitions: CardDefinition[];
  /** Every definition an owned instance references, plus the starter
   * set — when `/api/collection` hasn't resolved (guest, failed request,
   * or wallet disconnected), `STARTER_SET` is still included so
   * starter-only deck building and playback keep working. */
  registry: ContentRegistry;
  /** `null` until the first successful fetch resolves (no wallet
   * connected yet, or still loading). */
  contentVersion: string | null;
  /** Count of owned instances whose design resolved but isn't in the
   * published content manifest yet. */
  pending: number;
  dropped: DroppedOwnedItem[];
  loading: boolean;
  error: string | null;
}

interface CollectionApiResponse {
  instances?: CardInstance[];
  definitions?: CardDefinition[];
  contentVersion?: string;
  pending?: number;
  dropped?: DroppedOwnedItem[];
  error?: string;
}

const EMPTY: Omit<UseCollectionResult, "registry" | "loading" | "error"> = {
  instances: [],
  definitions: [],
  contentVersion: null,
  pending: 0,
  dropped: [],
};

export function useCollection(): UseCollectionResult {
  const { authenticated, user } = usePrivy();
  const [data, setData] = useState(EMPTY);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const address = user?.wallet?.address;
    if (!authenticated || !address) {
      setData(EMPTY);
      setError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch(`/api/collection?owner=${address}`)
      .then(async (res) => {
        const body = (await res.json()) as CollectionApiResponse;
        if (!res.ok) {
          throw new Error(body.error ?? `request failed (${res.status})`);
        }
        return body;
      })
      .then((body) => {
        if (cancelled) return;
        setData({
          instances: body.instances ?? [],
          definitions: body.definitions ?? [],
          contentVersion: body.contentVersion ?? null,
          pending: body.pending ?? 0,
          dropped: body.dropped ?? [],
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.error("Failed to load collection:", err);
        setData(EMPTY);
        setError(
          err instanceof Error ? err.message : "Failed to load collection",
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [authenticated, user?.wallet?.address]);

  const registry = useMemo(
    () => createRegistry([...data.definitions, ...STARTER_SET]),
    [data.definitions],
  );

  return { ...data, registry, loading, error };
}
