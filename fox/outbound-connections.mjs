// Every network request Squelch itself makes, as opposed to the pages you open (their traffic is the
// web's business, not ours). The promise is that nothing leaves this PC without a reason the person can
// see and switch off, so this list is the single place to check that promise.
//
// It is not decoration: fox/test/outbound-connections.test.mjs reads the source and fails when a
// file that makes network calls names an https host that is missing here (or when a host listed here
// has vanished from the files it points at). Add a new request to the code, add it here in the same
// change.
//
// Fields:
//   id        short stable name
//   hosts     hard-coded hosts contacted; [] when the host comes from the person's own data (a site they
//             visited, a git remote) and is not written in the source
//   files     source files that hold those hosts (the drift test checks each host appears in one of them)
//   purpose   why Squelch talks to it
//   when      what triggers the request
//   off       how it is switched off (the setting key, as shown in Settings), or what stops it
//   defaultOn true when it happens on a fresh install with no action from the person
//   editions  "both", "private" or "public" (each edition has its own updater: the private one
//             builds from its git checkout, the public one uses GitHub releases)
//
// Left out on purpose: anything on 127.0.0.1 (never leaves the PC), page navigation and the
// subresources pages load, downloads the person starts, and the engine's own services inside Electron.

export const OUTBOUND_CONNECTIONS = Object.freeze([
  {
    id: "filter-lists",
    hosts: ["easylist.to", "ublockorigin.github.io", "secure.fanboy.co.nz"],
    files: ["content-blocker.mjs"],
    purpose: "Download the ad, tracker, cookie-banner and annoyance filter lists (plain text files; nothing is sent about you).",
    when: "At start-up when the cached copy is older than 4 days, and when you press \"Update lists now\" in Settings > Privacy. Only the lists a switched-on protection needs.",
    off: "Turn off Block ads and trackers, Hide cookie banners, the overlay blocker and the pop-up blocker (Settings > Privacy and Built-in tools); each list downloads only while a protection that uses it is on.",
    defaultOn: true,
    editions: "both"
  },
  {
    id: "translation-models",
    hosts: ["firefox.settings.services.mozilla.com", "firefox-settings-attachments.cdn.mozilla.net"],
    files: ["translation.mjs"],
    purpose: "Mozilla's list of translation languages and the language packs (about 20-60 MB each). Translation itself runs on this PC; page text is never sent.",
    when: "The language list (small, cached for 7 days) when a page in another language is seen. A language pack only when you translate a page into a language not downloaded yet.",
    off: "No switch for the cached language list; packs download only when you translate. Delete downloaded packs in Settings > Translation.",
    defaultOn: true,
    editions: "both"
  },
  {
    id: "sponsorblock",
    hosts: ["sponsor.ajay.app"],
    files: ["site-tools.mjs"],
    purpose: "Skip sponsor segments on YouTube. Only the first 4 characters of the video ID's SHA-256 are sent, with no cookies.",
    when: "When a YouTube video page loads.",
    off: "Settings > Built-in tools > Skip sponsor segments (ui.sponsorBlock).",
    defaultOn: true,
    editions: "both"
  },
  {
    id: "return-youtube-dislike",
    hosts: ["returnyoutubedislikeapi.com"],
    files: ["youtube-tools.mjs"],
    purpose: "The dislike count shown next to YouTube's dislike button. The video ID is sent, with no cookies.",
    when: "When a YouTube video page is shown (answers are cached for 30 minutes).",
    off: "Settings > Built-in tools > dislike count (ui.youtubeDislikes).",
    defaultOn: true,
    editions: "both"
  },
  {
    id: "search-suggestions",
    hosts: ["duckduckgo.com"],
    files: ["omnibox.mjs"],
    purpose: "Search phrases offered while you type in the address bar. What you type is sent to DuckDuckGo, with no cookies.",
    when: "While typing in the address bar in a normal window; never in private windows, never for keyword searches.",
    off: "Settings > Search > search suggestions (ui.searchSuggestions).",
    defaultOn: true,
    editions: "both"
  },
  {
    id: "encrypted-dns",
    hosts: ["cloudflare-dns.com", "dns.quad9.net", "dns.mullvad.net", "dns.adguard-dns.com", "dns.google", "dns.nextdns.io"],
    files: ["privacy.mjs"],
    purpose: "Look up site addresses over an encrypted connection. Only the provider you pick receives the lookups; Automatic uses encryption only when your network's own DNS supports it and contacts none of these.",
    when: "Every time a new site name needs looking up, if a provider (or a custom one) is chosen.",
    off: "Settings > Privacy > Encrypted DNS: choose \"Off\" (secureDns.mode). The default, Automatic, sends nothing to a provider that was not chosen.",
    defaultOn: false,
    editions: "both"
  },
  {
    id: "wayback",
    hosts: ["web.archive.org"],
    files: ["wayback.mjs"],
    purpose: "Offer an archived copy of a page that is gone. Squelch makes no lookup: it only builds the link.",
    when: "Only when you click \"Open an archived copy\" (a normal page visit to archive.org).",
    off: "Settings > Page extras > Archived copies (ui.waybackOffer).",
    defaultOn: false,
    editions: "both"
  },
  {
    id: "fact-check",
    hosts: ["api.anthropic.com"],
    files: ["factcheck.mjs"],
    purpose: "Fact-check an article or a video's captions with Claude. The text being checked is sent with your own API key.",
    when: "Only when you start a fact-check and have saved an API key.",
    off: "Never runs on its own; remove the API key in Settings > Fact check to disable it.",
    defaultOn: false,
    editions: "both"
  },
  {
    id: "electron-version-check",
    hosts: ["registry.npmjs.org", "api.github.com"],
    files: ["electron-updates.mjs"],
    purpose: "Look for a new Electron release (the Chromium security fixes Squelch's web engine depends on). Nothing about you is sent.",
    when: "Every 3 days, first about 2 minutes after start-up, and when you press Check now. Never in the public edition or when running from source.",
    off: "Settings > Updates > Off (updates.mode); \"Check now\" still works on request.",
    defaultOn: true,
    editions: "private"
  },
  {
    id: "update-check",
    hosts: [],
    files: ["updater.mjs"],
    purpose: "Ask the git remote (origin) of the checkout Squelch was built from whether a newer version exists, then build it locally.",
    when: "Every 6 hours, first about 2 minutes after start-up, and when you press Check now. Never in the public edition or when running from source.",
    off: "Settings > Updates > Off (updates.mode).",
    defaultOn: true,
    editions: "private"
  },
  {
    id: "release-updates",
    hosts: ["api.github.com", "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"],
    files: ["release-check.mjs", "release-update.mjs"],
    purpose: "Ask GitHub which Squelch release is the latest and, with automatic updates, download that release's signed manifest and installer (GitHub redirects the download to its file storage on githubusercontent.com). Anonymous requests: no cookies, no account, no ID; nothing about you or your browsing is sent. An installer runs only if it carries the Squelch release key's signature.",
    when: "The check: once a day, first about 2 minutes after start-up, and when you press Check for updates. The download: only after a check found a newer release, only with \"Download and install updates automatically\", and only in a Squelch set up with the installer (the ZIP edition and runs from source never download). Never in the private edition.",
    off: "Settings > Updates > \"Tell me when a new version is out\" stops the downloads; \"Don't check\" stops the daily check too (updates.mode). Check for updates still looks once on request.",
    defaultOn: true,
    editions: "public"
  },
  {
    id: "extension-updates",
    hosts: ["clients2.google.com"],
    files: ["crx.mjs", "extensions.mjs"],
    purpose: "Install extensions from the Chrome Web Store and keep them updated. The extension IDs and versions are sent.",
    when: "Installing: when you press Add. Updates: every 6 hours, only while at least one extension is installed, and when you press Update in Settings > Extensions.",
    off: "No separate switch: with no extensions installed nothing is sent. Removing the extensions stops it.",
    defaultOn: false,
    editions: "both"
  },
  {
    id: "video-tools",
    hosts: ["github.com"],
    files: ["ytdlp.mjs"],
    purpose: "Download yt-dlp and FFmpeg (checked against their published checksums) for the video downloader and for fact-checking video captions. yt-dlp then updates itself.",
    when: "Once, after you agree in a prompt the first time you use the video downloader or a video fact-check; later yt-dlp checks for its own update at most every 3 days, and only when you use those features.",
    off: "Nothing happens until you use the feature and agree; decline the prompt to keep them off.",
    defaultOn: false,
    editions: "both"
  },
  {
    id: "site-icons",
    hosts: [],
    files: ["main.mjs"],
    purpose: "Fetch the icon of a site you visited so it can be shown beside it in the Windows taskbar jump list.",
    when: "When the jump list is rebuilt, for sites shown in it that do not already have an icon.",
    off: "Settings > Built-in tools > the two Taskbar menu options (ui.jumpListFrequent, ui.jumpListClosed).",
    defaultOn: true,
    editions: "both"
  },
  {
    id: "bookmark-link-check",
    hosts: [],
    files: ["features/bookmarks-manager.mjs"],
    purpose: "Check whether your bookmarked pages still load (a HEAD request to each bookmarked site).",
    when: "Only when you press \"Check links\" in the bookmarks manager.",
    off: "Never runs on its own.",
    defaultOn: false,
    editions: "both"
  },
  {
    id: "widevine-component",
    hosts: [],
    files: ["main.mjs"],
    purpose: "Get the Widevine content decryption component so Netflix, Disney+ and Spotify can play (castLabs' Electron downloads it from Google's component servers).",
    when: "At start-up of a build made with DRM support, if the component is not installed yet or needs updating. Plain Electron builds do nothing.",
    off: "Build without DRM support (FOX_DRM unset when packaging).",
    defaultOn: true,
    editions: "both"
  }
]);

// Every hard-coded host in the list (for the drift test).
export const outboundHosts = () => new Set(OUTBOUND_CONNECTIONS.flatMap(item => item.hosts));
