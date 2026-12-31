import { NextRequest, NextResponse } from "next/server";
import { handleCardImageRequest } from "./handler";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  return handleCardImageRequest(request, {
    imageFetch: (url, signal) => fetch(url, { cache: "no-store", signal }),
  });
}
