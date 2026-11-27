// Live board ticker — the looping strip above the header. Every number is REAL, computed from
// the same leaderboard views and submissions the boards render; nothing is mocked. Rendered on
// the server (revalidates with the layout), animated with a pure-CSS marquee that respects
// prefers-reduced-motion. The item list is duplicated once so the loop is seamless.

import { supabaseUsageReader } from "../lib/supabase";
import { createConsoleTelemetry } from "../../../core/src/telemetry";
import { CLI_RUNNER } from "../lib/cli-command.ts";
import { fetchBoardFacts } from "../lib/leaderboard-cached";
import { t } from "../lib/i18n";

const telemetry = createConsoleTelemetry();

// No dollar amount appears in the ticker. Cost is each viber's to share (it is hidden by
// default), and with a handful of vibers on the board even a site-wide total would give one
// person's spend away. The board leader is named by operations, the measure everyone is ranked on.
interface TickerFacts {
  leaderHandle: string;
  leaderOps: number;
  vibers: number;
  totalTokens: number;
}

function fmtCount(n: number): string {
  if (n >= 1e12) return `${(n / 1e12).toFixed(1)}T`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

async function tickerFacts(): Promise<TickerFacts | null> {
  try {
    const [board, { data: tokenRows, error: tokenError }] = await Promise.all([
      fetchBoardFacts(),
      supabaseUsageReader().from("vibetracker_submissions")
        .select("handle,total_tokens,created_at")
        .not("total_tokens", "is", null)
        .order("created_at", { ascending: false })
        .limit(500),
    ]);
    if (!board) return null;
    // one token figure per handle — the newest submission wins (rows arrive newest-first)
    const tokensByHandle = new Map<string, number>();
    if (tokenError) {
      telemetry.addBreadcrumb("web.ticker.tokens_unavailable", { message: tokenError.message }, "warn");
    }
    for (const row of (tokenRows ?? []) as Array<{ handle: string | null; total_tokens: number | null }>) {
      if (row.handle && row.total_tokens && !tokensByHandle.has(row.handle)) {
        tokensByHandle.set(row.handle, row.total_tokens);
      }
    }
    return {
      ...board,
      totalTokens: [...tokensByHandle.values()].reduce((sum, tokens) => sum + tokens, 0),
    };
  } catch (err) {
    telemetry.captureError(err, { area: "web.ticker.facts", severity: "warn" });
    return null;
  }
}

export async function SiteTicker() {
  const facts = await tickerFacts();
  if (!facts) return null;

  const items = [
    t("ticker.leader", "{handle} leads with {ops} operations", { handle: facts.leaderHandle, ops: fmtCount(facts.leaderOps) }),
    t("ticker.join", "run {cmd} to join", { cmd: CLI_RUNNER }),
    facts.vibers === 1 ? t("ticker.vibers.one", "1 viber on the board") : t("ticker.vibers", "{n} vibers on the board", { n: facts.vibers }),
    ...(facts.totalTokens > 0 ? [t("ticker.tokens", "{n} tokens burned", { n: fmtCount(facts.totalTokens) })] : []),
  ];

  const strip = (keyPrefix: string, hidden: boolean) => (
    <span className="vticker-strip" aria-hidden={hidden || undefined}>
      {items.map((item, i) => (
        <span className="vticker-item" key={`${keyPrefix}-${i}`}>
          {item}
          <i aria-hidden="true">·</i>
        </span>
      ))}
    </span>
  );

  return (
    <aside className="vticker" aria-label="Live board stats">
      <div className="vticker-track">
        {strip("a", false)}
        {strip("b", true)}
      </div>
    </aside>
  );
}
