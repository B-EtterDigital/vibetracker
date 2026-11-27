// The one way any page loads a profile for a viewer.
//
// It asks the visibility resolver what this viewer may see, then returns the profile with hidden
// parts already removed. Pages that are not the profile itself (compare, insights, proof, the
// share image) call getPublicProfile, so a section the owner hid cannot be read through another
// route. Profile rows are cached for a minute; the visibility answer is asked per request when a
// viewer pass is present and cached for a minute otherwise.

import { unstable_cache } from "next/cache";
import { createConsoleTelemetry } from "../../../core/src/telemetry";
import { getProfile, type ProfileView } from "./data";
import { fetchGlobalRank } from "./leaderboard-cached";
import { redactForViewer } from "./profile-redact";
import { closedResolution, resolveVisibility, type ResolvedVisibility } from "./profile-visibility";
import { supabaseServer } from "./supabase";

const telemetry = createConsoleTelemetry();

const cachedProfile = unstable_cache(
  async (handle: string) => getProfile(handle),
  ["vibeusage-profile-v1"],
  // Tagged so saving or removing an import refreshes the owner's profile at once.
  { revalidate: 60, tags: ["vibeusage-profile"] },
);

async function askResolver(handle: string, pass: string | null): Promise<ResolvedVisibility> {
  return resolveVisibility(
    handle,
    pass,
    async (args) => {
      const { data, error } = await supabaseServer().rpc("vibetracker_visibility_resolve", args);
      return { data, error: error ? { message: error.message, code: error.code } : null };
    },
    (event, detail) => telemetry.addBreadcrumb(event, { area: "web.profile.visibility", ...detail }, "warn"),
  );
}

// A failed lookup is never kept. Throwing here leaves the last good answer in the cache (it goes
// on being served) and makes the next request ask again; only an answer from the store, or the
// defaults while the store is not installed, is cached.
const cachedPublicVisibility = unstable_cache(
  async (handle: string) => {
    const answer = await askResolver(handle, null);
    if (answer.source === "closed") throw new Error("visibility lookup failed");
    return answer;
  },
  ["vibeusage-visibility-public-v1"],
  { revalidate: 60 },
);

// The rank is the handle's position on the default public board (operations), read from the
// same cached list the board itself uses. A failed read leaves the rank out; it never fails a page.
export async function loadProfileRows(handle: string): Promise<ProfileView | null> {
  const profile = await cachedProfile(handle);
  if (!profile) return null;
  try {
    return { ...profile, rank: await fetchGlobalRank(profile.handle) };
  } catch (error) {
    telemetry.addBreadcrumb("profile.rank.fallback", {
      area: "web.profile.optional-data",
      message: error instanceof Error ? error.message : String(error),
    }, "warn");
    return { ...profile, rank: null };
  }
}

export async function loadVisibility(handle: string, pass: string | null): Promise<ResolvedVisibility> {
  if (pass) return askResolver(handle, pass);
  try {
    return await cachedPublicVisibility(handle.toLowerCase());
  } catch (error) {
    // No earlier answer to serve and the store could not be read: show nothing for now.
    telemetry.addBreadcrumb("profile.visibility.unavailable", {
      area: "web.profile.visibility",
      message: error instanceof Error ? error.message : String(error),
    }, "warn");
    return closedResolution();
  }
}

// For every route except the profile page: the public view, already redacted. Null when the
// profile does not exist or its owner has hidden it.
export async function getPublicProfile(handle: string): Promise<ProfileView | null> {
  const profile = await loadProfileRows(handle);
  if (!profile) return null;
  const visibility = await loadVisibility(profile.handle, null);
  if (!visibility.sections.profile_public) return null;
  return redactForViewer(profile, visibility.sections);
}
