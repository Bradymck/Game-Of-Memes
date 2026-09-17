/**
 * The exact `ipfs://` -> gateway HTTP mapping `apps/web/app/api/cards/
 * route.ts`'s `ipfsToHttp` already uses — ported here so
 * `resolveOwnedInstances` doesn't have to re-derive it, and so a future
 * gateway change happens in exactly one place across both the legacy
 * route and this package's chain resolution.
 */
export function ipfsToHttp(uri: string): string {
  if (uri.startsWith("ipfs://")) {
    return uri.replace("ipfs://", "https://nftstorage.link/ipfs/");
  }
  return uri;
}
