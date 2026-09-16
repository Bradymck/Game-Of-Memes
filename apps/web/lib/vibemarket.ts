const VIBEMARKET_API_BASE = "https://build.wield.xyz/vibe/boosterbox";
const WIELD_API_KEY = process.env.WIELD_API_KEY;

// Get pack contract info (includes ERC20 token address)
export async function getPackInfo(contractAddress: string) {
  try {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };

    if (WIELD_API_KEY) {
      headers["API-KEY"] = WIELD_API_KEY;
    }

    const response = await fetch(
      `${VIBEMARKET_API_BASE}/contractAddress/${contractAddress}`,
      { headers },
    );
    if (!response.ok) throw new Error("Failed to fetch pack info");
    return await response.json();
  } catch (error) {
    console.error("Error fetching pack info:", error);
    return null;
  }
}

// Extract ERC20 token address from pack metadata
export async function getPackTokenAddress(
  contractAddress: string,
): Promise<string | null> {
  try {
    const packInfo = await getPackInfo(contractAddress);
    if (!packInfo) return null;

    // Wield API may return the token address in various fields
    // Common fields: tokenAddress, erc20Address, token, baseToken
    const tokenAddress =
      packInfo.tokenAddress ||
      packInfo.erc20Address ||
      packInfo.token ||
      packInfo.baseToken;

    if (tokenAddress && typeof tokenAddress === "string") {
      return tokenAddress;
    }

    console.log(`No token address found for pack ${contractAddress}`);
    return null;
  } catch (error) {
    console.error(
      `Error getting token address for pack ${contractAddress}:`,
      error,
    );
    return null;
  }
}
