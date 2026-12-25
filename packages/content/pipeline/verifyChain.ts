/**
 * `content:verify-chain` — OPTIONAL, separate from the main `content:
 * ingest -> build -> verify` chain (never run by the required GATES, not
 * a dependency of `content:build`). Confirms each registered collection
 * actually implements the VibeMarket `BoosterDropV2` interface (a single,
 * cheap `getTokenRarity(1)` read per contract — no batching, no
 * multicall) and reports whether the registry's authored `policy` would
 * survive `registry/policy.ts`'s `resolveEffectivePolicy` given that
 * result.
 *
 * Per the HARD RULE: "Alchemy is not needed for this ingest (no chain
 * calls); keep on-chain BoosterDropV2 detection as an optional verify
 * step that reads from committed results, or use the public RPC
 * sparingly." `content:ingest`/`content:build`/`content:verify` make ZERO
 * chain calls now (finding #1's rewrite is a pure Wield-API + pure-
 * function pipeline) — this script is the one place left that reads
 * chain, and it does so about as sparingly as possible: 7 single-token
 * `readContract` calls total, against the free public Base RPC by
 * default (no `viem` multicall batching, no Alchemy key required).
 */
import { createPublicClient, http } from "viem";
import { base } from "viem/chains";

import { COLLECTION_REGISTRY } from "../src/registry/index";
import { resolveEffectivePolicy } from "../src/registry/policy";
import type { InterfaceDetection } from "../src/registry/policy";
import { PACK_ABI } from "../src/chain/index";

const RPC_URL = process.env.GOM_BASE_RPC_URL ?? "https://mainnet.base.org";

const client = createPublicClient({ chain: base, transport: http(RPC_URL) });

async function detectBoosterDropV2(
  contractAddress: `0x${string}`,
): Promise<InterfaceDetection> {
  try {
    await client.readContract({
      address: contractAddress,
      abi: PACK_ABI,
      functionName: "getTokenRarity",
      args: [1n],
    });
    return "confirmed";
  } catch (error) {
    console.warn(
      `  getTokenRarity(1) failed for ${contractAddress}: ${String(error).slice(0, 160)}`,
    );
    return "failed";
  }
}

async function main(): Promise<void> {
  console.log(`content:verify-chain — RPC ${RPC_URL}`);
  let ok = true;

  for (const entry of COLLECTION_REGISTRY) {
    const detection = await detectBoosterDropV2(
      entry.contractAddress as `0x${string}`,
    );
    const effective = resolveEffectivePolicy(entry.policy, detection);
    const mismatch = effective !== entry.policy;
    if (mismatch) ok = false;
    console.log(
      `  ${entry.collectionSlug}: interface=${detection} authoredPolicy=${entry.policy} effectivePolicy=${effective}${mismatch ? "  <-- MISMATCH, registry policy would be downgraded" : ""}`,
    );
  }

  console.log(
    ok
      ? "content:verify-chain — OK (every authored policy matches its effective, interface-confirmed policy)"
      : "content:verify-chain — MISMATCH found; review the registry entries flagged above",
  );
  if (!ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error("content:verify-chain failed:", error);
  process.exitCode = 1;
});
