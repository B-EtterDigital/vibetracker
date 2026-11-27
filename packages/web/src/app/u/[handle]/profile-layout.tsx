// How a profile is arranged for one viewer: which panel goes under which tab, what each tab says
// about itself, and the small pieces around the page (the owner's pills, the sample profile's
// view switch). page.tsx prepares the data and registers panels; this module arranges them.

import type { ReactNode } from "react";
import { DEMO_HANDLE } from "../../../lib/demo-profile";
import { t } from "../../../lib/i18n";
import {
  DEFAULT_VISIBILITY,
  accessFor,
  effectiveAudiences,
  type ResolvedVisibility,
  type SectionKey,
  type ViewerTier,
  type VisibilityMap,
} from "../../../lib/profile-visibility";
import type { HexAxisId } from "../../../lib/vibe-hexagon";
import type { DeckTab } from "./profile-deck";
import type { TopPulse } from "./profile-top";
import { ProfilePanelGrid, type ProfilePanel } from "./profile-useful-data";
import { VisibilityPill } from "./profile-visibility-ui";

// One headline number in the top band, and one row of the quick-state list it is built from.
// (They came from the tall banner hero, which the top band replaced on 2026-11-27.)
export interface HeroMetric {
  label: string;
  value: string;
  note: string;
  title?: string;
}
export interface HeroState {
  label: string;
  value: string;
  title?: string;
}

export interface ProfileViewOptions {
  handle: string;
  // A viewer pass from vibetracker_viewer_pass_create, or null for the public view.
  pass?: string | null;
  theme?: "dark" | "light";
  // Inside C0VIBE's frame: no site chrome. "fit" also stops the frame scrolling on its own.
  embed?: false | "frame" | "fit";
  // Sample profile only: look at it as a visitor, a card holder or the owner.
  demoAs?: ViewerTier;
  // Open the page with one hexagon axis already selected (a link to "?axis=rhythm").
  axis?: HexAxisId | null;
}

const AXES: readonly HexAxisId[] = ["volume", "range", "rhythm", "orchestration", "efficiency", "output"];
export function cleanAxis(value: string | string[] | undefined): HexAxisId | null {
  const first = Array.isArray(value) ? value[0] : value;
  return AXES.find((axis) => axis === first) ?? null;
}

// ---- sample profile ---------------------------------------------------------------------------
// The sample profile shows every state of the visibility controls without touching the store:
// cost is shared with card holders only, two module summaries are public, one is friends-only.
const DEMO_VISIBILITY: VisibilityMap = {
  ...DEFAULT_VISIBILITY,
  cost_value: "friends_card",
  c0bench: "everyone",
  c0proxy: "friends_card",
  c0fleet: "everyone",
};
const DEMO_MEASURED = "2026-07-01T00:00:00Z";

export function demoVisibility(tier: ViewerTier): ResolvedVisibility {
  const sections = accessFor(DEMO_VISIBILITY, tier);
  return {
    tier,
    sections,
    signals: {
      ...(sections.c0bench ? { c0bench: { runs: 42, lanes: 318, deliveredLanes: 251, models: 9, gateResults: 1204, publishedShares: 3, measuredAt: DEMO_MEASURED } } : {}),
      ...(sections.c0proxy ? { c0proxy: { models: 31, providers: 6, requests30d: 48200, cachedSharePct: 37, measuredAt: DEMO_MEASURED } } : {}),
      ...(sections.c0fleet ? { c0fleet: { machines: 5, computers: 3, servers: 2, cores: 64, platforms: ["Linux", "macOS", "Windows"], measuredAt: DEMO_MEASURED } } : {}),
    },
    audiences: tier === "owner" ? effectiveAudiences(DEMO_VISIBILITY) : null,
    source: "demo",
  };
}

export function DemoViewSwitch({ tier }: { tier: ViewerTier }) {
  const href = (as: ViewerTier) => (as === "everyone" ? `/u/${DEMO_HANDLE}` : `/u/${DEMO_HANDLE}/full?as=${as}`);
  const label = (as: ViewerTier) => (as === "everyone"
    ? t("profile.demo.visitor", "Visitor")
    : as === "friends_card" ? t("profile.demo.friend", "Friend") : t("profile.demo.owner", "Owner"));
  return (
    <div className="vvis-ownerbar">
      <p>
        <b>{t("profile.demo.view", "Sample profile.")}</b>{" "}
        {t("profile.demo.view.rest", "Look at it as a visitor, as a friend who holds a card, or as its owner to try the visibility switches.")}
      </p>
      {(["everyone", "friends_card", "owner"] as const).map((as) => (
        <a className="vvis-btn" data-quiet={tier === as ? undefined : "true"} aria-current={tier === as ? "page" : undefined} href={href(as)} key={as}>
          {label(as)}
        </a>
      ))}
    </div>
  );
}

// ---- owner pills ------------------------------------------------------------------------------
// The owner sees a pill on every block that says who else can see it. In the app's frame the
// pill is a label only; the app has its own Settings for changing it.
export function pillFor(visibility: ResolvedVisibility, section: SectionKey, interactive: boolean): ReactNode {
  if (visibility.tier !== "owner" || !visibility.audiences) return null;
  return <VisibilityPill section={section} audience={visibility.audiences[section]} interactive={interactive} key={`pill-${section}`} />;
}

// ---- cost-free text ---------------------------------------------------------------------------
// Board stories are written from spend. With cost hidden, any line that carries an amount goes.
export function dropDollarLines(specs: Record<string, { months: unknown[]; story: { intro?: string; bullets: string[]; foot?: string } }>): void {
  for (const spec of Object.values(specs)) {
    // Monthly columns are spend by month: with every amount zero there is nothing honest to draw.
    spec.months = [];
    spec.story.bullets = spec.story.bullets.filter((line) => !line.includes("$"));
    if (spec.story.intro?.includes("$")) spec.story.intro = undefined;
    if (spec.story.foot?.includes("$")) spec.story.foot = undefined;
  }
}

// ---- top band ---------------------------------------------------------------------------------
export function topBand(input: {
  metrics: HeroMetric[];
  showStats: boolean;
  rank: string | undefined;
  streak: number;
  lastTracked: string | null;
  firstTracked: string;
  fresh: boolean;
}): { metrics: HeroMetric[] | null; pulse: TopPulse } {
  // "Last active" lives in the pulse line, so it does not take a cell in the strip.
  const cells = input.metrics.filter((metric) => metric.label !== "Last active");
  const metrics = input.showStats
    ? [
        ...cells.slice(0, 3),
        ...(input.rank ? [{ label: t("profile.top.rank", "Global rank"), value: input.rank, note: t("profile.top.rank.note", "on the public board") }] : []),
        ...cells.slice(3),
      ].slice(0, 6)
    : null;
  const pulse: TopPulse = { fresh: input.fresh, parts: [] };
  if (input.showStats && input.streak > 1) {
    pulse.parts.push({ strong: input.streak.toLocaleString("en-US"), rest: t("profile.top.pulse.streak", "day streak") });
  }
  if (input.lastTracked) {
    pulse.parts.push({
      strong: input.lastTracked,
      rest: input.fresh ? t("profile.top.pulse.fresh", "last active") : t("profile.top.pulse.stale", "last tracked day"),
    });
  }
  pulse.parts.push({ strong: input.firstTracked, rest: t("profile.top.pulse.since", "first tracked") });
  return { metrics, pulse };
}

// ---- deck -------------------------------------------------------------------------------------
type TabId = "models" | "media" | "skills" | "modules" | "activity" | "standing";

// One home per panel, by the key it was registered with.
const TAB_OF_PANEL: Readonly<Record<string, TabId>> = {
  "roster-coding": "models", toolbar: "models", board: "models", "models-by-cost": "models", tokens: "models", delegation: "models",
  "roster-media": "media", "toolbar-media": "media", "native-output-ledger": "media",
  identity: "skills", signals: "skills", orchestration: "skills", categories: "skills",
  modules: "modules",
  usage: "activity", rhythm: "activity", github: "activity", telemetry: "activity", readout: "activity", mix: "activity",
  rankings: "standing", progress: "standing", stats: "standing", trust: "standing", locked: "standing",
};
const TAB_ORDER: readonly TabId[] = ["models", "media", "skills", "modules", "activity", "standing"];

export function deckTabs(input: {
  panels: readonly ProfilePanel[];
  visibility: ResolvedVisibility;
  interactivePills: boolean;
  counts: Partial<Record<TabId, string>>;
}): DeckTab[] {
  const { visibility, interactivePills } = input;
  const pill = (section: SectionKey) => pillFor(visibility, section, interactivePills);
  const copy: Record<TabId, { label: string; lede: ReactNode }> = {
    models: {
      label: t("profile.deck.models", "Models"),
      lede: <>{t("profile.deck.models.lede", "The coding models and tools that do the work, and how the tokens split.")}{pill("models_coding")}</>,
    },
    media: {
      label: t("profile.deck.media", "Media"),
      lede: <>{t("profile.deck.media.lede", "Image, video, audio and 3D models, and what they produced.")}{pill("models_media")}</>,
    },
    skills: {
      label: t("profile.deck.skills", "Skills"),
      lede: <>{t("profile.deck.skills.lede", "How this person works: the archetype, the badges earned and the measured reads behind them.")}{pill("skills")}</>,
    },
    modules: {
      label: t("profile.deck.modules", "Modules"),
      lede: t("profile.deck.modules.lede", "Counts from C0VIBE's own modules. The owner chooses which ones to share, and only counts are ever uploaded."),
    },
    activity: {
      label: t("profile.deck.activity", "Activity"),
      lede: <>{t("profile.deck.activity.lede", "When the work happened: usage over time, the daily calendar and the git graph.")}{pill("activity_timeline")}</>,
    },
    standing: {
      label: t("profile.deck.standing", "Standing"),
      lede: <>{t("profile.deck.standing.lede", "Where this profile sits on the public boards, how deep its signal runs, and the evidence behind it.")}{pill("leaderboard_rank")}</>,
    },
  };
  const tabs: DeckTab[] = [];
  for (const id of TAB_ORDER) {
    // One group for the whole tab: the deck is the navigation, so no chapter dividers inside it.
    const list = input.panels
      .filter((panel) => (TAB_OF_PANEL[panel.key] ?? "standing") === id)
      .map((panel) => ({ ...panel, group: "hero" }));
    if (!list.length) continue;
    tabs.push({
      id,
      label: copy[id].label,
      count: input.counts[id],
      lede: copy[id].lede,
      node: <ProfilePanelGrid panels={list} climbing={false} />,
    });
  }
  return tabs;
}
