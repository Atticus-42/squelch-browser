// The page "Report a problem" (Settings > Updates) opens: the project's public issue form with the Squelch
// and Windows versions filled in. Nothing is sent until the person submits it, and no page address, title
// or setting is ever put in.
const ISSUE_FORM = "https://github.com/Atticus-42/squelch-browser/issues/new";
const plain = value => (/^[\w.+-]{1,40}$/u.test(String(value ?? "")) ? String(value) : "unknown");

export function problemReportUrl({ version, windows }) {
  const body = [
    "What happened?", "", "",
    "What did you expect instead?", "", "",
    "Which site was it on? (This report is public: leave out anything private.)", "", "",
    `Squelch ${plain(version)}, Windows ${plain(windows)}`
  ].join("\n");
  return `${ISSUE_FORM}?${new URLSearchParams({ body })}`;
}
