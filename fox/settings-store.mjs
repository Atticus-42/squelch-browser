import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";


export function createSettingsStore({ filePath, safeStorage }) {
  if (typeof filePath !== "string" || !filePath) throw new TypeError("A settings file path is required");
  let queue = Promise.resolve();
  let loaded;

  async function read() {
    if (!loaded) {
      loaded = readFile(filePath, "utf8").then(raw => {
        const value = JSON.parse(raw);
        return value;
      }).catch(error => {
        if (error.code === "ENOENT") return {};
        throw error;
      });
    }
    return loaded;
  }

  async function persist(value) {
    await mkdir(dirname(filePath), { recursive: true });
    const temporary = `${filePath}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
    await rename(temporary, filePath);
    loaded = Promise.resolve(value);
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
