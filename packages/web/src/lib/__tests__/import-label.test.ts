import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { importBlurb, importLabel } from "../import-label.ts";

test("imported history is named as imported, and real tools keep their own names", () => {
  assert.equal(importLabel("viberank"), "Imported from Viberank");
  assert.match(importBlurb("viberank") ?? "", /Imported, not measured here/);
  assert.equal(importLabel("codex"), null);
  assert.equal(importBlurb("claude-code"), null);
});

test("both places the profile names a provider ask the import label first", () => {
  const page = readFileSync("packages/web/src/app/u/[handle]/page.tsx", "utf8");
  const data = readFileSync("packages/web/src/app/u/[handle]/profile-useful-data.tsx", "utf8");
  assert.match(page, /return importLabel\(id\) \?\? PROVIDERS\.find/);
  assert.match(data, /return importLabel\(canonical\) \?\? AGENT_NAME\[canonical\]/);
  assert.match(data, /blurb: importBlurb\(id\) \?\?/);
});
