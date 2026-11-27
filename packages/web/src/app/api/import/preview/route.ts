// POST { input: "<viberank profile link, @handle or handle>" } -> a preview of that public
// Viberank profile. It fetches one fixed host only (www.viberank.app), stores nothing, and
// caches each handle for ten minutes so the page cannot be used to hammer Viberank.

import { NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { createConsoleTelemetry } from "../../../../../../core/src/telemetry";
import { parseViberankProfile, viberankHandleFrom, viberankProfileUrl } from "../../../../../../core/src/import/viberank.ts";
import { previewOf, type ImportPreviewAnswer } from "../../../../lib/import-preview";
import { t } from "../../../../lib/i18n";

export const runtime = "nodejs";

const telemetry = createConsoleTelemetry();
const noStore = { "cache-control": "private, no-store, max-age=0" };
const MAX_PAGE_BYTES = 4_000_000;
const FETCH_TIMEOUT_MS = 15_000;

async function fetchPage(handle: string): Promise<{ status: number; body: string }> {
  const response = await fetch(viberankProfileUrl(handle), {
    headers: { "user-agent": "VibeUsage import preview (+https://vibeusage.c0vibe.app/import)" },
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    cache: "no-store",
  });
  const body = await response.text();
  return { status: response.status, body: body.length > MAX_PAGE_BYTES ? "" : body };
}

const cachedPreview = unstable_cache(
  async (handle: string): Promise<ImportPreviewAnswer> => {
    const page = await fetchPage(handle);
    // Viberank answers 404 with a page that says so; the parser reads that page too.
    if (page.status >= 500) throw new Error(`viberank answered ${page.status}`);
    return previewOf(parseViberankProfile(page.body, handle));
  },
  ["vibeusage-import-viberank-v1"],
  { revalidate: 600 },
);

export async function POST(request: Request) {
  let input = "";
  try {
    const body = (await request.json()) as { input?: unknown };
    input = typeof body.input === "string" ? body.input : "";
  } catch (error) {
    telemetry.addBreadcrumb("import.preview.bad-body", { area: "web.import.preview", message: error instanceof Error ? error.message : String(error) }, "info");
  }
  const handle = viberankHandleFrom(input);
  if (!handle) {
    return NextResponse.json({
      ok: false,
      code: "not_this_source",
      message: t("import.viberank.badInput", "Paste a Viberank profile link like https://www.viberank.app/profile/your-handle, or just the handle."),
    } satisfies ImportPreviewAnswer, { status: 400, headers: noStore });
  }
  try {
    const answer = await cachedPreview(handle);
    return NextResponse.json(answer, { status: answer.ok ? 200 : 422, headers: noStore });
  } catch (error) {
    telemetry.captureError(error, { area: "web.import.preview.fetch", severity: "warn", source: "viberank" });
    return NextResponse.json({
      ok: false,
      code: "unreachable",
      message: t("import.viberank.unreachable", "Viberank did not answer in time. Nothing was imported. Try again in a minute."),
    } satisfies ImportPreviewAnswer, { status: 502, headers: noStore });
  }
}
