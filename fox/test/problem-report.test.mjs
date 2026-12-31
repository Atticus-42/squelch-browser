import test from "node:test";
import assert from "node:assert/strict";

import { problemReportUrl, SUPPORT_PAGE } from "../problem-report.mjs";

test("a problem report opens the project's issue form with only the versions filled in", () => {
  const url = new URL(problemReportUrl({ version: "0.5.2", windows: "10.0.26300" }));
  assert.equal(url.origin + url.pathname, "https://github.com/Atticus-42/squelch-browser/issues/new");
  assert.deepEqual([...url.searchParams.keys()], ["body"]);
  const body = url.searchParams.get("body");
  assert.match(body, /Squelch 0\.5\.2, Windows 10\.0\.26300/u);
  assert.match(body, /What happened\?/u);
  assert.match(body, /public/iu, "the person is told that others can read it");
});

test("odd version text can't add anything else to the report", () => {
  const body = new URL(problemReportUrl({ version: "0.5.2&title=x\n# y", windows: undefined })).searchParams.get("body");
  assert.match(body, /Squelch unknown, Windows unknown/u);
});

test("the support page is the plain address, with nothing added about the person", () => {
  const url = new URL(SUPPORT_PAGE);
  assert.equal(url.origin, "https://atticus-42.github.io");
  assert.equal(url.search + url.hash, "");
});
