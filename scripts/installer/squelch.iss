; Inno Setup script for the Squelch Browser installer (Squelch-Browser-Setup-<version>.exe).
; Build it with: node scripts/build-installer.mjs   (it passes the defines below to ISCC)
;
;   AppVersion     required   version text, from package.json
;   SourceDir      required   the packaged folder ("Squelch Browser-win32-x64")
;   OutputDir      optional   where the setup .exe goes (default: next to this script)
;   NumericVersion optional   a.b.c.d for the file's version resource
;   LicenseFile    optional   text shown before installing
;   IconFile       optional   defaults to fox\assets\squelch.ico
;   Sandbox        optional   a separate "test" identity (own AppId, folder, shortcuts and registry
;                             keys) so an installer can be tried without touching a real install
;
; Per-user, no administrator rights: files go to %LOCALAPPDATA%\Programs\Squelch Browser and every
; registry key is under HKEY_CURRENT_USER. The key list matches fox/default-browser-registry.mjs and
; scripts/installer/Install-Fox.ps1 (a test keeps the three in step). The ZIP with Install-Fox.ps1
; still works; this installer replaces such an install in place.

#ifndef AppVersion
  #error AppVersion is required, for example: ISCC /DAppVersion=0.1.0 /DSourceDir=... squelch.iss
#endif
#ifndef SourceDir
  #error SourceDir is required: the packaged "Squelch Browser-win32-x64" folder
#endif
#ifndef OutputDir
  #define OutputDir SourcePath
#endif
#ifndef IconFile
  #define IconFile SourcePath + "..\..\fox\assets\squelch.ico"
#endif

#ifdef Sandbox
  #define Suffix "Test"
  #define DisplayName "Squelch Browser (test)"
  #define FolderName "Squelch Browser Test"
  #define OutputSuffix "-test"
#else
  #define Suffix ""
  #define DisplayName "Squelch Browser"
  #define FolderName "Squelch Browser"
  #define OutputSuffix ""
#endif
#define ExeName "Squelch Browser.exe"

[Setup]
#ifdef Sandbox
AppId={{9E2C41D7-5A0B-4C7E-8F13-6B7D0A52C9E4}
#else
AppId={{50B08E36-7B7A-41F9-AC3D-CFE3E3F89D7E}
#endif
AppName={#DisplayName}
AppVersion={#AppVersion}
AppVerName={#DisplayName} {#AppVersion}
AppPublisher=Squelch Browser
AppPublisherURL=https://github.com/Atticus-42/squelch-browser
AppSupportURL=https://github.com/Atticus-42/squelch-browser/issues
AppUpdatesURL=https://github.com/Atticus-42/squelch-browser/releases
DefaultDirName={localappdata}\Programs\{#FolderName}
DisableProgramGroupPage=yes
DisableDirPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
OutputDir={#OutputDir}
OutputBaseFilename=Squelch-Browser-Setup-{#AppVersion}{#OutputSuffix}
SetupIconFile={#IconFile}
UninstallDisplayIcon={app}\{#ExeName}
UninstallDisplayName={#DisplayName}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; Never Windows' Restart Manager: it closes every program that has one of Squelch's files open, such as
; an antivirus or a backup reading them. [Code] closes Squelch, and only Squelch, and waits for the rest.
CloseApplications=no
RestartApplications=no
#ifdef NumericVersion
VersionInfoVersion={#NumericVersion}
VersionInfoProductVersion={#NumericVersion}
#endif
VersionInfoProductName={#DisplayName}
VersionInfoDescription={#DisplayName} setup
#ifdef LicenseFile
; Shown for information; the GPL asks for no acceptance, so there is no "I accept" page.
InfoBeforeFile={#LicenseFile}
#endif

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
; The ZIP edition's own installer scripts are not needed (and Uninstall-Fox.ps1 would remove the wrong thing).
Source: "{#SourceDir}\*"; DestDir: "{app}"; Excludes: "Install-Fox.ps1,Uninstall-Fox.ps1,Install Squelch Browser.cmd"; Flags: ignoreversion recursesubdirs createallsubdirs

[InstallDelete]
; The app's code is replaced as a whole, so a module an older version had can't linger (the ZIP
; installer does the same with robocopy /MIR). People's data lives in %APPDATA%, never here.
Type: filesandordirs; Name: "{app}\resources\app"
Type: files; Name: "{app}\Install-Fox.ps1"
Type: files; Name: "{app}\Uninstall-Fox.ps1"
Type: files; Name: "{app}\Install Squelch Browser.cmd"

[Icons]
Name: "{autoprograms}\{#DisplayName}"; Filename: "{app}\{#ExeName}"; WorkingDir: "{app}"; Comment: "{#DisplayName}"
Name: "{autodesktop}\{#DisplayName}"; Filename: "{app}\{#ExeName}"; WorkingDir: "{app}"; Comment: "{#DisplayName}"; Tasks: desktopicon

[Registry]
; Makes Squelch selectable under Settings > Apps > Default apps (choosing it stays the person's job).
Root: HKCU; Subkey: "Software\Clients\StartMenuInternet\SquelchBrowser{#Suffix}"; ValueType: string; ValueName: ""; ValueData: "{#DisplayName}"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Clients\StartMenuInternet\SquelchBrowser{#Suffix}\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: "{app}\{#ExeName},0"
Root: HKCU; Subkey: "Software\Clients\StartMenuInternet\SquelchBrowser{#Suffix}\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#ExeName}"""
Root: HKCU; Subkey: "Software\Clients\StartMenuInternet\SquelchBrowser{#Suffix}\Capabilities"; ValueType: string; ValueName: "ApplicationName"; ValueData: "{#DisplayName}"
Root: HKCU; Subkey: "Software\Clients\StartMenuInternet\SquelchBrowser{#Suffix}\Capabilities"; ValueType: string; ValueName: "ApplicationDescription"; ValueData: "Squelch Browser is a private web browser with built-in tracker and ad blocking."
Root: HKCU; Subkey: "Software\Clients\StartMenuInternet\SquelchBrowser{#Suffix}\Capabilities"; ValueType: string; ValueName: "ApplicationIcon"; ValueData: "{app}\{#ExeName},0"
Root: HKCU; Subkey: "Software\Clients\StartMenuInternet\SquelchBrowser{#Suffix}\Capabilities\URLAssociations"; ValueType: string; ValueName: "http"; ValueData: "SquelchHTML{#Suffix}"
Root: HKCU; Subkey: "Software\Clients\StartMenuInternet\SquelchBrowser{#Suffix}\Capabilities\URLAssociations"; ValueType: string; ValueName: "https"; ValueData: "SquelchHTML{#Suffix}"
Root: HKCU; Subkey: "Software\Clients\StartMenuInternet\SquelchBrowser{#Suffix}\Capabilities\FileAssociations"; ValueType: string; ValueName: ".htm"; ValueData: "SquelchHTML{#Suffix}"
Root: HKCU; Subkey: "Software\Clients\StartMenuInternet\SquelchBrowser{#Suffix}\Capabilities\FileAssociations"; ValueType: string; ValueName: ".html"; ValueData: "SquelchHTML{#Suffix}"
Root: HKCU; Subkey: "Software\Clients\StartMenuInternet\SquelchBrowser{#Suffix}\Capabilities\FileAssociations"; ValueType: string; ValueName: ".shtml"; ValueData: "SquelchHTML{#Suffix}"
Root: HKCU; Subkey: "Software\Clients\StartMenuInternet\SquelchBrowser{#Suffix}\Capabilities\FileAssociations"; ValueType: string; ValueName: ".xht"; ValueData: "SquelchHTML{#Suffix}"
Root: HKCU; Subkey: "Software\Clients\StartMenuInternet\SquelchBrowser{#Suffix}\Capabilities\FileAssociations"; ValueType: string; ValueName: ".xhtml"; ValueData: "SquelchHTML{#Suffix}"
Root: HKCU; Subkey: "Software\Clients\StartMenuInternet\SquelchBrowser{#Suffix}\Capabilities\FileAssociations"; ValueType: string; ValueName: ".svg"; ValueData: "SquelchHTML{#Suffix}"
Root: HKCU; Subkey: "Software\Clients\StartMenuInternet\SquelchBrowser{#Suffix}\Capabilities\FileAssociations"; ValueType: string; ValueName: ".webp"; ValueData: "SquelchHTML{#Suffix}"
Root: HKCU; Subkey: "Software\Clients\StartMenuInternet\SquelchBrowser{#Suffix}\Capabilities\FileAssociations"; ValueType: string; ValueName: ".pdf"; ValueData: "SquelchHTML{#Suffix}"
Root: HKCU; Subkey: "Software\Clients\StartMenuInternet\SquelchBrowser{#Suffix}\Capabilities\StartMenu"; ValueType: string; ValueName: "StartMenuInternet"; ValueData: "SquelchBrowser{#Suffix}"
Root: HKCU; Subkey: "Software\Classes\SquelchHTML{#Suffix}"; ValueType: string; ValueName: ""; ValueData: "Squelch HTML Document"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\SquelchHTML{#Suffix}\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: "{app}\{#ExeName},0"
Root: HKCU; Subkey: "Software\Classes\SquelchHTML{#Suffix}\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#ExeName}"" --single-argument %1"
Root: HKCU; Subkey: "Software\RegisteredApplications"; ValueType: string; ValueName: "{#DisplayName}"; ValueData: "Software\Clients\StartMenuInternet\SquelchBrowser{#Suffix}\Capabilities"; Flags: uninsdeletevalue

[Run]
Filename: "{app}\{#ExeName}"; Description: "{cm:LaunchProgram,{#DisplayName}}"; Flags: nowait postinstall skipifsilent
; Squelch's own updater (fox/release-update.mjs) installs silently. After "Restart to update" it
; passes /RELAUNCH=1 so Squelch comes back; an update installed on close stays closed.
Filename: "{app}\{#ExeName}"; Flags: nowait skipifnotsilent; Check: RelaunchRequested

[Code]
// The processes started from ExePath. WMI matches the full path, so other Chromium-based browsers (and a
// Squelch installed elsewhere) don't count. Raises an error if WMI is unavailable.
function FindSquelch(ExePath: String): Variant;
var
  Locator, Service: Variant;
  Escaped: String;
begin
  Escaped := ExePath;
  StringChangeEx(Escaped, '\', '\\', True);
  StringChangeEx(Escaped, '''', '\''', True);
  Locator := CreateOleObject('WbemScripting.SWbemLocator');
  Service := Locator.ConnectServer('.', 'root\CIMV2');
  Result := Service.ExecQuery('SELECT * FROM Win32_Process WHERE ExecutablePath = ''' + Escaped + '''');
end;

function SquelchRunning(ExePath: String): Boolean;
begin
  try
    Result := FindSquelch(ExePath).Count > 0;
  except
    Result := False;
  end;
end;

// Ask a running Squelch to quit through its normal path (--quit: saves the session, lets sync finish)
// and give it 12 s (sync holds shutdown for up to 8 s). One that still hangs after that is ended.
procedure CloseSquelch(ExePath: String);
var
  Found: Variant;
  ResultCode, Waited, I: Integer;
begin
  if not FileExists(ExePath) then Exit;
  if not SquelchRunning(ExePath) then Exit;
  Exec(ExePath, '--quit', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  // The --quit launch hands the request to the running copy and returns at once; wait for that copy to go.
  Waited := 0;
  while (Waited < 12000) and SquelchRunning(ExePath) do
  begin
    Sleep(250);
    Waited := Waited + 250;
  end;
  try
    Found := FindSquelch(ExePath);
    for I := 0 to Found.Count - 1 do
      Found.ItemIndex(I).Terminate;
  except
    Log('Could not end Squelch: ' + GetExceptionMessage);
  end;
end;

// Waits until no program has one of the programs or libraries in Folder open: a Squelch process on its
// last breath (WMI no longer shows its path by then), or an antivirus looking at the files. False if one
// is still in use after Milliseconds. The uninstaller's own file is left out, as it may be running.
function WaitUntilFree(Folder: String; Milliseconds: Integer): Boolean;
var
  Found: TFindRec;
  Stream: TFileStream;
  Busy, Name: String;
  Waited: Integer;
begin
  Waited := 0;
  repeat
    Busy := '';
    if FindFirst(Folder + '\*', Found) then
    try
      repeat
        Name := Lowercase(Found.Name);
        if (Found.Attributes and FILE_ATTRIBUTE_DIRECTORY = 0) and (Pos('unins', Name) <> 1) and
           ((ExtractFileExt(Name) = '.exe') or (ExtractFileExt(Name) = '.dll')) then
        try
          Stream := TFileStream.Create(Folder + '\' + Found.Name, fmOpenReadWrite or fmShareExclusive);
          Stream.Free;
        except
          Busy := Found.Name;
        end;
      until (Busy <> '') or not FindNext(Found);
    finally
      FindClose(Found);
    end;
    Result := Busy = '';
    if Result then Break;
    if Waited = 0 then Log('In use, waiting: ' + Busy);
    Sleep(250);
    Waited := Waited + 250;
  until Waited >= Milliseconds;
  if not Result then Log('Still in use: ' + Busy);
end;

function RelaunchRequested: Boolean;
begin
  Result := ExpandConstant('{param:RELAUNCH|0}') = '1';
end;

function InitializeSetup: Boolean;
begin
  CloseSquelch(ExpandConstant('{localappdata}\Programs\{#FolderName}\{#ExeName}'));
  Result := True;
end;

// The last step before files are replaced. Squelch may have been opened again while the wizard waited.
// Stopping here leaves the installed version whole; a silent update tries again the next time.
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  CloseSquelch(ExpandConstant('{app}\{#ExeName}'));
  if not WaitUntilFree(ExpandConstant('{app}'), 60000) then
    Result := 'Another program is using {#DisplayName}''s files. Nothing was changed. Close {#DisplayName}, wait a minute and try again.';
end;

#ifndef Sandbox
// An install made with the ZIP's Install-Fox.ps1 has its own entry under Settings > Apps. This
// installer's entry replaces it, so the list doesn't show Squelch twice.
procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    RegDeleteKeyIncludingSubkeys(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\SquelchBrowser');
    RegDeleteKeyIncludingSubkeys(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\FoxBrowser');
  end;
end;
#endif

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  // A file still in use would stay behind in the program folder.
  if CurUninstallStep = usUninstall then
  begin
    CloseSquelch(ExpandConstant('{app}\{#ExeName}'));
    WaitUntilFree(ExpandConstant('{app}'), 60000);
  end;
#ifndef Sandbox
  // Settings, bookmarks, history and logins stay unless the person says otherwise; a silent
  // uninstall (winget, scripts) never deletes them.
  if (CurUninstallStep = usPostUninstall) and not UninstallSilent then
    if MsgBox('Also delete your Squelch data (settings, bookmarks, history and saved logins)?' + #13#10 +
              'Choose No to keep it, for example to reinstall later.', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
      DelTree(ExpandConstant('{userappdata}\Squelch Browser'), True, True, True);
#endif
end;
