// C0bench, C0proxy and C0fleet on a public profile.
//
// These are counts the owner's own C0VIBE app uploads while the owner has the section switched
// on. Nothing here is derived, scored or estimated: a card shows the numbers it was given and
// leaves out any that are missing. A visitor never sees an empty card. The owner sees a dashed
// one that says how to switch the section on. Task text, logins, keys, addresses and machine
// names are never part of these summaries.

import type { CSSProperties, ReactNode } from "react";
import type { ModuleSignals } from "../../../lib/profile-visibility";
import { t } from "../../../lib/i18n";

interface Stat { label: string; value: string }

const int = (value: number) => Math.round(value).toLocaleString("en-US");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function measured(iso: string | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return null;
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

function stat(label: string, value: number | undefined, suffix = ""): Stat[] {
  return value === undefined ? [] : [{ label, value: `${int(value)}${suffix}` }];
}

function Card({
  name, color, what, stats, chips, measuredAt, privacy, pill, ownerEmpty,
}: {
  name: string;
  color: string;
  what: string;
  stats: Stat[];
  chips?: string[];
  measuredAt?: string;
  privacy: string;
  pill?: ReactNode;
  ownerEmpty: boolean;
}) {
  const when = measured(measuredAt);
  const empty = stats.length === 0 && !(chips && chips.length);
  if (empty && !ownerEmpty) return null;
  return (
    <article className="veco-card" data-state={empty ? "empty" : "ready"} style={{ "--veco-c": color } as CSSProperties}>
      <header className="veco-head">
        <h3 className="veco-name">{name}</h3>
        {pill ?? (empty ? null : (
          <span className="veco-tag" title={t("profile.eco.attested.title", "Uploaded by the owner's signed-in C0VIBE app. Not independently verified.")}>
            {t("profile.eco.attested", "attested")}
          </span>
        ))}
      </header>
      <p className="veco-what">{empty
        ? t("profile.eco.empty", "Nothing shared yet. Switch this section on in C0VIBE under Settings and your app uploads the counts, nothing else.")
        : what}</p>
      {stats.length ? (
        <dl className="veco-stats">
          {stats.map((row) => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
        </dl>
      ) : null}
      {chips && chips.length ? (
        <ul className="veco-chips">{chips.map((chip) => <li key={chip}>{chip}</li>)}</ul>
      ) : null}
      <p className="veco-foot">
        {when ? t("profile.eco.measured", "Measured {date}. ", { date: when }) : ""}{privacy}
      </p>
    </article>
  );
}

export function moduleCardCount(signals: ModuleSignals): number {
  return (signals.c0bench ? 1 : 0) + (signals.c0proxy ? 1 : 0) + (signals.c0fleet ? 1 : 0);
}

export function ModuleSummaries({
  signals,
  owner,
  pills,
}: {
  signals: ModuleSignals;
  owner: boolean;
  pills?: Partial<Record<"c0bench" | "c0proxy" | "c0fleet", ReactNode>>;
}) {
  const bench = signals.c0bench;
  const proxy = signals.c0proxy;
  const fleet = signals.c0fleet;
  return (
    <div className="veco">
      <Card
        name="C0bench"
        color="#9f7cff"
        what={t("profile.eco.bench.what", "Benchmarks run on real coding work: which models and agents deliver, measured lane by lane.")}
        stats={[
          ...stat(t("profile.eco.bench.runs", "Benchmark runs"), bench?.runs),
          ...stat(t("profile.eco.bench.models", "Models tested"), bench?.models),
          ...stat(t("profile.eco.bench.lanes", "Lanes run"), bench?.lanes),
          ...stat(t("profile.eco.bench.delivered", "Lanes delivered"), bench?.deliveredLanes),
          ...stat(t("profile.eco.bench.gates", "Gate results"), bench?.gateResults),
          ...stat(t("profile.eco.bench.shares", "Results published"), bench?.publishedShares),
        ]}
        measuredAt={bench?.measuredAt}
        privacy={t("profile.eco.bench.privacy", "Counts only. No task text and no source locations.")}
        pill={pills?.c0bench}
        ownerEmpty={owner}
      />
      <Card
        name="C0proxy"
        color="#2ee8d6"
        what={t("profile.eco.proxy.what", "One door to many model providers: how widely this profile routes, and how much it serves from cache.")}
        stats={[
          ...stat(t("profile.eco.proxy.providers", "Providers routed"), proxy?.providers),
          ...stat(t("profile.eco.proxy.models", "Models available"), proxy?.models),
          ...stat(t("profile.eco.proxy.requests", "Requests, 30 days"), proxy?.requests30d),
          ...stat(t("profile.eco.proxy.cached", "Served from cache"), proxy?.cachedSharePct, "%"),
        ]}
        measuredAt={proxy?.measuredAt}
        privacy={t("profile.eco.proxy.privacy", "Counts only. No logins, keys, plans or addresses.")}
        pill={pills?.c0proxy}
        ownerEmpty={owner}
      />
      <Card
        name="C0fleet"
        color="#ff9e64"
        what={t("profile.eco.fleet.what", "The machines this profile's agents run on, counted.")}
        stats={[
          ...stat(t("profile.eco.fleet.machines", "Machines"), fleet?.machines),
          ...stat(t("profile.eco.fleet.cores", "CPU cores"), fleet?.cores),
          ...stat(t("profile.eco.fleet.computers", "Computers"), fleet?.computers),
          ...stat(t("profile.eco.fleet.servers", "Servers"), fleet?.servers),
        ]}
        chips={fleet?.platforms}
        measuredAt={fleet?.measuredAt}
        privacy={t("profile.eco.fleet.privacy", "Counts only. No machine names, addresses or users.")}
        pill={pills?.c0fleet}
        ownerEmpty={owner}
      />
    </div>
  );
}
