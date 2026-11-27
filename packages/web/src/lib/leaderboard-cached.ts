// The leaderboard loaders pages use. Same answers as lib/leaderboard-data, with the heavy part
// shared: the list of newest uploads (up to 10,000 submissions with their daily rows) is loaded
// once and kept for two minutes, and the board's visibility answer for one. Before this, the
// board, every profile's placements and the ticker each ran that query on every request.
//
// Everything this module answers follows the owners' choices: a handle that does not share cost
// carries no dollar amount out of here, and an unlisted handle is on no board and in no count.
// A visibility lookup that fails is not cached and is not guessed around: the call rejects, the
// last good answer stays in the cache, and each page already degrades to "no board" on rejection.

import { unstable_cache } from "next/cache";
import type { CategoryRank, LeaderboardFilters, LeaderboardRow } from "./leaderboard-contract";
import {
  categoryRanksFrom,
  fetchBoardVisibility,
  fetchLatestEntries,
  globalRankFrom,
  leaderboardFrom,
  type BoardVisibility,
} from "./leaderboard-data";

const cachedEntries = unstable_cache(
  async () => fetchLatestEntries(),
  ["vibeusage-board-entries-v1"],
  { revalidate: 120 },
);

// A Set does not survive the cache, so the handles are kept as lists and rebuilt.
const cachedVisibility = unstable_cache(
  async () => {
    const answer = await fetchBoardVisibility();
    return { costPublic: [...answer.costPublic], unlisted: [...answer.unlisted] };
  },
  ["vibeusage-board-visibility-v1"],
  { revalidate: 60 },
);

async function boardVisibility(): Promise<BoardVisibility> {
  const answer = await cachedVisibility();
  return { costPublic: new Set(answer.costPublic), unlisted: new Set(answer.unlisted) };
}

export async function fetchLeaderboard(filters: LeaderboardFilters): Promise<LeaderboardRow[]> {
  const [entries, visibility] = await Promise.all([cachedEntries(), boardVisibility()]);
  return leaderboardFrom(entries, filters, visibility);
}

export async function fetchCategoryRanks(handle: string): Promise<CategoryRank[]> {
  const [entries, visibility] = await Promise.all([cachedEntries(), boardVisibility()]);
  return categoryRanksFrom(entries, handle, visibility);
}

// Position on the all-disciplines board by operations, the order every visitor sees by default.
export async function fetchGlobalRank(handle: string): Promise<number | null> {
  const [entries, visibility] = await Promise.all([cachedEntries(), boardVisibility()]);
  return globalRankFrom(entries, handle, visibility);
}

// What the ticker says about the board: who leads by operations, and how many are on it.
export async function fetchBoardFacts(): Promise<{ leaderHandle: string; leaderOps: number; vibers: number } | null> {
  const [entries, visibility] = await Promise.all([cachedEntries(), boardVisibility()]);
  const rows = leaderboardFrom(entries, { category: "all", sort: "ops", limit: 10_000 }, visibility);
  if (!rows.length) return null;
  return { leaderHandle: rows[0].handle, leaderOps: rows[0].totalOps, vibers: rows.length };
}
