// Automatic updates: background checks and builds, a quiet "update ready" dot on the menu button,
// "Restart to update" in the menu, and installing on close. See ../updater.mjs.
// The public edition has no git checkout to update from; it uses release-updates-ui.mjs instead.
export { registerUpdates, restartToUpdate, startUpdates, updateSummary } from "./release-updates-ui.mjs";
