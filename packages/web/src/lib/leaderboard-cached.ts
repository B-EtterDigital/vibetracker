// The leaderboard loaders pages use. Same answers as lib/leaderboard-data, with the heavy part
// shared: the list of newest uploads (up to 10,000 submissions with their daily rows) is loaded
// once and kept for two minutes, and the list of handles that share cost for one. Before this,
// the board, every profile's placements and the ticker each ran that query on every request.
//
// Cost is opt-in everywhere this module answers: a handle that does not share cost with everyone
// never carries a dollar amount out of here.

import { unstable_cache } from "next/cache";
import type { CategoryRank, LeaderboardFilters, LeaderboardRow } from "./leaderboard-contract";
import {
  categoryRanksFrom,
  fetchCostPublicHandles,
  fetchLatestEntries,
  globalRankFrom,
  leaderboardFrom,
  type CostPublic,
} from "./leaderboard-data";

const cachedEntries = unstable_cache(
  async () => fetchLatestEntries(),
  ["vibeusage-board-entries-v1"],
  { revalidate: 120 },
);

// A Set does not survive the cache, so the handles are kept as a list and rebuilt.
const cachedCostPublic = unstable_cache(
  async () => [...(await fetchCostPublicHandles())],
  ["vibeusage-cost-public-v1"],
  { revalidate: 60 },
);

async function costPublic(): Promise<CostPublic> {
  return new Set(await cachedCostPublic());
}

export async function fetchLeaderboard(filters: LeaderboardFilters): Promise<LeaderboardRow[]> {
  const [entries, cost] = await Promise.all([cachedEntries(), costPublic()]);
  return leaderboardFrom(entries, filters, cost);
}

export async function fetchCategoryRanks(handle: string): Promise<CategoryRank[]> {
  const [entries, cost] = await Promise.all([cachedEntries(), costPublic()]);
  return categoryRanksFrom(entries, handle, cost);
}

// Position on the all-disciplines board by operations, the order every visitor sees by default.
export async function fetchGlobalRank(handle: string): Promise<number | null> {
  return globalRankFrom(await cachedEntries(), handle);
}

// What the ticker says about the board: who leads by operations, and how many are on it.
export async function fetchBoardFacts(): Promise<{ leaderHandle: string; leaderOps: number; vibers: number } | null> {
  const rows = leaderboardFrom(await cachedEntries(), { category: "all", sort: "ops", limit: 10_000 }, new Set());
  if (!rows.length) return null;
  return { leaderHandle: rows[0].handle, leaderOps: rows[0].totalOps, vibers: rows.length };
}
