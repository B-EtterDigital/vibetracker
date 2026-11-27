"use client";

// The section deck: one row of tabs under the top band, one section open at a time. The page
// stays short at first glance and each tab rewards a click. Every panel is rendered on the
// server and handed in; this component only decides which one is shown. The open tab is kept in
// the URL hash, so a link to "#media" opens the media tab.

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { t } from "../../../lib/i18n";

export interface DeckTab {
  id: string;
  label: string;
  count?: string;
  lede?: ReactNode;
  node: ReactNode;
}

export function ProfileDeck({ tabs }: { tabs: DeckTab[] }) {
  const [active, setActive] = useState(tabs[0]?.id ?? "");
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    const fromHash = () => {
      const id = window.location.hash.replace(/^#/, "");
      if (id && tabs.some((tab) => tab.id === id)) setActive(id);
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, [tabs]);

  if (!tabs.length) return null;
  const current = tabs.some((tab) => tab.id === active) ? active : tabs[0].id;

  const open = (id: string) => {
    setActive(id);
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#${id}`);
  };

  const onKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = tabs.length - 1;
    const next = event.key === "ArrowRight" ? (index === last ? 0 : index + 1)
      : event.key === "ArrowLeft" ? (index === 0 ? last : index - 1)
        : event.key === "Home" ? 0
          : event.key === "End" ? last : -1;
    if (next < 0) return;
    event.preventDefault();
    open(tabs[next].id);
    refs.current[next]?.focus();
  };

  return (
    <div className="vdeck">
      <div className="vdeck-bar" role="tablist" aria-label={t("profile.deck.aria", "Profile sections")}>
        {tabs.map((tab, i) => (
          <button
            type="button"
            role="tab"
            key={tab.id}
            id={`vdeck-tab-${tab.id}`}
            ref={(el) => { refs.current[i] = el; }}
            className="vdeck-tab"
            aria-selected={tab.id === current}
            aria-controls={`vdeck-panel-${tab.id}`}
            tabIndex={tab.id === current ? 0 : -1}
            onClick={() => open(tab.id)}
            onKeyDown={(event) => onKey(event, i)}
          >
            {tab.label}
            {tab.count ? <small>{tab.count}</small> : null}
          </button>
        ))}
      </div>
      {tabs.map((tab) => (
        <div
          className="vdeck-panel"
          role="tabpanel"
          key={tab.id}
          id={`vdeck-panel-${tab.id}`}
          aria-labelledby={`vdeck-tab-${tab.id}`}
          hidden={tab.id !== current}
        >
          {tab.lede ? <p className="vdeck-lede">{tab.lede}</p> : null}
          {tab.node}
        </div>
      ))}
    </div>
  );
}
