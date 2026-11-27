#!/usr/bin/env node
// After a web deploy: prove that production serves a page a browser can actually use.
//
// The deploy guard checks that the live stamp is ours. That is not enough. On 2026-08-30 a
// deploy published the raw .next folder: the stamp matched, the guard said VERIFIED, and every
// stylesheet, script and font under /_next/static returned 404 for 89 days. The server build
// files were also publicly downloadable for that whole time.
//
// This script fetches real pages, collects every /_next/static asset they reference and requires
// each one to answer 200 with the right content type. It also requires that raw build files are
// not reachable. Any miss exits non-zero, which fails the guard's deploy step loudly.
//
//   node scripts/verify-live-assets.mjs [--origin https://vibeusage.c0vibe.app] [--attempts 8] [--delay 5]
//
// Pure decisions live in exported functions so they can be tested without a network.

const DEFAULT_ORIGIN = "https://vibeusage.c0vibe.app";
const PAGES = ["/", "/u/demo", "/u/demo/embed?embed=1&theme=light"];
// Files that exist only inside a raw .next folder. Reachable = the wrong directory was published.
const MUST_NOT_SERVE = ["/BUILD_ID", "/required-server-files.json", "/server/app/page.js", "/build-manifest.json"];

const EXPECTED_TYPE = [
  [/\.css$/, /^text\/css/],
  [/\.js$/, /javascript/],
  [/\.woff2$/, /^font\/woff2|^application\/font-woff2|^application\/octet-stream/],
];

export function collectAssets(html) {
  const found = new Set();
  for (const match of html.matchAll(/\/_next\/static\/[A-Za-z0-9._~\-\/%]+\.(?:css|js|woff2)/g)) found.add(match[0]);
  return [...found].sort();
}

export function expectedTypeFor(path) {
  return EXPECTED_TYPE.find(([ext]) => ext.test(path))?.[1] ?? null;
}

// Returns a list of plain-language problems. Empty list = healthy.
export function judge({ pages, assets, forbidden }) {
  const problems = [];
  for (const page of pages) {
    if (page.status !== 200) problems.push(`page ${page.path} answered ${page.status}, expected 200`);
    else if (page.assetCount === 0) problems.push(`page ${page.path} references no /_next/static assets at all`);
    else if (!page.hasCss) problems.push(`page ${page.path} references no stylesheet`);
  }
  for (const asset of assets) {
    const want = expectedTypeFor(asset.path);
    if (asset.status !== 200) problems.push(`asset ${asset.path} answered ${asset.status}, expected 200`);
    else if (want && !want.test(asset.contentType ?? "")) {
      problems.push(`asset ${asset.path} is served as "${asset.contentType}", not what a browser needs`);
    }
  }
  for (const file of forbidden) {
    if (file.status === 200) problems.push(`raw build file ${file.path} is publicly served: the wrong directory was published`);
  }
  return problems;
}

function parseArgs(argv) {
  const out = { origin: DEFAULT_ORIGIN, attempts: 8, delay: 5 };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--origin") out.origin = String(argv[(i += 1)]).replace(/\/$/, "");
    else if (argv[i] === "--attempts") out.attempts = Math.max(1, Number(argv[(i += 1)]) || 1);
    else if (argv[i] === "--delay") out.delay = Math.max(0, Number(argv[(i += 1)]) || 0);
  }
  return out;
}

async function head(origin, path) {
  try {
    const res = await fetch(origin + path, { cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(15_000) });
    await res.arrayBuffer();
    return { path, status: res.status, contentType: res.headers.get("content-type") };
  } catch (error) {
    return { path, status: 0, contentType: null, error: error instanceof Error ? error.message : String(error) };
  }
}

async function inspect(origin) {
  const pages = [];
  const assetPaths = new Set();
  for (const path of PAGES) {
    try {
      const res = await fetch(origin + path, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
      const html = res.status === 200 ? await res.text() : "";
      const assets = collectAssets(html);
      for (const asset of assets) assetPaths.add(asset);
      pages.push({ path, status: res.status, assetCount: assets.length, hasCss: assets.some((a) => a.endsWith(".css")) });
    } catch {
      pages.push({ path, status: 0, assetCount: 0, hasCss: false });
    }
  }
  const assets = await Promise.all([...assetPaths].map((path) => head(origin, path)));
  const forbidden = await Promise.all(MUST_NOT_SERVE.map((path) => head(origin, path)));
  return { pages, assets, forbidden };
}

async function main() {
  const { origin, attempts, delay } = parseArgs(process.argv.slice(2));
  let problems = [];
  let last = null;
  // A fresh deploy can take a few seconds to reach every edge. Retry before calling it broken.
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    last = await inspect(origin);
    problems = judge(last);
    if (problems.length === 0) break;
    if (attempt < attempts) await new Promise((resolve) => { setTimeout(resolve, delay * 1000); });
  }
  if (problems.length === 0) {
    console.log(`[verify-live-assets] OK: ${last.pages.length} pages, ${last.assets.length} assets answer 200 with the right type; no raw build file is served (${origin})`);
    return 0;
  }
  console.error(`[verify-live-assets] FAILED for ${origin}: production is serving a page a browser cannot use.`);
  for (const problem of problems.slice(0, 25)) console.error(`  - ${problem}`);
  if (problems.length > 25) console.error(`  ... and ${problems.length - 25} more`);
  console.error("  What to do: do not walk away. Check that the deploy ran with --build (the Next.js plugin must publish its own static folder, never the raw .next), then deploy again. To put the previous deploy back at once: Netlify > Deploys > the last good one > Publish deploy.");
  return 1;
}

const invokedDirectly = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (invokedDirectly) main().then((code) => process.exit(code));
