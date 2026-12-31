# Contributing

Bug reports and small fixes are welcome.

**Reporting a bug.** Use Settings > Updates > Report a problem, or open an issue. For a site that breaks, first turn protections off for it (the shield in the address bar) and say whether that helps.

**An ad that gets through** is usually best reported to the list that should catch it: [EasyList](https://github.com/easylist/easylist) or [uBlock Origin](https://github.com/uBlockOrigin/uAssets). Squelch picks their fixes up within a few days.

**Changing the code.** You need Windows and Node.js 24 or later.

```powershell
npm ci
npm test
npm run fox
```

- Keep a change to one subject, with a test that fails without it.
- New connections to the internet need a reason, a setting that turns them off and a line in the table of connections on the website.
- Ask in an issue before starting something large.

The code here is exported from a working copy, so an accepted change may appear as a new commit that names you instead of a merge.

By contributing you agree that your work is published under GPL-3.0-only, like the rest of Squelch.
