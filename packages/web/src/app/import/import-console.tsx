"use client";

// The import console: pick a source, give it the profile link or the file, see the preview.
// A ccusage file is read in this browser and never uploaded. A Viberank link is read by our
// server from viberank.app (one fixed host) and the answer comes back here; nothing is stored.

import { useEffect, useId, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from "react";
import { parseCcusageExport } from "../../../../core/src/import/ccusage.ts";
import { previewOf, type ImportPreview, type ImportPreviewAnswer } from "../../lib/import-preview";
import { t } from "../../lib/i18n";
import { supabaseBrowser, supabaseBrowserConfigured } from "../../lib/supabase-browser";

type Source = "viberank" | "ccusage";
type State =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "failed"; message: string }
  | { kind: "ready"; preview: ImportPreview };

const SOURCE_LABEL: Record<Source, string> = {
  viberank: t("import.source.viberank", "Viberank profile"),
  ccusage: t("import.source.ccusage", "ccusage file"),
};
const PROVENANCE: Record<Source, string> = {
  viberank: t("import.provenance.viberank", "Imported from Viberank"),
  ccusage: t("import.provenance.ccusage", "Imported from a ccusage export"),
};

const usd = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: value >= 1000 ? 0 : 2 }).format(value);
const compact = (value: number) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}, ${iso.slice(0, 4)}`;

function DailyBars({ preview }: { preview: ImportPreview }) {
  const days = preview.days;
  const max = Math.max(...days.map((d) => d.usd), 0);
  const width = 720;
  const height = 120;
  const step = width / Math.max(days.length, 1);
  const bar = Math.max(1, Math.min(8, step - 1));
  const peak = days.reduce((best, d) => (d.usd > best.usd ? d : best), days[0]);
  return (
    <figure className="vimport-chart">
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img"
        aria-label={t("import.chart.aria", "Cost per day from {first} to {last}; the busiest day was {peakDay} at {peak}.", {
          first: day(preview.firstDay), last: day(preview.lastDay), peakDay: day(peak.date), peak: usd(peak.usd),
        })}>
        {days.map((d, index) => {
          const h = max > 0 ? Math.max(d.usd > 0 ? 1 : 0, (d.usd / max) * (height - 4)) : 0;
          return <rect key={d.date} x={index * step} y={height - h} width={bar} height={h} className="vimport-bar"><title>{`${day(d.date)} · ${usd(d.usd)}`}</title></rect>;
        })}
      </svg>
      <figcaption>
        <span>{day(preview.firstDay)}</span>
        <span>{t("import.chart.peak", "busiest day {peakDay}: {peak}", { peakDay: day(peak.date), peak: usd(peak.usd) })}</span>
        <span>{day(preview.lastDay)}</span>
      </figcaption>
    </figure>
  );
}

type SaveBody = { source: "viberank"; input: string } | { source: "ccusage"; text: string };
type SaveState =
  | { kind: "checking" }
  | { kind: "signed-out" }
  | { kind: "ready"; token: string }
  | { kind: "busy"; token: string }
  | { kind: "saved"; token: string; profile: string; days: number }
  | { kind: "removed"; token: string; profile: string }
  | { kind: "failed"; token: string | null; message: string };

type SaveAnswer =
  | { ok: true; action: "saved"; days: number; profile: string }
  | { ok: true; action: "removed"; profile: string }
  | { ok: false; message: string };

// Saving needs the viber's own session; the server checks the rest (whose profile it is).
function SaveBar({ body }: { body: SaveBody }) {
  const [state, setState] = useState<SaveState>({ kind: "checking" });

  useEffect(() => {
    if (!supabaseBrowserConfigured()) { setState({ kind: "signed-out" }); return; }
    let live = true;
    supabaseBrowser().auth.getSession().then(
      ({ data }) => { if (live) setState(data.session ? { kind: "ready", token: data.session.access_token } : { kind: "signed-out" }); },
      () => { if (live) setState({ kind: "signed-out" }); },
    );
    return () => { live = false; };
  }, []);

  async function send(token: string, remove: boolean) {
    setState({ kind: "busy", token });
    try {
      const response = await fetch("/api/import/save", {
        method: "POST",
        cache: "no-store",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify(remove ? { source: body.source, action: "remove" } : body),
      });
      const answer = (await response.json()) as SaveAnswer;
      if (!answer.ok) setState({ kind: "failed", token, message: answer.message });
      else if (answer.action === "saved") setState({ kind: "saved", token, profile: answer.profile, days: answer.days });
      else setState({ kind: "removed", token, profile: answer.profile });
    } catch (error) {
      setState({ kind: "failed", token, message: t("import.save.offline", "Could not reach VibeUsage ({reason}). Nothing was saved.", { reason: error instanceof Error ? error.message : "network" }) });
    }
  }

  if (state.kind === "checking") return <p className="vimport-hint">{t("import.save.checking", "Checking whether you are signed in…")}</p>;
  if (state.kind === "signed-out") {
    return <p>{t("import.save.needSignIn", "Sign in to save it to your own profile.")} <a className="vimport-link" href="/account">{t("import.save.signInLink", "Sign in")}</a></p>;
  }
  const token = state.token;
  return (
    <div className="vimport-save">
      {state.kind === "saved" ? (
        <p role="status">{t("import.save.saved", "Saved: {days} days are on your profile, marked as imported.", { days: state.days })} <a className="vimport-link" href={state.profile}>{t("import.save.viewProfile", "Open your profile")}</a></p>
      ) : state.kind === "removed" ? (
        <p role="status">{t("import.save.removed", "Removed. Your profile shows only your own uploads again.")} <a className="vimport-link" href={state.profile}>{t("import.save.viewProfile", "Open your profile")}</a></p>
      ) : null}
      {state.kind === "failed" ? <p className="vimport-error" role="alert">{state.message}</p> : null}
      <div className="vimport-actions">
        <button type="button" className="vimport-primary" disabled={!token || state.kind === "busy"} onClick={() => token && send(token, false)}>
          {state.kind === "busy" ? t("import.save.busy", "Saving…") : state.kind === "saved" ? t("import.save.again", "Save again") : t("import.save.button", "Save to my profile")}
        </button>
        {state.kind === "saved" ? (
          <button type="button" className="vimport-quiet" onClick={() => token && send(token, true)}>{t("import.save.remove", "Remove this import")}</button>
        ) : null}
      </div>
    </div>
  );
}

export function Preview({ preview, source, save }: { preview: ImportPreview; source: Source; save?: SaveBody }) {
  const topMax = preview.topModels[0]?.usd ?? 0;
  const ref = preview.ref ? ` · @${preview.ref}` : "";
  return (
    <section className="vimport-result" aria-live="polite">
      <p className="vimport-pill"><i aria-hidden="true" />{PROVENANCE[source]}{ref}</p>
      <dl className="vimport-stats">
        <div><dt>{t("import.stat.days", "Days")}</dt><dd>{preview.days.length}</dd><span>{day(preview.firstDay)} – {day(preview.lastDay)}</span></div>
        <div><dt>{t("import.stat.cost", "Cost listed")}</dt><dd>{usd(preview.listedUsd)}</dd><span>{t("import.stat.cost.note", "API-equivalent, as the source lists it")}</span></div>
        {preview.listedTokens !== null ? (
          <div><dt>{t("import.stat.tokens", "Tokens")}</dt><dd>{compact(preview.listedTokens)}</dd><span>{t("import.stat.tokens.note", "per day, as the file lists them")}</span></div>
        ) : preview.stated.tokens !== null ? (
          <div><dt>{t("import.stat.tokensLifetime", "Tokens, lifetime")}</dt><dd>{compact(preview.stated.tokens)}</dd><span>{t("import.stat.tokensLifetime.note", "stated as one total, not per day, so not imported")}</span></div>
        ) : null}
        <div><dt>{t("import.stat.models", "Days split by model")}</dt><dd>{preview.daysWithModels}</dd><span>{t("import.stat.models.note", "the rest list a total only")}</span></div>
      </dl>
      <DailyBars preview={preview} />
      {preview.topModels.length ? (
        <div className="vimport-models">
          <h2>{t("import.models.title", "Where the cost went")}</h2>
          <ol>
            {preview.topModels.map((m) => (
              <li key={m.model}>
                <span className="vimport-model">{m.model}</span>
                <span className="vimport-track" aria-hidden="true"><b style={{ width: `${topMax > 0 ? Math.max(2, (m.usd / topMax) * 100) : 0}%` }} /></span>
                <span className="vimport-amount">{usd(m.usd)}</span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      {preview.warnings.length ? (
        <ul className="vimport-warnings">{preview.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
      ) : null}
      <div className="vimport-rules">
        <h2>{t("import.rules.title", "What it would change on your profile")}</h2>
        <ul>
          <li>{t("import.rules.label", "It shows as “{label}”, never as usage your own machine measured.", { label: PROVENANCE[source] })}</li>
          <li>{t("import.rules.ops", "It adds no operations, so your place on the board stays where it is.")}</li>
          <li>{t("import.rules.dedupe", "Days your own logs already recorded are not counted twice: only what they do not cover is added.")}</li>
          <li>{t("import.rules.cost", "Cost stays hidden from visitors unless you choose to share it.")}</li>
        </ul>
      </div>
      <div className="vimport-next">
        <h2>{t("import.next.title", "Adding it to your profile")}</h2>
        {save ? <SaveBar body={save} /> : null}
        {source === "viberank" ? (
          <p className="vimport-hint">{t("import.next.viberankOwner", "Only your own Viberank profile can be saved: its handle has to be the GitHub account your VibeUsage profile is tied to.")}</p>
        ) : (
          <p className="vimport-hint">{t("import.next.ccusageCli", "From a terminal instead:")} <code>npx vibetrack import cc.json</code> <code>npx vibetrack upload</code></p>
        )}
      </div>
    </section>
  );
}

export function ImportConsole({ initialSource }: { initialSource: Source }) {
  const [source, setSource] = useState<Source>(initialSource);
  const [state, setState] = useState<State>({ kind: "idle" });
  const [link, setLink] = useState("");
  const [dragging, setDragging] = useState(false);
  const [fileText, setFileText] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const hintId = useId();

  const choose = (next: Source) => { setSource(next); setState({ kind: "idle" }); };

  async function previewLink(event: FormEvent) {
    event.preventDefault();
    if (!link.trim()) { setState({ kind: "failed", message: t("import.viberank.empty", "Paste a Viberank profile link or handle first.") }); return; }
    setState({ kind: "pending" });
    try {
      const response = await fetch("/api/import/preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: link }),
      });
      const answer = (await response.json()) as ImportPreviewAnswer;
      setState(answer.ok ? { kind: "ready", preview: answer.preview } : { kind: "failed", message: answer.message });
    } catch (error) {
      setState({ kind: "failed", message: t("import.viberank.offline", "Could not reach VibeUsage ({reason}). Nothing was imported.", { reason: error instanceof Error ? error.message : "network" }) });
    }
  }

  function readFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 8_000_000) { setState({ kind: "failed", message: t("import.ccusage.tooLarge", "That file is over 8 MB, too large for a ccusage daily export.") }); return; }
    setState({ kind: "pending" });
    file.text().then(
      (text) => {
        setFileText(text);
        const answer = previewOf(parseCcusageExport(text));
        setState(answer.ok ? { kind: "ready", preview: answer.preview } : { kind: "failed", message: answer.message });
      },
      (error: unknown) => setState({ kind: "failed", message: t("import.ccusage.unreadable", "The browser could not read that file ({reason}).", { reason: error instanceof Error ? error.message : "unknown" }) }),
    );
  }

  const onDrop = (event: DragEvent<HTMLLabelElement>) => { event.preventDefault(); setDragging(false); readFile(event.dataTransfer.files[0]); };
  const onPick = (event: ChangeEvent<HTMLInputElement>) => { readFile(event.target.files?.[0]); event.target.value = ""; };

  return (
    <div className="vimport-console">
      <div className="vimport-switch" role="tablist" aria-label={t("import.switch.aria", "Where your history is")}>
        {(["viberank", "ccusage"] as const).map((id) => (
          <button key={id} type="button" role="tab" aria-selected={source === id} onClick={() => choose(id)}>{SOURCE_LABEL[id]}</button>
        ))}
      </div>

      {source === "viberank" ? (
        <form className="vimport-form" onSubmit={previewLink}>
          <label htmlFor={inputId}>{t("import.viberank.label", "Your Viberank profile")}</label>
          <div className="vimport-row">
            <input id={inputId} type="text" inputMode="url" autoComplete="off" spellCheck={false} aria-describedby={hintId}
              placeholder="https://www.viberank.app/profile/your-handle" value={link} onChange={(e) => setLink(e.target.value)} />
            <button type="submit" disabled={state.kind === "pending"}>
              {state.kind === "pending" ? t("import.pending", "Reading…") : t("import.preview", "Preview")}
            </button>
          </div>
          <p id={hintId} className="vimport-hint">{t("import.viberank.hint", "The link, @handle or handle. We read the public page once; your handle is not stored.")}</p>
        </form>
      ) : (
        <div className="vimport-form">
          <label className="vimport-drop" data-dragging={dragging || undefined}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
            <input ref={fileRef} type="file" accept="application/json,.json" onChange={onPick} />
            <strong>{state.kind === "pending" ? t("import.pending", "Reading…") : t("import.ccusage.drop", "Drop cc.json here, or choose the file")}</strong>
            <span>{t("import.ccusage.hint", "Made with: npx ccusage daily --json > cc.json. The file is read in this browser and not uploaded.")}</span>
          </label>
        </div>
      )}

      {state.kind === "failed" ? <p className="vimport-error" role="alert">{state.message}</p> : null}
      {state.kind === "ready" ? (
        <Preview preview={state.preview} source={source}
          save={source === "viberank" ? { source, input: link } : { source, text: fileText }} />
      ) : null}
    </div>
  );
}
