import { describeRecovery, readJsonRecovering, writeJsonAtomic } from "./json-recovery.mjs";


// Throws SyntaxError/TypeError for damaged content (see json-recovery.mjs); never returns a half-valid value.
function parseSettings(raw) {
  const value = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Invalid settings file");
  return value;
}

function emptySettings() {
  return {};
}

export function createSettingsStore({ filePath, safeStorage, now = Date.now }) {
  if (typeof filePath !== "string" || !filePath) throw new TypeError("A settings file path is required");
  let queue = Promise.resolve();
  let state = null;
  let inFlight = null;
  let recovery = null;

  // A damaged file is set aside and replaced by the last good backup (or defaults), so a bad
  // settings.json can never stop Squelch from opening. Only a successful read is remembered: a
  // failed one (say, a locked file) is tried again on the next call instead of failing forever.
  function read() {
    if (state) return Promise.resolve(state);
    inFlight ??= readJsonRecovering({ filePath, parse: parseSettings, empty: emptySettings, now })
      .then(result => {
        state = result.value;
        if (result.recovery) recovery = result.recovery;
        return state;
      })
      .finally(() => { inFlight = null; });
    return inFlight;
  }

  async function persist(value) {
    await writeJsonAtomic({ filePath, text: JSON.stringify(value), backup: true, parse: parseSettings });
    state = value;
  }

  function mutate(change) {
    const operation = queue.then(async () => {
      const current = structuredClone(await read());
      const next = await change(current);
      await persist(next ?? current);
      return structuredClone(next ?? current);
    });
    queue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  return {
    // The one-time notice that damaged settings were reset ({ message, movedTo, restoredFromBackup }), or null.
    takeRecovery() {
      const notice = recovery && { ...recovery, message: describeRecovery("settings", recovery) };
      recovery = null;
      return notice;
    },
    async load() {
      await queue;
      const settings = await read();
      return structuredClone(settings);
    },
    save(settings) {
      if (!settings || typeof settings !== "object" || Array.isArray(settings)) return Promise.reject(new TypeError("Settings must be an object"));
      return mutate(current => ({
        ...current,
        ...structuredClone(settings),
      }));
    },
  };
}
