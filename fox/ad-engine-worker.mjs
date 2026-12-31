// Makes the saved ad engine from the lists on disk; see buildInWorker in ad-engine-store.mjs.
import { parentPort, workerData } from "node:worker_threads";

import { packBlocker } from "./ad-engine-store.mjs";
import { createFilterListStore } from "./content-blocker.mjs";

const bytes = packBlocker(await createFilterListStore({ directory: workerData.directory, bundled: workerData.bundled ?? null }).texts());
parentPort.postMessage(bytes, [bytes.buffer]);
