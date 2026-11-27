"use client";

// The Vibe Hexagon instrument: six measured axes drawn as one shape, with a detail card that
// answers on hover, focus or tap. Drawing is plain SVG; everything that keeps moving (the sweep
// and the pulse) is an HTML layer animated with transform and opacity only, so it stays on the
// compositor. Ambient motion runs while the instrument is on screen and the page is in use, and
// stops when it is not (see MotionGovernor). The card panes share one grid cell, so swapping
// them never moves the layout.

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { HexAxis, HexAxisId, VibeHexagon } from "../../../lib/vibe-hexagon";
import { t } from "../../../lib/i18n";

// A wide stage: the six labels sit outside the shape, and the side labels need more room than
// the top and bottom ones.
const W = 480;
const H = 400;
const CX = W / 2;
const CY = H / 2;
const R = 150;
const RINGS = [0.25, 0.5, 0.75, 1];

function point(index: number, radius: number): [number, number] {
  const angle = ((-90 + index * 60) * Math.PI) / 180;
  return [CX + radius * Math.cos(angle), CY + radius * Math.sin(angle)];
}

function ringPath(fraction: number): string {
  return `${Array.from({ length: 6 }, (_, i) => point(i, R * fraction))
    .map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`)
    .join(" ")} Z`;
}

function mid(a: [number, number], b: [number, number]): [number, number] {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

const pctX = (value: number) => `${((value / W) * 100).toFixed(2)}%`;
const pctY = (value: number) => `${((value / H) * 100).toFixed(2)}%`;

// Where each label sits relative to its vertex, so text grows away from the shape.
const NODE_SIDE = ["top", "right", "right", "bottom", "left", "left"] as const;

function radiusFor(axis: HexAxis): number {
  return R * (axis.score == null ? 0.07 : Math.max(0.1, axis.score / 100));
}

function DeltaLine({ axis }: { axis: HexAxis }) {
  if (!axis.delta) {
    return (
      <p className="vhex-delta" data-direction="none">
        {t("hexagon.delta.none", "30 days: no daily series for this axis")}
      </p>
    );
  }
  const mark = axis.delta.direction === "up" ? "▲" : axis.delta.direction === "down" ? "▼" : "■";
  return (
    <p className="vhex-delta" data-direction={axis.delta.direction}>
      <i aria-hidden="true">{mark}</i>
      {t("hexagon.delta.prefix", "30 days:")} {axis.delta.text}
    </p>
  );
}

function AxisPane({ axis, on }: { axis: HexAxis; on: boolean }) {
  return (
    <div className="vhex-pane" data-on={on ? "true" : undefined} aria-hidden={!on}
      style={{ "--vhex-ax": axis.color } as CSSProperties}>
      <header className="vhex-pane-head">
        <p className="vhex-pane-kicker"><i aria-hidden="true" />{axis.label}</p>
        <p className="vhex-pane-score">
          {axis.score == null ? <b>–</b> : <><b>{axis.score}</b><span>/100</span></>}
        </p>
        <p className="vhex-pane-question">{axis.question}</p>
        <p className="vhex-pane-grade">{axis.grade}</p>
      </header>
      <div className="vhex-meter" aria-hidden="true">
        <i style={{ transform: `scaleX(${(axis.score ?? 0) / 100})` }} />
      </div>
      <p className="vhex-pane-headline">{axis.headline}</p>
      {axis.facts.length ? (
        <dl className="vhex-rows">
          {axis.facts.map((row) => (
            <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>
          ))}
        </dl>
      ) : null}
      {axis.topTitle && axis.top.length ? (
        <>
          <p className="vhex-pane-sub">{axis.topTitle}</p>
          <ol className="vhex-rows vhex-rows--top">
            {axis.top.map((row) => (
              <li key={row.label}><span title={row.label}>{row.label}</span><b>{row.value}</b></li>
            ))}
          </ol>
        </>
      ) : null}
      <DeltaLine axis={axis} />
    </div>
  );
}

export function VibeHexagonInstrument({
  hexagon,
  accent,
  initialAxis = null,
}: {
  hexagon: VibeHexagon;
  accent: string;
  initialAxis?: HexAxisId | null;
}) {
  const [hover, setHover] = useState<HexAxisId | null>(null);
  const [pinned, setPinned] = useState<HexAxisId | null>(initialAxis);
  const [live, setLive] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const nodeRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Ambient motion only while the instrument is actually on screen.
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === "undefined") { setLive(true); return; }
    const observer = new IntersectionObserver(([entry]) => setLive(entry.isIntersecting), { threshold: 0.2 });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const { axes } = hexagon;
  const active = hover ?? pinned;
  const activeAxis = axes.find((a) => a.id === active) ?? null;
  const vertices = axes.map((_, i) => point(i, R));
  const shape = axes.map((axis, i) => point(i, radiusFor(axis)));
  const shapePath = `${shape.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ")} Z`;
  const strongestIndex = axes.findIndex((a) => a.id === hexagon.strongest);

  const onNodeKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1
      : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (event.key === "Escape") { setPinned(null); setHover(null); return; }
    if (!step) return;
    event.preventDefault();
    nodeRefs.current[(index + step + axes.length) % axes.length]?.focus();
  };

  const summary = axes
    .map((a) => `${a.label} ${a.score == null ? t("hexagon.grade.none", "not measured") : `${a.score} of 100`}`)
    .join(", ");

  return (
    <div
      className="vhex"
      ref={rootRef}
      data-active={active ?? undefined}
      data-live={live ? "true" : "false"}
      style={{ "--vhex-accent": accent, "--vhex-hot": activeAxis?.color ?? accent } as CSSProperties}
    >
      <div className="vhex-stage" onPointerLeave={() => setHover(null)}>
        <div className="vhex-sweep-clip" aria-hidden="true"><i className="vhex-sweep" /></div>

        <svg className="vhex-svg" viewBox={`0 0 ${W} ${H}`} role="img"
          aria-label={t("hexagon.aria", "Vibe hexagon. {summary}.", { summary })}>
          {RINGS.map((fraction) => (
            <path key={fraction} className="vhex-ring" data-outer={fraction === 1 ? "true" : undefined} d={ringPath(fraction)} />
          ))}
          {axes.map((axis, i) => {
            const prev = vertices[(i + 5) % 6];
            const next = vertices[(i + 1) % 6];
            const [vx, vy] = vertices[i];
            const [ax, ay] = mid(prev, vertices[i]);
            const [bx, by] = mid(vertices[i], next);
            const on = axis.id === active;
            return (
              <g key={axis.id} style={{ "--vhex-ax": axis.color } as CSSProperties}>
                <path
                  className="vhex-sector"
                  data-on={on ? "true" : undefined}
                  d={`M${CX} ${CY} L${ax.toFixed(1)} ${ay.toFixed(1)} L${vx.toFixed(1)} ${vy.toFixed(1)} L${bx.toFixed(1)} ${by.toFixed(1)} Z`}
                  onPointerEnter={() => setHover(axis.id)}
                  onClick={() => setPinned((cur) => (cur === axis.id ? null : axis.id))}
                />
                <line className="vhex-spoke" data-on={on ? "true" : undefined} x1={CX} y1={CY} x2={vx} y2={vy} />
              </g>
            );
          })}
          <path className="vhex-shape-fill" d={shapePath} />
          <path className="vhex-shape" d={shapePath} />
          {axes.map((axis, i) => {
            const [x, y] = shape[i];
            return (
              <circle
                key={axis.id}
                className="vhex-vertex"
                data-on={axis.id === active ? "true" : undefined}
                data-empty={axis.score == null ? "true" : undefined}
                cx={x}
                cy={y}
                r={5}
                style={{ "--vhex-ax": axis.color, "--i": i } as CSSProperties}
              />
            );
          })}
        </svg>

        {strongestIndex >= 0 ? (
          <i
            className="vhex-pulse"
            aria-hidden="true"
            style={{
              left: pctX(shape[strongestIndex][0]),
              top: pctY(shape[strongestIndex][1]),
              "--vhex-ax": axes[strongestIndex].color,
            } as CSSProperties}
          />
        ) : null}

        {axes.map((axis, i) => {
          const [x, y] = point(i, R + 14);
          const on = axis.id === active;
          return (
            <button
              type="button"
              key={axis.id}
              ref={(el) => { nodeRefs.current[i] = el; }}
              className="vhex-node"
              data-side={NODE_SIDE[i]}
              data-on={on ? "true" : undefined}
              aria-pressed={pinned === axis.id}
              aria-label={`${axis.label}: ${axis.score == null ? axis.grade : `${axis.score} of 100, ${axis.grade}`}. ${axis.headline}`}
              style={{ left: pctX(x), top: pctY(y), "--vhex-ax": axis.color, "--i": i } as CSSProperties}
              onPointerEnter={() => setHover(axis.id)}
              onFocus={() => setHover(axis.id)}
              onBlur={() => setHover(null)}
              onClick={() => setPinned((cur) => (cur === axis.id ? null : axis.id))}
              onKeyDown={(event) => onNodeKey(event, i)}
            >
              <b>{axis.score == null ? "–" : axis.score}</b>
              <span>{axis.label}</span>
            </button>
          );
        })}
      </div>

      <div className="vhex-card" aria-live="polite">
        <div className="vhex-pane vhex-pane--rest" data-on={activeAxis ? undefined : "true"} aria-hidden={Boolean(activeAxis)}>
          <p className="vhex-pane-kicker"><i aria-hidden="true" />{t("hexagon.rest.kicker", "The shape")}</p>
          <p className="vhex-pane-headline">{hexagon.shape}</p>
          <ul className="vhex-ladder">
            {axes.map((axis) => (
              <li key={axis.id} style={{ "--vhex-ax": axis.color } as CSSProperties}>
                <span>{axis.label}</span>
                <i aria-hidden="true"><em style={{ transform: `scaleX(${(axis.score ?? 0) / 100})` }} /></i>
                <b>{axis.score == null ? "–" : axis.score}</b>
              </li>
            ))}
          </ul>
          <p className="vhex-rest-foot">
            {t("hexagon.rest.measured", "{n} of 6 axes measured", { n: hexagon.measured })}
            {hexagon.through ? ` · ${t("hexagon.rest.through", "data through {date}", { date: hexagon.through })}` : ""}
            <span>{t("hexagon.rest.hint", "Point at an axis, or tap it, to see what is behind it.")}</span>
          </p>
        </div>
        {axes.map((axis) => <AxisPane axis={axis} on={axis.id === active} key={axis.id} />)}
      </div>
    </div>
  );
}
