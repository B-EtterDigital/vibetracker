import type { Metadata } from "next";
import { renderProfile } from "../page";
import { DEMO_HANDLE } from "../../../../lib/demo-profile";
import { cleanPass, type ViewerTier } from "../../../../lib/profile-visibility";
import { cleanAxis } from "../profile-layout";

// The EMBED face of a profile: the same page body with no VibeUsage site chrome, framed by
// C0VIBE inside its own profile's "Vibe Usage" tab. Never linked from the site itself.
//
//   /u/<handle>/embed?embed=1&theme=dark|light[&pass=<uuid>]
//
//   theme   follows the host app; the host can also switch it live with a message.
//   pass    a 10-minute viewer pass, so the owner or a card holder sees their view in the frame.
//   axis    opens with one hexagon axis selected (volume, range, rhythm, orchestration,
//           efficiency, output).
//   embed=1 the host sizes the frame from the heights this page posts, so the frame itself does
//           not scroll. Without it (older app builds) the frame scrolls as before.
// The background is transparent: the host's surface shows through.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

// Applied before first paint so the site chrome never flashes inside the frame.
const EMBED_CHROME_CSS = `
  .vticker-strip, .hdr, .ftr, .vflip-btn, .vjoin, .vprofile-back, .vhero-custom,
  [class*="vtooldock"] { display: none !important; }
  html, body { background: transparent !important; }
  body::before, body::after { display: none !important; }
  .wrap { max-width: none !important; padding: 0 !important; }
  .vprofile { padding: 0 0 8px !important; }
`;

type Search = Promise<Record<string, string | string[] | undefined>>;
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function EmbeddedProfile(props: { params: Promise<{ handle: string }>; searchParams: Search }) {
  const { handle } = await props.params;
  const search = await props.searchParams;
  const theme = first(search.theme) === "light" ? "light" : "dark";
  const embed = first(search.embed) === "1" ? "fit" : "frame";
  const as = first(search.as);
  const demoAs: ViewerTier = handle !== DEMO_HANDLE ? "everyone"
    : as === "owner" ? "owner" : as === "friend" || as === "friends_card" ? "friends_card" : "everyone";
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: EMBED_CHROME_CSS }} />
      {await renderProfile({ handle, pass: cleanPass(search.pass), theme, embed, demoAs, axis: cleanAxis(search.axis) })}
    </>
  );
}
