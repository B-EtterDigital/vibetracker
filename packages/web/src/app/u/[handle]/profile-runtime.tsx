"use client";

// Two small page-level behaviours with no UI of their own.
//
// MotionGovernor: the one switch for every looping animation on the page. After a few seconds
// without input, or when the tab is hidden, it sets html[data-vu-motion="idle"] and the
// stylesheet pauses every animation. The next pointer move, key press, scroll or touch resumes
// them. While idle it holds no timer at all.
//
// EmbedBridge: what the page does inside C0VIBE's frame. It tells the host how tall the page is,
// so the host can size the frame and the frame never scrolls on its own, and it follows the
// host's theme. Contract (agreed with the in-app side, 2026-11-27):
//   frame -> host   { source: "vibeusage", type: "height", height: <integer px> }   target "*"
//   host  -> frame  { source: "c0vibe",    type: "theme",  theme: "dark" | "light" }
// The height carries nothing private. Theme messages are accepted from the parent window only.

import { useEffect } from "react";

const IDLE_AFTER_MS = 6000;
const CHECK_EVERY_MS = 2000;

export function MotionGovernor() {
  useEffect(() => {
    const root = document.documentElement;
    let last = performance.now();
    let timer: number | null = null;

    const goIdle = () => {
      root.dataset.vuMotion = "idle";
      if (timer !== null) { window.clearTimeout(timer); timer = null; }
    };
    const check = () => {
      timer = null;
      if (document.hidden || performance.now() - last >= IDLE_AFTER_MS) { goIdle(); return; }
      timer = window.setTimeout(check, CHECK_EVERY_MS);
    };
    const wake = () => {
      last = performance.now();
      if (document.hidden) return;
      if (root.dataset.vuMotion !== "live") root.dataset.vuMotion = "live";
      if (timer === null) timer = window.setTimeout(check, CHECK_EVERY_MS);
    };
    const onVisibility = () => { if (document.hidden) goIdle(); else wake(); };

    const events = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart", "scroll"] as const;
    for (const name of events) window.addEventListener(name, wake, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    wake();

    return () => {
      for (const name of events) window.removeEventListener(name, wake);
      document.removeEventListener("visibilitychange", onVisibility);
      if (timer !== null) window.clearTimeout(timer);
      delete root.dataset.vuMotion;
    };
  }, []);
  return null;
}

export function EmbedBridge({ fit }: { fit: boolean }) {
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.vuEmbed = fit ? "fit" : "frame";

    // Links inside the frame open a full tab instead of loading site chrome into the frame.
    const onClick = (event: MouseEvent) => {
      const target = event.target as Element | null;
      const anchor = target?.closest ? target.closest("a") : null;
      if (anchor && !anchor.target && !anchor.getAttribute("href")?.startsWith("#")) anchor.target = "_blank";
    };
    document.addEventListener("click", onClick, true);

    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent || window.parent === window) return;
      const data = event.data as { source?: unknown; type?: unknown; theme?: unknown } | null;
      if (!data || data.source !== "c0vibe" || data.type !== "theme") return;
      if (data.theme !== "dark" && data.theme !== "light") return;
      document.querySelector<HTMLElement>(".vu-root")?.setAttribute("data-vu-theme", data.theme);
    };
    window.addEventListener("message", onMessage);

    let lastHeight = 0;
    let frame = 0;
    const post = () => {
      frame = 0;
      const height = Math.ceil(root.scrollHeight);
      if (height === lastHeight || window.parent === window) return;
      lastHeight = height;
      window.parent.postMessage({ source: "vibeusage", type: "height", height }, "*");
    };
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(post); };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(root);
    if (document.body) observer?.observe(document.body);
    schedule();

    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("message", onMessage);
      observer?.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
      delete root.dataset.vuEmbed;
    };
  }, [fit]);
  return null;
}
