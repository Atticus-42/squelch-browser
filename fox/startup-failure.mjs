// What happens when Squelch fails while starting: a windowless process would keep the
// single-instance lock and make every later launch silently do nothing. Instead, say what happened,
// offer the profile folder (where the person can look at or move data files), and exit.
export function createStartupFailureHandler({ dialog, shell, app, profileDir, log = console.error }) {
  return async function onStartupFailure(error) {
    const text = String(error?.stack ?? error?.message ?? error).split("\n").slice(0, 6).join("\n");
    log("Squelch couldn't start:", error);
    let choice = 1;
    try {
      ({ response: choice } = await dialog.showMessageBox({
        type: "error",
        title: "Squelch couldn't start",
        message: "Squelch couldn't start.",
        detail: `Your data has not been deleted. Try starting Squelch again. If it keeps happening, open the profile folder to check your data files.\n\nDetails:\n${text}`,
        buttons: ["Open profile folder", "Quit"],
        defaultId: 1,
        cancelId: 1,
        noLink: true
      }));
      if (choice === 0) await shell.openPath(profileDir);
    } catch (dialogError) {
      log("Squelch couldn't show its startup error:", dialogError);
    }
    // exit(), not quit(): quit() runs the before-quit handler, which assumes a fully started app.
    // Exiting ends the process, which releases the single-instance lock.
    app.exit(1);
  };
}
