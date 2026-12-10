# Installs Squelch Browser for the current user: copies this folder to
# %LOCALAPPDATA%\Programs\Squelch Browser, adds Start menu (and Desktop) shortcuts, and
# registers it under Settings > Apps so it can be uninstalled. Run again to update. It also
# replaces an older install that used the previous name (program folder, shortcuts and the
# Settings > Apps entry); the person's data in %APPDATA% is left where it is.
param(
  [switch]$NoDesktopShortcut,
  [switch]$NoLaunch
)
$ErrorActionPreference = "Stop"

$source = $PSScriptRoot
$sourceExe = Join-Path $source "Squelch Browser.exe"
if (-not (Test-Path -LiteralPath $sourceExe)) {
  throw "Squelch Browser.exe was not found next to this script. Run the installer from the Squelch Browser folder."
}
$target = Join-Path $env:LOCALAPPDATA "Programs\Squelch Browser"
$targetExe = Join-Path $target "Squelch Browser.exe"
$oldTarget = Join-Path $env:LOCALAPPDATA "Programs\Fox Browser"
$oldExeName = "Fox Browser.exe"
$hadOld = Test-Path -LiteralPath $oldTarget
$isUpdate = (Test-Path -LiteralPath $targetExe) -or $hadOld
$desktopFolder = [Environment]::GetFolderPath("Desktop")
$programsFolder = [Environment]::GetFolderPath("Programs")
$desktopShortcut = Join-Path $desktopFolder "Squelch Browser.lnk"
$oldDesktopShortcut = Join-Path $desktopFolder "Fox Browser.lnk"
$oldStartMenu = Join-Path $programsFolder "Fox Browser.lnk"
$hadOldDesktop = Test-Path -LiteralPath $oldDesktopShortcut

# Close any running installed copy (new or old name) so its files can be replaced.
function Get-RunningFrom([string]$Folder) {
  $prefix = $Folder.TrimEnd('\') + '\'
  Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase) }
}
function Stop-RunningFrom([string]$Folder) {
  $running = @(Get-RunningFrom $Folder)
  if ($running.Count -gt 0) {
    Write-Host "Closing the running browser in $Folder ..."
    # Ask Squelch to quit through its normal path (saves the session, lets sync finish) with --quit,
    # then give it 12 s (sync holds shutdown for up to 8 s). Only a copy still running after that is
    # force-stopped. An old-name copy may not know --quit; it is simply force-stopped after the wait.
    $exe = $running | Where-Object { $_.Path -and [IO.Path]::GetExtension($_.Path) -ieq ".exe" -and ($_.Path -like "*Squelch Browser.exe" -or $_.Path -like "*Fox Browser.exe") } | Select-Object -First 1
    if ($exe) { try { Start-Process -FilePath $exe.Path -ArgumentList "--quit" -ErrorAction Stop } catch { Write-Warning "Could not ask the browser to quit: $($_.Exception.Message)" } }
    $deadline = (Get-Date).AddSeconds(12)
    while ((Get-Date) -lt $deadline -and @(Get-RunningFrom $Folder).Count -gt 0) { Start-Sleep -Milliseconds 250 }
    $left = @(Get-RunningFrom $Folder)
    if ($left.Count -gt 0) {
      $left | Stop-Process -Force -ErrorAction SilentlyContinue
      # A force-stop returns before Windows lets go of the program's files; wait for the exit itself.
      $left | Wait-Process -Timeout 10 -ErrorAction SilentlyContinue
    }
  }
}
Stop-RunningFrom $target
if ($hadOld) { Stop-RunningFrom $oldTarget }

if (-not [string]::Equals((Resolve-Path -LiteralPath $source).Path.TrimEnd('\'), $target, [System.StringComparison]::OrdinalIgnoreCase)) {
  Write-Host "Copying Squelch Browser to $target ..."
  New-Item -ItemType Directory -Force -Path $target | Out-Null
  & robocopy.exe $source $target /MIR /R:5 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Copying Squelch Browser failed (robocopy exit code $LASTEXITCODE)." }
}

# Remove the previous install's program folder (never the one this script is running from).
if ($hadOld -and -not [string]::Equals((Resolve-Path -LiteralPath $source).Path.TrimEnd('\'), $oldTarget.TrimEnd('\'), [System.StringComparison]::OrdinalIgnoreCase)) {
  Write-Host "Removing the previous install at $oldTarget ..."
  try { Remove-Item -LiteralPath $oldTarget -Recurse -Force -ErrorAction Stop }
  catch { Write-Warning "Could not fully remove $oldTarget : $($_.Exception.Message)" }
}

$shell = New-Object -ComObject WScript.Shell
# Remove the previous Start menu and Desktop shortcuts (only ones that open the old browser).
foreach ($old in @($oldStartMenu, $oldDesktopShortcut)) {
  if (Test-Path -LiteralPath $old) {
    $oldLinkTarget = $shell.CreateShortcut($old).TargetPath
    if ([string]::IsNullOrEmpty($oldLinkTarget) -or [IO.Path]::GetFileName($oldLinkTarget) -ieq $oldExeName) { Remove-Item -LiteralPath $old -Force -ErrorAction SilentlyContinue }
  }
}
function New-FoxShortcut([string]$Path) {
  $link = $shell.CreateShortcut($Path)
  $link.TargetPath = $targetExe
  $link.WorkingDirectory = $target
  $link.IconLocation = "$targetExe,0"
  $link.Description = "Squelch Browser"
  $link.Save()
}
$startMenu = Join-Path $programsFolder "Squelch Browser.lnk"
New-FoxShortcut $startMenu
# An update keeps the person's earlier choice: it only refreshes a Desktop shortcut that already
# exists (or replaces the old-name one that was just removed).
if ($isUpdate) {
  if ((Test-Path -LiteralPath $desktopShortcut) -or $hadOldDesktop) { New-FoxShortcut $desktopShortcut }
} elseif (-not $NoDesktopShortcut) {
  New-FoxShortcut $desktopShortcut
}
# A browser pinned to the taskbar or Start (under its old or new name) always opens the copy just
# installed, even when it was pinned from an older build in another folder. The shortcut is only
# repointed, not renamed: the taskbar remembers pins by file name, so renaming could unpin it.
$pinned = Join-Path $env:APPDATA "Microsoft\Internet Explorer\Quick Launch\User Pinned"
if (Test-Path -LiteralPath $pinned) {
  Get-ChildItem -LiteralPath $pinned -Recurse -Filter *.lnk -ErrorAction SilentlyContinue | ForEach-Object {
    $link = $shell.CreateShortcut($_.FullName)
    $linkExe = [IO.Path]::GetFileName($link.TargetPath)
    if (($linkExe -ieq "Squelch Browser.exe" -or $linkExe -ieq $oldExeName) -and $link.TargetPath -ine $targetExe) {
      Write-Host "Pointing the pinned shortcut at the new install: $($_.Name)"
      New-FoxShortcut $_.FullName
    }
  }
}

$version = "0.0.0"
$manifest = Join-Path $target "resources\app\package.json"
if (Test-Path -LiteralPath $manifest) { $version = (Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json).version }
$sizeKb = [int]((Get-ChildItem -LiteralPath $target -Recurse -File | Measure-Object -Property Length -Sum).Sum / 1KB)
$key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\SquelchBrowser"
Remove-Item -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\FoxBrowser" -Recurse -Force -ErrorAction SilentlyContinue
New-Item -Path $key -Force | Out-Null
$uninstall = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $target 'Uninstall-Fox.ps1')`""
$values = @{
  DisplayName = "Squelch Browser"; DisplayVersion = $version; Publisher = "Squelch Browser"; DisplayIcon = "$targetExe,0"
  InstallLocation = $target; UninstallString = $uninstall; QuietUninstallString = $uninstall
}
foreach ($name in $values.Keys) { Set-ItemProperty -Path $key -Name $name -Value $values[$name] }
Set-ItemProperty -Path $key -Name NoModify -Value 1 -Type DWord
Set-ItemProperty -Path $key -Name NoRepair -Value 1 -Type DWord
Set-ItemProperty -Path $key -Name EstimatedSize -Value $sizeKb -Type DWord

# Register Squelch with Windows as a web browser (current user only, no administrator rights) so it
# appears under Settings > Apps > Default apps. Choosing the default stays the person's job in
# Windows' own page; this only makes Squelch selectable. Same list as fox/default-browser-registry.mjs.
function Set-FoxRegistryValue([string]$Path, [string]$Name, [string]$Value) {
  if (-not (Test-Path -LiteralPath $Path)) { New-Item -Path $Path -Force | Out-Null }
  Set-ItemProperty -LiteralPath $Path -Name $Name -Value $Value
}
Set-FoxRegistryValue "HKCU:\Software\Clients\StartMenuInternet\SquelchBrowser" "(default)" "Squelch Browser"
Set-FoxRegistryValue "HKCU:\Software\Clients\StartMenuInternet\SquelchBrowser\DefaultIcon" "(default)" "$targetExe,0"
Set-FoxRegistryValue "HKCU:\Software\Clients\StartMenuInternet\SquelchBrowser\shell\open\command" "(default)" "`"$targetExe`""
Set-FoxRegistryValue "HKCU:\Software\Clients\StartMenuInternet\SquelchBrowser\Capabilities" "ApplicationName" "Squelch Browser"
Set-FoxRegistryValue "HKCU:\Software\Clients\StartMenuInternet\SquelchBrowser\Capabilities" "ApplicationDescription" "Squelch Browser is a private web browser with built-in tracker and ad blocking."
Set-FoxRegistryValue "HKCU:\Software\Clients\StartMenuInternet\SquelchBrowser\Capabilities" "ApplicationIcon" "$targetExe,0"
Set-FoxRegistryValue "HKCU:\Software\Clients\StartMenuInternet\SquelchBrowser\Capabilities\URLAssociations" "http" "SquelchHTML"
Set-FoxRegistryValue "HKCU:\Software\Clients\StartMenuInternet\SquelchBrowser\Capabilities\URLAssociations" "https" "SquelchHTML"
Set-FoxRegistryValue "HKCU:\Software\Clients\StartMenuInternet\SquelchBrowser\Capabilities\FileAssociations" ".htm" "SquelchHTML"
Set-FoxRegistryValue "HKCU:\Software\Clients\StartMenuInternet\SquelchBrowser\Capabilities\FileAssociations" ".html" "SquelchHTML"
Set-FoxRegistryValue "HKCU:\Software\Clients\StartMenuInternet\SquelchBrowser\Capabilities\FileAssociations" ".shtml" "SquelchHTML"
Set-FoxRegistryValue "HKCU:\Software\Clients\StartMenuInternet\SquelchBrowser\Capabilities\FileAssociations" ".xht" "SquelchHTML"
Set-FoxRegistryValue "HKCU:\Software\Clients\StartMenuInternet\SquelchBrowser\Capabilities\FileAssociations" ".xhtml" "SquelchHTML"
Set-FoxRegistryValue "HKCU:\Software\Clients\StartMenuInternet\SquelchBrowser\Capabilities\FileAssociations" ".svg" "SquelchHTML"
Set-FoxRegistryValue "HKCU:\Software\Clients\StartMenuInternet\SquelchBrowser\Capabilities\FileAssociations" ".webp" "SquelchHTML"
Set-FoxRegistryValue "HKCU:\Software\Clients\StartMenuInternet\SquelchBrowser\Capabilities\FileAssociations" ".pdf" "SquelchHTML"
Set-FoxRegistryValue "HKCU:\Software\Clients\StartMenuInternet\SquelchBrowser\Capabilities\StartMenu" "StartMenuInternet" "SquelchBrowser"
Set-FoxRegistryValue "HKCU:\Software\Classes\SquelchHTML" "(default)" "Squelch HTML Document"
Set-FoxRegistryValue "HKCU:\Software\Classes\SquelchHTML\DefaultIcon" "(default)" "$targetExe,0"
Set-FoxRegistryValue "HKCU:\Software\Classes\SquelchHTML\shell\open\command" "(default)" "`"$targetExe`" --single-argument %1"
Set-FoxRegistryValue "HKCU:\Software\RegisteredApplications" "Squelch Browser" "Software\Clients\StartMenuInternet\SquelchBrowser\Capabilities"

Write-Host ($(if ($isUpdate) { "Squelch Browser was updated to $version." } else { "Squelch Browser $version is installed. Open it from the Start menu." }))
if (-not $NoLaunch) { Start-Process -FilePath $targetExe }
