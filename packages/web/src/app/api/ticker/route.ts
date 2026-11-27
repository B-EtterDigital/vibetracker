// The site ticker's lines, read at request time and cached at the edge for a minute.
import { NextResponse } from "next/server";
import { tickerItems } from "../../../lib/ticker-facts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const items = await tickerItems();
  return NextResponse.json({ items }, {
    headers: { "cache-control": items.length ? "public, s-maxage=60, stale-while-revalidate=300" : "no-store" },
  });
}
