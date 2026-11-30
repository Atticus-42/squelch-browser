import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { normalizeStatistics, recordStatistic, statisticsReport } from "./shield-stats.mjs";

export function createShieldStore(filePath) {
  let state;
  try { state = normalizeStatistics(JSON.parse(readFileSync(filePath, "utf8"))); } catch { state = normalizeStatistics(); }
  let timer = null;
  let dirty = false;
  let failed = false;
  function flush() {
    clearTimeout(timer);
    timer = null;
    if (!dirty) return !failed;
    try {
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(`${filePath}.tmp`, JSON.stringify(state));
      renameSync(`${filePath}.tmp`, filePath);
      dirty = false;
      failed = false;
      return true;
    } catch {
      failed = true;
      return false;
    }
  }
  return {
    record(event, date) {
      if (!recordStatistic(state, event, date)) return;
      dirty = true;
      timer ??= setTimeout(flush, 1000).unref();
    },
    report: () => ({ ...statisticsReport(state), storageError: failed }),
    reset() { state = normalizeStatistics(); dirty = true; return flush(); },
    flush
  };
}
