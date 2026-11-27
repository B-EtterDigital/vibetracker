// Model roster: which models someone actually reaches for, grouped by discipline and ranked by
// share of operations. It never needs a dollar figure to make sense, so it is the models view
// every visitor gets; the cost column appears only when the owner shares cost.

import type { CSSProperties } from "react";
import type { ProfileView } from "../../../lib/data";
import { t } from "../../../lib/i18n";

export interface RosterRow { model: string; ops: number; share: number; cost?: string }
export interface RosterGroup { id: string; label: string; color: string; ops: number; rows: RosterRow[] }

const MEDIA = new Set(["image", "video", "music", "voice", "audio", "threed", "3d"]);
const VISIBLE_ROWS = 5;

export function isMediaCategory(category: string): boolean {
  return MEDIA.has(category);
}

function prettyModel(model: string): string {
  return model.replace(/-\d{8}$/, "");
}

// Rows keep their own category when the upload tagged one; older rows fall back to the
// provider's primary discipline. Dollar amounts are only carried when formatCost is given.
export function buildRoster(
  rows: readonly ProfileView["providerModels"][number][],
  options: {
    media: boolean;
    categoryOf: (row: ProfileView["providerModels"][number]) => string;
    label: (category: string) => string;
    color: (category: string) => string;
    formatCost?: (usd: number) => string;
  },
): RosterGroup[] {
  const groups = new Map<string, Map<string, { ops: number; usd: number }>>();
  for (const row of rows) {
    if (row.ops <= 0) continue;
    const category = options.categoryOf(row);
    if (isMediaCategory(category) !== options.media) continue;
    const models = groups.get(category) ?? groups.set(category, new Map()).get(category)!;
    const key = prettyModel(row.model);
    const cur = models.get(key) ?? { ops: 0, usd: 0 };
    cur.ops += row.ops;
    cur.usd += row.usd;
    models.set(key, cur);
  }
  return [...groups.entries()]
    .map(([id, models]) => {
      const total = [...models.values()].reduce((sum, m) => sum + m.ops, 0);
      return {
        id,
        label: options.label(id),
        color: options.color(id),
        ops: total,
        rows: [...models.entries()]
          .sort((a, b) => b[1].ops - a[1].ops || a[0].localeCompare(b[0]))
          .map(([model, m]) => ({
            model,
            ops: m.ops,
            share: total > 0 ? (m.ops / total) * 100 : 0,
            cost: options.formatCost && m.usd > 0 ? options.formatCost(m.usd) : undefined,
          })),
      };
    })
    .filter((group) => group.rows.length > 0)
    .sort((a, b) => b.ops - a.ops || a.id.localeCompare(b.id));
}

function Row({ row, rank }: { row: RosterRow; rank: number }) {
  const share = row.share >= 1 ? `${Math.round(row.share)}%` : "<1%";
  return (
    <li className="vroster-row">
      <span className="vroster-rank">{String(rank).padStart(2, "0")}</span>
      <span className="vroster-name" title={row.model}>{row.model}</span>
      <span className="vroster-bar" aria-hidden="true"><i style={{ transform: `scaleX(${Math.max(row.share, 1.5) / 100})` }} /></span>
      <span className="vroster-share">{share}</span>
      <span className="vroster-meta">
        {t("profile.roster.ops", "{n} ops", { n: Math.round(row.ops).toLocaleString("en-US") })}
        {row.cost ? ` · ${row.cost}` : ""}
      </span>
    </li>
  );
}

// A discipline that carries under one percent of the operations here is real but minor. It is
// folded away, one click from view, so the roster opens on what the work is mostly made of.
const MINOR_SHARE = 0.01;

function Group({ group }: { group: RosterGroup }) {
  const first = group.rows.slice(0, VISIBLE_ROWS);
  const rest = group.rows.slice(VISIBLE_ROWS);
  return (
    <div className="vroster-group" style={{ "--vroster-c": group.color } as CSSProperties}>
      <p className="vroster-group-name">
        <i aria-hidden="true" />
        {group.label}
        <span className="vroster-sub">
          {t("profile.roster.group", "{m} models · {n} ops", { m: group.rows.length, n: Math.round(group.ops).toLocaleString("en-US") })}
        </span>
      </p>
      <ol className="vroster-list">
        {first.map((row, i) => <Row row={row} rank={i + 1} key={row.model} />)}
      </ol>
      {rest.length ? (
        <details>
          <summary>{t("profile.roster.more", "Show {n} more", { n: rest.length })}</summary>
          <ol className="vroster-list" start={VISIBLE_ROWS + 1}>
            {rest.map((row, i) => <Row row={row} rank={VISIBLE_ROWS + i + 1} key={row.model} />)}
          </ol>
        </details>
      ) : null}
    </div>
  );
}

export function ModelRoster({ title, sub, groups }: { title: string; sub: string; groups: RosterGroup[] }) {
  if (!groups.length) return null;
  const total = groups.reduce((sum, group) => sum + group.ops, 0);
  const major = groups.filter((group, i) => i === 0 || (total > 0 && group.ops / total >= MINOR_SHARE));
  const minor = groups.filter((group) => !major.includes(group));
  return (
    <section className="vroster">
      <header className="vroster-head">
        <h2 className="vroster-title">{title}</h2>
        <span className="vroster-sub">{sub}</span>
      </header>
      {major.map((group) => <Group group={group} key={group.id} />)}
      {minor.length ? (
        <details className="vroster-minor">
          <summary>
            {t("profile.roster.minor", "Show {n} smaller disciplines ({names})", { n: minor.length, names: minor.map((group) => group.label).join(", ") })}
          </summary>
          {minor.map((group) => <Group group={group} key={group.id} />)}
        </details>
      ) : null}
    </section>
  );
}
