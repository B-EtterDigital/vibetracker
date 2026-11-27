// The top band of a profile: who this is, the Vibe Hexagon beside them, and the headline numbers
// underneath. It replaces the tall banner hero (founder order 2026-11-27: "get the hexagon to the
// top area"). The identity pieces the design lock names are all still here, in a compact band:
// the C0VIBE starfield, the wash in the viber's own top-discipline colour, the square avatar with
// its accent ring and tier chip, the handle and the verified badge.
//
// Each block is optional. A block the viewer may not see is simply not passed in, so nothing
// about it reaches the browser.

import type { CSSProperties, ReactNode } from "react";
import { HeroCustomize } from "./profile-hero-custom";
import type { HeroMetric } from "./profile-layout";
import { t } from "../../../lib/i18n";

export interface TopPulse {
  // True when the last tracked day is within a week of today: the dot is live.
  fresh: boolean;
  parts: Array<{ strong: string; rest: string }>;
}

export interface ProfileTopProps {
  handle: string;
  accent: string;
  identity: string;
  identityVerified: boolean;
  identityProvider?: string;
  signalTier: string;
  signalHint: string;
  tierChip: string;
  bio: string;
  pulse: TopPulse;
  metrics: HeroMetric[] | null;
  hexagon: ReactNode | null;
  embed: boolean;
  hexagonPill?: ReactNode;
  metricsPill?: ReactNode;
  profilePill?: ReactNode;
}

export function ProfileTop({
  handle,
  accent,
  identity,
  identityVerified,
  identityProvider,
  signalTier,
  signalHint,
  tierChip,
  bio,
  pulse,
  metrics,
  hexagon,
  embed,
  hexagonPill,
  metricsPill,
  profilePill,
}: ProfileTopProps) {
  const proofLabel = identityVerified
    ? identityProvider === "github"
      ? t("profile.top.verified.github", "GitHub verified")
      : t("profile.top.verified.c0vibe", "C0VIBE verified")
    : t("profile.top.verified.none", "CLI handle only");
  const proofDetail = identityVerified
    ? t("profile.top.verified.detail", "{label}. This proves who owns the handle; usage evidence is separate.", { label: proofLabel })
    : t("profile.top.verified.none.detail", "CLI handle only. The identity is not verified; usage evidence is separate.");

  return (
    <section className="vhero vtop" style={{ "--vhero-accent": accent } as CSSProperties}>
      <span className="vhero-banner-art" aria-hidden="true" />
      <span className="vtop-wash" aria-hidden="true" />
      <span className="vtop-grid" aria-hidden="true" />

      <div className="vtop-id vtop-block">
        <div className="vtop-who">
          <div className="vhero-avatar" aria-hidden="true">
            <span className="vhero-avatar-ring" />
            <span className="vhero-avatar-mark">{handle.slice(0, 2)}</span>
            <i className={`vhero-avatar-tier vprofile-signal-${signalTier}`}>{signalTier}</i>
          </div>
          <div className="vtop-names">
            <p className="vtop-eyebrow">{t("profile.top.eyebrow", "viber profile")}</p>
            {/* The handle shrinks to stay on one line; --len is its length in characters. */}
            <h1 className="vtop-handle" data-long={handle.length > 20 ? "true" : undefined} style={{ "--len": handle.length + 1 } as CSSProperties}>@{handle}</h1>
          </div>
        </div>

        <ul className="vtop-badges">
          <li className="vtop-badge" data-kind={identityVerified ? "verified" : "cli"} title={proofDetail}>
            <i aria-hidden="true" />{proofLabel}
          </li>
          <li className="vtop-badge" data-kind="specialty" title={signalHint}>{identity}</li>
          <li className="vtop-badge" title={signalHint}>
            {t("profile.top.signal", "{tier} signal", { tier: signalTier })}
          </li>
          <li className="vtop-badge">{tierChip.replace(/_/g, " ")}</li>
          {profilePill ? <li>{profilePill}</li> : null}
        </ul>

        {pulse.parts.length ? (
          <ul className="vtop-pulse">
            {pulse.parts.map((part, i) => (
              <li key={part.rest}>
                {i === 0 ? <i className="vtop-pulse-dot" data-fresh={pulse.fresh ? "true" : undefined} aria-hidden="true" /> : null}
                <span><b>{part.strong}</b> {part.rest}</span>
              </li>
            ))}
          </ul>
        ) : null}

        {bio ? <p className="vtop-bio">{bio}</p> : null}
        {/* Banner and avatar previews are a website affordance; the in-app frame has its own. */}
        {embed ? null : <HeroCustomize />}
      </div>

      {hexagon ? (
        <div className="vtop-hex vtop-block">
          {hexagonPill ? <span className="vvis-corner">{hexagonPill}</span> : null}
          {hexagon}
        </div>
      ) : null}

      {metrics && metrics.length ? (
        <dl className="vtop-kpis vtop-block">
          {metrics.map((metric, i) => (
            <div className="vtop-kpi" data-lead={i === 0 ? "true" : undefined} key={metric.label}>
              <dt>{metric.label}</dt>
              <dd title={metric.title} aria-label={metric.title ?? metric.value}>{metric.value}</dd>
              <p>{metric.note}</p>
            </div>
          ))}
          {metricsPill ? <span className="vvis-corner">{metricsPill}</span> : null}
        </dl>
      ) : null}
    </section>
  );
}
