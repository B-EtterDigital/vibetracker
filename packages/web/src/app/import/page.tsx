// Import your usage history from somewhere you already have it: a public Viberank profile, or a
// ccusage daily export. The page shows a preview and stores nothing.
//
//   /import                       the site page
//   /import?embed=1&theme=light   inside C0VIBE: no site chrome, the host's theme

import type { Metadata } from "next";
import { ImportConsole } from "./import-console";
import { t } from "../../lib/i18n";
import "./import.css";

export const metadata: Metadata = {
  title: t("import.meta.title", "Import your usage history · VibeUsage"),
  description: t("import.meta.description", "Preview the history you already have on Viberank or in a ccusage export, and see what it would add to your VibeUsage profile."),
};

const EMBED_CHROME_CSS = `
  .vticker-strip, .hdr, .ftr { display: none !important; }
  html, body { background: transparent !important; }
  body::before, body::after { display: none !important; }
  .wrap { max-width: none !important; padding: 0 !important; }
`;

type Search = Promise<Record<string, string | string[] | undefined>>;
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function ImportPage(props: { searchParams: Search }) {
  const search = await props.searchParams;
  const embed = first(search.embed) === "1";
  const theme = first(search.theme) === "light" ? "light" : "dark";
  const source = first(search.source) === "ccusage" ? "ccusage" : "viberank";
  return (
    <>
      {embed ? <style dangerouslySetInnerHTML={{ __html: EMBED_CHROME_CSS }} /> : null}
      <div className="vimport" data-vu-theme={theme} data-embed={embed ? "1" : undefined}>
        <header className="vimport-head">
          <p className="vimport-eyebrow">{t("import.eyebrow", "Import")}</p>
          <h1>{t("import.title", "Bring the history you already have")}</h1>
          <p className="vimport-dek">
            {t("import.dek", "Preview your usage from a public Viberank profile or a ccusage export before it goes anywhere. Nothing on this page is stored.")}
          </p>
        </header>
        <ImportConsole initialSource={source} />
      </div>
    </>
  );
}
