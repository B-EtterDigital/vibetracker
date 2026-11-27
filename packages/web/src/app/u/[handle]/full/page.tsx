import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { renderProfile } from "../page";
import { DEMO_HANDLE } from "../../../../lib/demo-profile";
import { cleanPass, type ViewerTier } from "../../../../lib/profile-visibility";

// The view of a profile for someone who may see more than a visitor: its owner, or a friend who
// holds the owner's card. The public page at /u/<handle> is cached and identical for everyone;
// this route is rendered per request and needs a viewer pass (10 minutes, issued to a signed-in
// viewer by vibetracker_viewer_pass_create). Without a pass it sends you to the public page.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

type Search = Promise<Record<string, string | string[] | undefined>>;

function demoTier(value: string | string[] | undefined): ViewerTier {
  const first = Array.isArray(value) ? value[0] : value;
  return first === "owner" ? "owner" : first === "friend" || first === "friends_card" ? "friends_card" : "everyone";
}

export default async function FullProfile(props: { params: Promise<{ handle: string }>; searchParams: Search }) {
  const { handle } = await props.params;
  const search = await props.searchParams;
  if (handle === DEMO_HANDLE) {
    const demoAs = demoTier(search.as);
    if (demoAs === "everyone") redirect(`/u/${DEMO_HANDLE}`);
    return renderProfile({ handle, demoAs });
  }
  const pass = cleanPass(search.pass);
  if (!pass) redirect(`/u/${encodeURIComponent(handle)}`);
  return renderProfile({ handle, pass });
}
