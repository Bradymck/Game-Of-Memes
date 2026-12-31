import { NextRequest, NextResponse } from "next/server";
import { createViemChainReader } from "@/lib/server/chainReader";
import {
  createWieldOwnerFetch,
  fetchMetadataJson,
  getWieldApiKey,
} from "@/lib/server/wieldClient";
import { handleCollectionRequest } from "./handler";

export const dynamic = "force-dynamic";

/**
 * GET /api/collection?owner=0x...
 *
 * The one read path (per the plan) for a wallet's real collection —
 * replaces `/api/cards` (deleted this stage). See `handler.ts`'s own doc
 * comment for the response contract; this file just wires the real
 * network-backed `WieldOwnerFetch`/`ChainReader`/`MetadataFetch`
 * implementations in.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const wieldApiKey = getWieldApiKey();
  if (!wieldApiKey) {
    return NextResponse.json(
      { error: "WIELD_API_KEY not configured" },
      { status: 500 },
    );
  }

  return handleCollectionRequest(request, {
    wieldFetch: createWieldOwnerFetch(wieldApiKey),
    chain: createViemChainReader(),
    metadataFetch: fetchMetadataJson,
  });
}
