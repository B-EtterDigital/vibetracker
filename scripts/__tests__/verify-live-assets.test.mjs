import assert from "node:assert/strict";
import test from "node:test";
import { collectAssets, expectedTypeFor, judge } from "../verify-live-assets.mjs";

const html = `<link rel="stylesheet" href="/_next/static/chunks/25v_rl-6zv994.css"/><script src="/_next/static/chunks/02mo8rnqpxsug.js" async></script>
<link rel="preload" href="/_next/static/media/0c89a48fa5027cee-s.p.2cyn07wtgehh0.woff2" as="font"/><script src="/_next/static/chunks/02mo8rnqpxsug.js"></script>`;

test("every stylesheet, script and font a page references is collected once", () => {
  assert.deepEqual(collectAssets(html), [
    "/_next/static/chunks/02mo8rnqpxsug.js",
    "/_next/static/chunks/25v_rl-6zv994.css",
    "/_next/static/media/0c89a48fa5027cee-s.p.2cyn07wtgehh0.woff2",
  ]);
  assert.deepEqual(collectAssets("<p>no assets</p>"), []);
});

test("a healthy deploy has no problems", () => {
  const problems = judge({
    pages: [{ path: "/", status: 200, assetCount: 3, hasCss: true }],
    assets: [
      { path: "/_next/static/chunks/a.css", status: 200, contentType: "text/css; charset=UTF-8" },
      { path: "/_next/static/chunks/a.js", status: 200, contentType: "application/javascript; charset=UTF-8" },
      { path: "/_next/static/media/a.woff2", status: 200, contentType: "font/woff2" },
    ],
    forbidden: [{ path: "/BUILD_ID", status: 404, contentType: "text/html" }],
  });
  assert.deepEqual(problems, []);
});

// The 2026-08-30 outage, exactly as measured on 2026-11-27: pages 200, every asset 404 as
// text/plain, and the raw build files answering 200.
test("the raw .next deploy of 2026-08-30 is caught", () => {
  const problems = judge({
    pages: [{ path: "/u/demo", status: 200, assetCount: 16, hasCss: true }],
    assets: [
      { path: "/_next/static/chunks/25v_rl-6zv994.css", status: 404, contentType: "text/plain; charset=utf-8" },
      { path: "/_next/static/chunks/02mo8rnqpxsug.js", status: 404, contentType: "text/plain; charset=utf-8" },
    ],
    forbidden: [
      { path: "/BUILD_ID", status: 200, contentType: "text/plain" },
      { path: "/required-server-files.json", status: 200, contentType: "application/json" },
    ],
  });
  assert.equal(problems.length, 4);
  assert.match(problems[0], /25v_rl-6zv994\.css answered 404/);
  assert.match(problems[3], /raw build file \/required-server-files\.json is publicly served/);
});

test("a page with no stylesheet, a failed page and a wrong content type are problems", () => {
  const problems = judge({
    pages: [
      { path: "/", status: 500, assetCount: 0, hasCss: false },
      { path: "/u/demo", status: 200, assetCount: 0, hasCss: false },
      { path: "/x", status: 200, assetCount: 4, hasCss: false },
    ],
    assets: [{ path: "/_next/static/chunks/a.css", status: 200, contentType: "text/html; charset=utf-8" }],
    forbidden: [],
  });
  assert.equal(problems.length, 4);
  assert.match(problems[1], /references no \/_next\/static assets/);
  assert.match(problems[2], /references no stylesheet/);
  assert.match(problems[3], /served as "text\/html/);
  assert.ok(expectedTypeFor("/a.woff2").test("font/woff2"));
  assert.equal(expectedTypeFor("/a.png"), null);
});
