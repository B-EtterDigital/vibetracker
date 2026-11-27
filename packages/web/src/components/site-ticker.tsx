"use client";

// Live board ticker: the looping strip above the header. Every line is real, read from the same
// board data the leaderboard renders (lib/ticker-facts), never mocked. The lines come from
// /api/ticker after the page loads, so static pages never carry a ticker frozen at build time.
// Animated with a pure-CSS marquee that respects prefers-reduced-motion; the list is duplicated
// once so the loop is seamless. Until the lines arrive an empty strip of the same height holds
// the space, so nothing below it moves.

import { useEffect, useState } from "react";
import { createConsoleTelemetry } from "../../../core/src/telemetry";
import { t } from "../lib/i18n";

const telemetry = createConsoleTelemetry();

export function SiteTicker() {
  const [items, setItems] = useState<string[] | null>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/ticker")
      .then((response) => (response.ok ? response.json() as Promise<{ items?: unknown }> : { items: [] }))
      .then((data) => {
        if (live) setItems(Array.isArray(data.items) ? data.items.filter((item): item is string => typeof item === "string") : []);
      })
      .catch((error: unknown) => {
        telemetry.addBreadcrumb("web.ticker.load", { message: error instanceof Error ? error.message : String(error) }, "warn");
        if (live) setItems([]);
      });
    return () => { live = false; };
  }, []);

  if (items !== null && items.length === 0) return null;

  const strip = (keyPrefix: string, hidden: boolean) => (
    <span className="vticker-strip" aria-hidden={hidden || undefined}>
      {(items ?? ["\u00a0"]).map((item, i) => (
        <span className="vticker-item" key={`${keyPrefix}-${i}`}>
          {item}
          {items ? <i aria-hidden="true">·</i> : null}
        </span>
      ))}
    </span>
  );

  return (
    <aside className="vticker" aria-label={t("ticker.aria", "Live board stats")} aria-busy={items === null || undefined}>
      <div className="vticker-track">
        {strip("a", false)}
        {items ? strip("b", true) : null}
      </div>
    </aside>
  );
}
