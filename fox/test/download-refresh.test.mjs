import test from "node:test";
import assert from "node:assert/strict";

import { comparableName, isExpiredLink, matchesRefresh, REFRESH_WINDOW_MS, statusFromMessage } from "../download-refresh.mjs";

test("a refused or gone link has expired; a 404 only once the download had started", () => {
  assert.equal(isExpiredLink({ httpStatus: 403 }), true);
  assert.equal(isExpiredLink({ httpStatus: 410, received: 0 }), true);
  assert.equal(isExpiredLink({ httpStatus: 404, received: 0 }), false);
  assert.equal(isExpiredLink({ httpStatus: 404, received: 1 }), true);
  for (const httpStatus of [null, 200, 401, 429, 500, 503]) assert.equal(isExpiredLink({ httpStatus, received: 5000 }), false, String(httpStatus));
  assert.equal(isExpiredLink(), false);
});

test("the status can be read back from an error message", () => {
  assert.equal(statusFromMessage("Server answered 403"), 403);
  assert.equal(statusFromMessage("Connection stalled"), null);
  assert.equal(statusFromMessage(undefined), null);
});

test("names compare without case or a copy number", () => {
  assert.equal(comparableName("Movie (2).MP4"), "movie.mp4");
  assert.equal(comparableName("Movie.mp4"), "movie.mp4");
  assert.equal(comparableName("Report (final).pdf"), "report (final).pdf");
});

test("the catcher matches the same file name or the same known size, within five minutes", () => {
  const now = 1_000_000;
  const waiting = { names: ["setup.exe", "setup (1).exe"], total: 5000, until: now + REFRESH_WINDOW_MS };
  assert.equal(REFRESH_WINDOW_MS, 5 * 60 * 1000);
  assert.equal(matchesRefresh(waiting, { fileName: "Setup.exe", total: -1 }, now), true, "same name, size unknown");
  assert.equal(matchesRefresh(waiting, { fileName: "other.bin", total: 5000 }, now), true, "same size");
  assert.equal(matchesRefresh(waiting, { fileName: "other.bin", total: 5001 }, now), false);
  assert.equal(matchesRefresh(waiting, { fileName: "other.bin", total: -1 }, now), false, "unknown size never matches by size");
  assert.equal(matchesRefresh({ ...waiting, total: -1 }, { fileName: "other.bin", total: -1 }, now), false);
  assert.equal(matchesRefresh(waiting, { fileName: "setup.exe" }, waiting.until), false, "time is up");
  assert.equal(matchesRefresh(waiting, { fileName: "setup.exe" }, waiting.until + 1), false);
  assert.equal(matchesRefresh(null, { fileName: "setup.exe" }, now), false);
});
