# Removes Squelch Browser installed by Install-Fox.ps1. Your settings, bookmarks, history, and
# logins stay in %APPDATA%\Squelch Browser (or %APPDATA%\Fox Browser, where earlier versions kept
# them) unless you pass -RemoveData.
param([switch]$RemoveData)
$ErrorActionPreference = "Stop"

$target = Join-Path $env:LOCALAPPDATA "Programs\Squelch Browser"
$targetExe = Join-Path $target "Squelch Browser.exe"

$running = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($target, [System.StringComparison]::OrdinalIgnoreCase) }
if ($running) {
  $running | ForEach-Object { [void]$_.CloseMainWindow() }
  Start-Sleep -Seconds 3
  Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($target, [System.StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force
}

$shell = New-Object -ComObject WScript.Shell
foreach ($folder in @([Environment]::GetFolderPath("Programs"), [Environment]::GetFolderPath("Desktop"))) {
  $path = Join-Path $folder "Squelch Browser.lnk"
  if ((Test-Path -LiteralPath $path) -and $shell.CreateShortcut($path).TargetPath -ieq $targetExe) { Remove-Item -LiteralPath $path -Force }
}
Remove-Item -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\SquelchBrowser" -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\FoxBrowser" -Recurse -Force -ErrorAction SilentlyContinue

# Take Squelch back out of Windows' list of browsers (Windows keeps the person's default-browser choice).
Remove-Item -Path "HKCU:\Software\Clients\StartMenuInternet\SquelchBrowser" -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item -Path "HKCU:\Software\Classes\SquelchHTML" -Recurse -Force -ErrorAction SilentlyContinue
Remove-ItemProperty -Path "HKCU:\Software\RegisteredApplications" -Name "Squelch Browser" -ErrorAction SilentlyContinue

if ($RemoveData) {
  foreach ($name in @("Squelch Browser", "Fox Browser")) {
    $data = Join-Path $env:APPDATA $name
    if (Test-Path -LiteralPath $data) { Remove-Item -LiteralPath $data -Recurse -Force }
  }
}

# This script lives inside the install folder, so remove the folder after it exits.
if (Test-Path -LiteralPath $target) {
  Start-Process -FilePath "cmd.exe" -ArgumentList "/c timeout /t 2 /nobreak >nul & rmdir /s /q `"$target`"" -WindowStyle Hidden
}
Write-Host "Squelch Browser was uninstalled."
