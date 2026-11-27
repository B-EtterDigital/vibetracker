"use client";

// What the owner of a profile sees on top of it: a pill on each block saying who can see it, a
// bar that switches between "as visitors see it" and "everything", and a drawer with one
// three-way switch per section (Everyone / Friends with your card / No one).
//
// The stored settings live in the shared Supabase project and are only ever touched through the
// functions the C0VIBE app uses too, so the website and the app can never disagree:
//   vibetracker_viewer_pass_create(p_handle)   a 10-minute pass for the owner or a card holder
//   vibetracker_visibility_resolve(p_handle, p_pass)
//   vibetracker_visibility_get() / vibetracker_visibility_set(p_visibility)
// A visitor with no session costs nothing here: no request is made.

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createConsoleTelemetry } from "../../../../../core/src/telemetry";
import { supabaseBrowser, supabaseBrowserConfigured } from "../../../lib/supabase-browser";
import {
  AUDIENCES,
  DEFAULT_VISIBILITY,
  audienceLabel,
  audienceShort,
  cleanPass,
  completeVisibility,
  effectiveAudiences,
  parseResolution,
  sectionCopy,
  type Audience,
  type SectionKey,
  type ViewerTier,
  type VisibilityMap,
} from "../../../lib/profile-visibility";
import { t } from "../../../lib/i18n";

const telemetry = createConsoleTelemetry();
const OPEN_EVENT = "vu:visibility-open";

function report(event: string, error: unknown): void {
  telemetry.addBreadcrumb(event, {
    area: "web.profile.visibility",
    message: error instanceof Error ? error.message : String(error),
  }, "warn");
}

export function VisibilityPill({
  section,
  audience,
  interactive,
}: {
  section: SectionKey;
  audience: Audience;
  interactive: boolean;
}) {
  const label = t("visibility.pill.aria", "Visible to: {who}", { who: audienceLabel(audience) });
  if (!interactive) {
    return (
      <span className="vvis-pill" data-audience={audience} data-static="true" title={label}>
        <i aria-hidden="true" />{audienceShort(audience)}
      </span>
    );
  }
  return (
    <button
      type="button"
      className="vvis-pill"
      data-audience={audience}
      title={t("visibility.pill.title", "{label}. Click to change.", { label })}
      aria-label={t("visibility.pill.title", "{label}. Click to change.", { label })}
      onClick={() => window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: section }))}
    >
      <i aria-hidden="true" />{audienceShort(audience)}
    </button>
  );
}

type Viewer = "unknown" | "visitor" | "owner" | "friend";
type Status = { tone: "idle" | "ok" | "error"; text: string };

export function OwnerVisibility({
  handle,
  tier,
  mode,
  audiences,
}: {
  handle: string;
  // The tier this page was rendered for on the server.
  tier: ViewerTier;
  // "live" talks to the store. "demo" is the sample profile: switches work but nothing is saved.
  mode: "live" | "demo";
  audiences: VisibilityMap | null;
}) {
  const router = useRouter();
  const [viewer, setViewer] = useState<Viewer>(tier === "owner" ? "owner" : tier === "friends_card" ? "friend" : "unknown");
  const [pass, setPass] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [focusKey, setFocusKey] = useState<SectionKey | null>(null);
  const [map, setMap] = useState<VisibilityMap | null>(mode === "demo" ? audiences ?? DEFAULT_VISIBILITY : null);
  const [pending, setPending] = useState<SectionKey | null>(null);
  const [status, setStatus] = useState<Status>({ tone: "idle", text: "" });
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const returnRef = useRef<HTMLElement | null>(null);

  // Is the person looking at this page the owner, or a card holder? Only asked when a session exists.
  useEffect(() => {
    if (mode !== "live" || tier !== "everyone" || !supabaseBrowserConfigured()) return;
    let cancelled = false;
    (async () => {
      try {
        const sb = supabaseBrowser();
        const { data: sessionData } = await sb.auth.getSession();
        if (!sessionData.session) { if (!cancelled) setViewer("visitor"); return; }
        const created = await sb.rpc("vibetracker_viewer_pass_create", { p_handle: handle });
        const newPass = created.error ? null : cleanPass(created.data);
        if (created.error) report("profile.visibility.pass.unavailable", created.error.message);
        if (!newPass) { if (!cancelled) setViewer("visitor"); return; }
        const resolved = await sb.rpc("vibetracker_visibility_resolve", { p_handle: handle, p_pass: newPass });
        const parsed = resolved.error ? null : parseResolution(resolved.data);
        if (cancelled) return;
        setPass(newPass);
        setViewer(parsed?.tier === "owner" ? "owner" : parsed?.tier === "friends_card" ? "friend" : "visitor");
      } catch (error) {
        report("profile.visibility.viewer.failed", error);
        if (!cancelled) setViewer("visitor");
      }
    })();
    return () => { cancelled = true; };
  }, [handle, mode, tier]);

  const loadMap = useCallback(async () => {
    if (mode === "demo") return;
    try {
      const { data, error } = await supabaseBrowser().rpc("vibetracker_visibility_get");
      if (error) throw new Error(error.message);
      setMap(completeVisibility((data as { visibility?: unknown } | null)?.visibility));
      setStatus({ tone: "idle", text: "" });
    } catch (error) {
      report("profile.visibility.get.failed", error);
      setStatus({ tone: "error", text: t("visibility.status.loadFailed", "Your settings could not be loaded. Try again in a moment.") });
    }
  }, [mode]);

  const openDrawer = useCallback((section: SectionKey | null) => {
    returnRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setFocusKey(section);
    setOpen(true);
    if (!map) void loadMap();
  }, [loadMap, map]);

  const closeDrawer = useCallback(() => {
    setOpen(false);
    returnRef.current?.focus();
  }, []);

  useEffect(() => {
    if (viewer !== "owner") return;
    const onOpen = (event: Event) => openDrawer((event as CustomEvent<SectionKey>).detail ?? null);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, [openDrawer, viewer]);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    if (focusKey) document.getElementById(`vvis-item-${focusKey}`)?.scrollIntoView({ block: "center" });
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") closeDrawer(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeDrawer, focusKey, open]);

  const choose = async (key: SectionKey, value: Audience) => {
    if (!map || map[key] === value || pending) return;
    const before = map;
    setMap({ ...map, [key]: value });
    if (mode === "demo") {
      setStatus({ tone: "ok", text: t("visibility.status.demo", "Sample profile: this switch works, but nothing is saved.") });
      return;
    }
    setPending(key);
    setStatus({ tone: "idle", text: t("visibility.status.saving", "Saving…") });
    try {
      const { data, error } = await supabaseBrowser().rpc("vibetracker_visibility_set", { p_visibility: { [key]: value } });
      if (error) throw new Error(error.message);
      setMap(completeVisibility((data as { visibility?: unknown } | null)?.visibility ?? { ...before, [key]: value }));
      setStatus({ tone: "ok", text: t("visibility.status.saved", "Saved. Visitors see the change within a minute.") });
      if (tier === "owner") router.refresh();
    } catch (error) {
      report("profile.visibility.set.failed", error);
      setMap(before);
      setStatus({ tone: "error", text: t("visibility.status.saveFailed", "That did not save, so nothing changed. Try again.") });
    } finally {
      setPending(null);
    }
  };

  // The public page is cached and never reads a pass. The view for an owner or a card holder
  // is its own route, rendered per request.
  const go = (withPass: string | null) => {
    const base = `/u/${encodeURIComponent(handle)}`;
    if (!withPass) { window.location.assign(base); return; }
    window.location.assign(mode === "demo" ? `${base}/full?as=owner` : `${base}/full?pass=${encodeURIComponent(withPass)}`);
  };

  if (viewer === "unknown" || viewer === "visitor") return null;

  if (viewer === "friend") {
    return (
      <div className="vvis-ownerbar">
        <p>{tier === "friends_card"
          ? t("visibility.bar.friend.on", "Friends view. You are seeing what @{handle} shares with people who hold their card.", { handle })
          : t("visibility.bar.friend.off", "You hold a card from @{handle}, so there is more for you to see here.", { handle })}</p>
        {tier === "friends_card" ? null : (
          <button type="button" className="vvis-btn" onClick={() => go(pass)}>
            {t("visibility.bar.friend.show", "Show the friends view")}
          </button>
        )}
      </div>
    );
  }

  const effective = map ? effectiveAudiences(map) : null;
  return (
    <>
      <div className="vvis-ownerbar">
        <p>{tier === "owner"
          ? <><b>{t("visibility.bar.owner.all", "You are seeing everything.")}</b> {t("visibility.bar.owner.all.rest", "Each block carries a pill that says who else can see it.")}</>
          : <><b>{t("visibility.bar.owner.public", "This is your profile the way visitors see it.")}</b> {t("visibility.bar.owner.public.rest", "Hidden blocks are left out.")}</>}</p>
        {tier === "owner"
          ? <button type="button" className="vvis-btn" data-quiet="true" onClick={() => go(null)}>{t("visibility.bar.asVisitor", "View as a visitor")}</button>
          : <button type="button" className="vvis-btn" data-quiet="true" onClick={() => go(mode === "demo" ? "demo" : pass)}>{t("visibility.bar.seeAll", "See everything")}</button>}
        <button type="button" className="vvis-btn" onClick={() => openDrawer(null)}>
          {t("visibility.bar.edit", "Who sees what")}
        </button>
      </div>

      <div className="vvis-scrim" data-open={open ? "true" : undefined} onClick={closeDrawer} aria-hidden="true" />
      <aside
        className="vvis-drawer"
        data-open={open ? "true" : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby="vvis-title"
        aria-hidden={!open}
      >
        <header className="vvis-drawer-head">
          <div>
            <h2 id="vvis-title">{t("visibility.drawer.title", "Who sees what")}</h2>
            <p>{t("visibility.drawer.intro", "Pick an audience for each part of your profile. Changes save as you click.")}</p>
          </div>
          <button type="button" className="vvis-close" ref={closeRef} onClick={closeDrawer}
            aria-label={t("visibility.drawer.close", "Close")}>×</button>
        </header>
        <ul className="vvis-list">
          {sectionCopy().map((section) => {
            const value = map?.[section.key];
            const capped = Boolean(map && effective && section.key !== "profile_public" && effective[section.key] !== map[section.key]);
            return (
              <li className="vvis-item" id={`vvis-item-${section.key}`} key={section.key}
                data-master={section.key === "profile_public" ? "true" : undefined}>
                <h3>{section.label}</h3>
                <p>{section.description}</p>
                <div className="vvis-seg" role="radiogroup" aria-label={section.label}>
                  {AUDIENCES.map((audience) => (
                    <button
                      type="button"
                      role="radio"
                      key={audience}
                      data-audience={audience}
                      aria-checked={value === audience}
                      disabled={!map || pending !== null}
                      onClick={() => void choose(section.key, audience)}
                    >
                      {audienceLabel(audience)}
                    </button>
                  ))}
                </div>
                {capped && effective ? (
                  <p className="vvis-capped">
                    {t("visibility.drawer.capped", "Shown to: {who}, because Whole profile is set stricter.", { who: audienceLabel(effective[section.key]) })}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
        <p className="vvis-status" data-tone={status.tone} role="status">{status.text}</p>
      </aside>
    </>
  );
}
