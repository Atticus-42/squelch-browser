# Releasing Squelch Browser

A release is a version tag. Pushing the tag makes GitHub Actions test, package and publish it
(`.github/workflows/release.yml`).

## 1. Bump the version

1. Pick the new version, for example `0.2.0`. A version with a dash (`0.2.0-beta.1`) is published as a
   pre-release; Squelch's update notice only looks at the latest full release, so pre-releases are not announced.
2. Set it in `package.json` and the lock file: `npm version 0.2.0 --no-git-tag-version`.
3. Run `npm test`, then commit: `git commit -am "Release 0.2.0"`.

## 2. Tag and push

```
git tag v0.2.0
git push origin main v0.2.0
```

The tag must be `v` plus the version in `package.json`; the workflow stops if they differ.

## 3. What the workflow does

On a Windows runner with Node 24 it runs `npm ci` and `npm test`, packages Squelch
(`npm run package:fox:win32-x64`), installs Inno Setup, and runs `node scripts/build-installer.mjs --zip`.
It then creates the GitHub release with these assets, using the built-in `GITHUB_TOKEN`:

- `Squelch-Browser-Setup-<version>.exe` (the installer, per user, no administrator rights)
- `Squelch-Browser-<version>-win32-x64.zip` (the ZIP edition, installed with `Install Squelch Browser.cmd`)
- `SHA256SUMS.txt`

To build the same files on your own PC: `npm run package:fox:win32-x64`, install Inno Setup
(`winget install JRSoftware.InnoSetup`), then `node scripts/build-installer.mjs --zip`; the files land in `dist/release`.

Open the release page and check it before telling anyone: the three assets are there, and the hash of the
downloaded installer (`Get-FileHash .\Squelch-Browser-Setup-0.2.0.exe`) matches `SHA256SUMS.txt`.

Running copies of Squelch ask GitHub for `releases/latest` about once a day, so a published release is
announced to everyone using the update notice. The repository name is set in `fox/release-check.mjs`; change it there
if the repository ever moves.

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
