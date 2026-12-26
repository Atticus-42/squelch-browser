# Releasing Squelch Browser

A release is a version tag. Pushing the tag makes GitHub Actions test, package and publish it
(`.github/workflows/release.yml`).

## 1. Bump the version

1. Pick the new version, for example `0.2.0`. A version with a dash (`0.2.0-beta.1`) is published as a
   pre-release; Squelch's update check only looks at the latest full release, so pre-releases are neither
   announced nor installed.
2. Set it in `package.json` and the lock file: `npm version 0.2.0 --no-git-tag-version`.
3. Set the same version in the download button and the line under it in `docs/index.html` (the workflow stops
   if the button offers another version).
4. Run `npm test`, then commit: `git commit -am "Release 0.2.0"`.

## 2. Tag and push

```
git tag v0.2.0
git push origin v0.2.0
```

Push `main` once the release is out (`git push origin main`): the website follows `main`, and its download
button must not point at a release that isn't there yet.

The tag must be `v` plus the version in `package.json`; the workflow stops if they differ.

## 3. What the workflow does

It runs three jobs on Windows runners with Node 24. The **build** job runs `npm ci` and `npm test`, packages
Squelch (`npm run package:fox:win32-x64`), installs Inno Setup and runs `node scripts/build-installer.mjs --zip`;
it never sees the signing key. The **try** job installs the result on a blank PC and uses it
(`scripts/try-installer.mjs`): first start, a blocked ad, a self-update from a local feed, and the uninstall.
If any check fails, nothing is published; the pictures it took are in the run's artifacts. The **publish** job takes the built files, installs no packages, signs the
update manifest with `node scripts/sign-update.mjs` (see "Update signing key" below; without the secret the
release fails) and creates the GitHub release with these assets, using the built-in `GITHUB_TOKEN`:

- `Squelch-Browser-Setup-<version>.exe` (the installer, per user, no administrator rights)
- `Squelch-Browser-<version>-win32-x64.zip` (the ZIP edition, installed with `Install Squelch Browser.cmd`)
- `SHA256SUMS.txt`
- `squelch-update.json` and `squelch-update.json.sig` (what installed copies check before updating themselves)

To build the same files on your own PC: `npm run package:fox:win32-x64`, install Inno Setup
(`winget install JRSoftware.InnoSetup`), then `node scripts/build-installer.mjs --zip`; the files land in `dist/release`.

Open the release page and check it before telling anyone: the five assets are there, and the hash of the
downloaded installer (`Get-FileHash .\Squelch-Browser-Setup-0.2.0.exe`) matches `SHA256SUMS.txt` and the
`sha256` in `squelch-update.json`.

Running copies of Squelch ask GitHub for `releases/latest` about once a day. A published release therefore
reaches everyone within about a day: copies set up with the installer download it, verify it and install it
when they are closed (unless the person chose to only be told); the ZIP edition shows a notice. There is no
staged rollout and no way to recall a release from copies that already installed it, so test the installer
before tagging. To stop a bad release spreading, delete it (or mark it as a pre-release) on GitHub: copies
that have not downloaded it yet then no longer see it. A fix must be a higher version; Squelch never
installs an older or equal one. The repository name is set in `fox/release-check.mjs` and
`fox/release-update.mjs`; change it in both if the repository ever moves.

## Update signing key

Installed copies of Squelch update themselves, so whoever can publish an update can run code on every
one of them. That is why an update is accepted only when `squelch-update.json` carries a valid Ed25519
signature from the release key. The GitHub account, the release assets and the network are not trusted:
without the private key, tampering with any of them can stop updates but cannot install anything.

- **Public key**: compiled into the app in `fox/update-key.mjs`. Not secret.
- **Private key** (PKCS8 PEM): lives in exactly two places, the repository's Actions secret
  `SQUELCH_UPDATE_SIGNING_KEY` (Settings > Secrets and variables > Actions) and one offline backup kept
  **outside every repository and every synced or shared folder**, readable by its owner only. It must
  never be committed, pasted into an issue or chat, printed in a workflow log, or stored in this
  repository in any form. GitHub cannot show a secret again once it is saved, so the offline backup is
  the only copy that can be read back: if it is lost, the key is lost.
- `scripts/sign-update.mjs` reads the key from the environment, writes the manifest and signature, and
  first checks the result against `fox/update-key.mjs` exactly as the app will. A missing or wrong
  secret fails the release instead of publishing an update nobody can install.
- Pull requests from forks do not get the secret, and only a pushed version tag runs the release
  workflow. Keep it that way: anything that can run with the secret can sign an update.
- Only the workflow's **publish** job gets the secret, and it installs no npm packages:
  `sign-update.mjs` loads nothing but Node's built-in modules and files of this repository (a test
  checks this). Keep it that way too, so no dependency's code ever runs next to the key.

To sign by hand (for example to rebuild a release on your own PC), put the key in the environment for
that one command only and never on the command line:

```
$env:SQUELCH_UPDATE_SIGNING_KEY = Get-Content -Raw <path to the offline backup>
node scripts/sign-update.mjs --dir dist/release
Remove-Item Env:SQUELCH_UPDATE_SIGNING_KEY
```

### Rotating the key

Installed copies trust only the key compiled into them, so a new key has to arrive in an update signed
by the old one:

1. Generate a new Ed25519 key pair offline. Back up the new private key the same way as the old one.
2. Put the new **public** key in `fox/update-key.mjs` and release that version **signed with the old
   private key** (the secret is unchanged for this release). For this one release the self-check in
   `sign-update.mjs` cannot pass against the new key in the source, so pass the old public key:
   `node scripts/sign-update.mjs --dir dist/release --public-key <old public key>` (a one-off change to
   the workflow step, reverted afterwards).
3. Once that release is published, replace the `SQUELCH_UPDATE_SIGNING_KEY` secret with the new private
   key. Every later release is signed with the new key.
4. Keep the old private key until practically everyone has moved past the rotation release. A copy
   older than that release still trusts only the old key and cannot verify newer releases; it keeps
   working and shows nothing worse than a failed update, and the person can install the current
   version by hand from the releases page.

If the private key is **lost** (no backup, secret unreadable), no installed copy can be updated
automatically again: publish a release with a new key and ask people to install it by hand once. If the
key is **stolen**, rotate at once while the old key still works for you too, and say so publicly: until a
copy has installed the rotation release, a thief who also controls the release downloads could sign an
update for it. Both cases are why the backup and the secret deserve real care.

### Known limits

What the signature does not protect against, on purpose or for now:

- **Malware running as the same Windows user.** The install folder (`%LOCALAPPDATA%ProgramsSquelch
  Browser`) and the profile are writable by the person's own account, so such malware could simply edit
  `Squelch Browser.exe`. The updater doesn't try to defend against it, including the short gap between
  the last hash of the staged installer and its start, and the `FOX_E2E_OUT` test overrides (a local
  feed and key, honoured only when that variable is set for Squelch's process).
- **No expiry on manifests.** Someone who takes over the GitHub account or the release downloads, but not
  the signing key, can't install anything, but can freeze updates (delete releases, serve errors) or keep
  copies on an older signed release that is still newer than what they run. Squelch never goes back to
  an older version, but it can't tell that it is being held back.
- **A silent install that fails after "Restart to update" leaves Squelch closed** with no message. Starting
  Squelch again works (the old version is still there); after two failed installs Settings says so and
  Squelch only notifies for that version.

## 4. Submit to winget

The templates in `winget/` describe the installer for the Windows Package Manager.

1. Copy the three files from `winget/` and replace the placeholders in them:
   `__VERSION__` (for example `0.2.0`), `__RELEASE_DATE__` (`yyyy-mm-dd`), `__INSTALLER_URL__` (the release's
   `Squelch-Browser-Setup-<version>.exe` link) and `__SHA256__` (that file's line in `SHA256SUMS.txt`).
   In PowerShell:
   ```
   $map = @{
     '__VERSION__'       = '0.2.0'
     '__RELEASE_DATE__'  = (Get-Date -Format yyyy-MM-dd)
     '__INSTALLER_URL__' = 'https://github.com/Atticus-42/squelch-browser/releases/download/v0.2.0/Squelch-Browser-Setup-0.2.0.exe'
     '__SHA256__'        = '<the hash from SHA256SUMS.txt>'
   }
   New-Item -ItemType Directory -Force out | Out-Null
   foreach ($file in Get-ChildItem winget\*.yaml) {
     $text = Get-Content $file -Raw
     foreach ($key in $map.Keys) { $text = $text.Replace($key, $map[$key]) }
     Set-Content "out\$($file.Name)" $text -NoNewline
   }
   ```
2. Check them: `winget validate --manifest out`.
3. Try them: `winget settings --enable LocalManifestFiles`, then `winget install --manifest out`.
4. Submit them as a pull request to [microsoft/winget-pkgs](https://github.com/microsoft/winget-pkgs), in
   `manifests/a/Atticus-42/SquelchBrowser/<version>/`. Once the first version is accepted, `wingetcreate update`
   can prepare later versions from the release's installer URL.

The package identifier `Atticus-42.SquelchBrowser` is a proposal; winget's reviewers have the final say on it.

## TODO: code signing

The installer and `Squelch Browser.exe` are not code-signed, so Windows SmartScreen or antivirus software
may warn about a download, and the installer shows "Unknown publisher". Signing is not set up yet.
Options to look into are a free signing program for open-source projects, a cloud signing service, or a
purchased code-signing certificate. Eligibility, cost and the exact steps for each still need to be checked
against their current documentation before choosing one. Whatever is chosen, the installer, the uninstaller
and `Squelch Browser.exe` should all be signed, and the build step belongs in `release.yml`
between building the installer and creating the release.
