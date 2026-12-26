// Loads the saved filter lists first and refreshes them afterwards, so a slow or failing download never
// leaves pages without protection. Kept free of Electron so the order of events can be unit-tested.

// The longest any page waits for the saved lists. Past this it opens anyway.
export const HOLD_LIMIT_MS = 3000;
// A download that failed is tried again after these waits; otherwise due lists are looked for a few times a day.
export const RETRY_WAITS_MS = [60_000, 5 * 60_000, 30 * 60_000];
export const CHECK_EVERY_MS = 6 * 60 * 60_000;

//   stores: { name: filter-list store } (createFilterListStore in content-blocker.mjs)
//   wanted(): { name: boolean }, which of them the protections that are on need (async)
//   onLoaded(name, blocker): a set of lists is ready to use, from the saved copy or after a download
//   onSettled(): everything from one step has been handed over
export function createBlockerLoader({ stores, wanted, onLoaded, onSettled = () => {}, holdLimitMs = HOLD_LIMIT_MS }) {
  const names = Object.keys(stores);
  let cached = null;
  let released = false;
  let held = null;
  let queue = Promise.resolve();

  async function use(name) {
    const blocker = await stores[name].load();
    if (blocker) onLoaded(name, blocker);
  }

  // One set of lists that can't be read or parsed must not take the others down with it.
  async function each(step) {
    await Promise.all(names.map(name => step(name).catch(error => {
      console.error(`[squelch] filter lists (${name}):`, error?.message ?? error);
    })));
    await Promise.resolve().then(onSettled).catch(() => {});
  }

  async function refresh(force) {
    const needed = force ? null : await wanted();
    // Each set is swapped in as soon as its own downloads are done.
    await each(async name => {
      if ((force || needed[name]) && await stores[name].update({ force })) await use(name);
    });
  }

  // Is a list that the protections need missing or old?
  async function due() {
    const needed = await wanted();
    return (await Promise.all(names.map(name => needed[name] && stores[name].needsUpdate()))).some(Boolean);
  }

  const loader = {
    // Resolves when the saved lists are in use and any due downloads have finished. Runs one at a time.
    load({ update = false } = {}) {
      cached ??= each(use).then(() => { released = true; });
      const job = queue.then(() => cached).then(() => refresh(update));
      queue = job.catch(() => {});
      return job;
    },
    // A promise while pages should wait for the saved lists, otherwise null. Everything held shares one
    // time limit, counted from the first page, so no later page waits again.
    hold() {
      if (released || !cached) return null;
      held ??= new Promise(resolve => {
        const timer = setTimeout(resolve, holdLimitMs);
        void cached.then(() => { clearTimeout(timer); resolve(); });
      }).then(() => { released = true; });
      return held;
    },
    // Call once after the first load: keeps the lists fresh for as long as Squelch runs.
    async keepFresh({ setTimer = setTimeout, attempt = 0 } = {}) {
      const missing = await due().catch(() => false);
      const wait = missing ? RETRY_WAITS_MS[attempt] ?? CHECK_EVERY_MS : CHECK_EVERY_MS;
      setTimer(async () => {
        await loader.load().catch(() => {});
        await loader.keepFresh({ setTimer, attempt: missing ? attempt + 1 : 0 });
      }, wait).unref?.();
    }
  };
  return loader;
}
