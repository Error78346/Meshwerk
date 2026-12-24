; Meshwerk installer (Inno Setup)
; Built by tools/installer.js, which passes /DAppVersion=x.y.z

#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif
#define AppName "Meshwerk"
#define AppExe "Meshwerk.exe"
#define AppPublisher "Error78346"
#define AppURL "https://github.com/Error78346/Meshwerk"

[Setup]
AppId={{6B2C3E7A-4F1D-4B8E-9C3A-F0D3E5A7B913}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
AppPublisherURL={#AppURL}
AppSupportURL={#AppURL}/issues
AppUpdatesURL={#AppURL}/releases
DefaultDirName={autopf}\{#AppName}
; same AppId as the old "Forge3D" builds, so this upgrades them in place; but move to the new folder
UsePreviousAppDir=no
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
; default: install for all users (Program Files); the first page still offers "only for me"
PrivilegesRequired=admin
PrivilegesRequiredOverridesAllowed=dialog
OutputDir=..\release
OutputBaseFilename=Meshwerk-Setup-{#AppVersion}
SetupIconFile=..\build\icon.ico
UninstallDisplayIcon={app}\{#AppExe}
Compression=lzma2/ultra64
SolidCompression=yes
LZMAUseSeparateProcess=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=force
RestartApplications=no
ChangesAssociations=yes
#ifdef SIGN
; signed with the local Meshwerk certificate (tools/installer.js passes /DSIGN and the sign command)
SignTool=meshwerk
SignedUninstaller=yes
#endif

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "openwith"; Description: "Add Meshwerk to ""Open with"" for 3MF, STL and OBJ files"; GroupDescription: "File types:"

[InstallDelete]
; 1.0.0 shipped the app as resources\app.asar; Electron would keep loading it over the new folder
Type: files; Name: "{app}\resources\app.asar"
Type: filesandordirs; Name: "{app}\resources\app"
; the app used to be called Forge3D: remove its old folder and shortcuts
Type: filesandordirs; Name: "{autopf}\Forge3D"
Type: files; Name: "{autoprograms}\Forge3D.lnk"
Type: files; Name: "{autodesktop}\Forge3D.lnk"

[Files]
Source: "..\out\Meshwerk-win32-x64\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#AppExe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Registry]
; clean up "Open with" entries left by the old Forge3D name
Root: HKA; Subkey: "Software\Classes\Applications\Forge3D.exe"; Flags: deletekey
Root: HKA; Subkey: "Software\Classes\Forge3D.Model"; Flags: deletekey
Root: HKA; Subkey: "Software\Classes\.3mf\OpenWithProgids"; ValueName: "Forge3D.Model"; Flags: deletevalue
Root: HKA; Subkey: "Software\Classes\.stl\OpenWithProgids"; ValueName: "Forge3D.Model"; Flags: deletevalue
Root: HKA; Subkey: "Software\Classes\.obj\OpenWithProgids"; ValueName: "Forge3D.Model"; Flags: deletevalue
; .msh is Meshwerk's own project file: double-clicking one opens it
Root: HKA; Subkey: "Software\Classes\.msh"; ValueType: string; ValueName: ""; ValueData: "Meshwerk.Project"; Flags: uninsdeletevalue
Root: HKA; Subkey: "Software\Classes\Meshwerk.Project"; ValueType: string; ValueData: "Meshwerk project"; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Classes\Meshwerk.Project\DefaultIcon"; ValueType: string; ValueData: "{app}\{#AppExe},0"
Root: HKA; Subkey: "Software\Classes\Meshwerk.Project\shell\open\command"; ValueType: string; ValueData: """{app}\{#AppExe}"" ""%1"""

; "Open with" entries only - never takes over the default app for these files
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}"; ValueType: string; ValueName: "FriendlyAppName"; ValueData: "{#AppName}"; Flags: uninsdeletekey; Tasks: openwith
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}\shell\open\command"; ValueType: string; ValueData: """{app}\{#AppExe}"" ""%1"""; Tasks: openwith
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}\SupportedTypes"; ValueType: string; ValueName: ".3mf"; ValueData: ""; Tasks: openwith
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}\SupportedTypes"; ValueType: string; ValueName: ".stl"; ValueData: ""; Tasks: openwith
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}\SupportedTypes"; ValueType: string; ValueName: ".obj"; ValueData: ""; Tasks: openwith
Root: HKA; Subkey: "Software\Classes\.3mf\OpenWithProgids"; ValueType: string; ValueName: "Meshwerk.Model"; ValueData: ""; Flags: uninsdeletevalue; Tasks: openwith
Root: HKA; Subkey: "Software\Classes\.stl\OpenWithProgids"; ValueType: string; ValueName: "Meshwerk.Model"; ValueData: ""; Flags: uninsdeletevalue; Tasks: openwith
Root: HKA; Subkey: "Software\Classes\.obj\OpenWithProgids"; ValueType: string; ValueName: "Meshwerk.Model"; ValueData: ""; Flags: uninsdeletevalue; Tasks: openwith
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}\SupportedTypes"; ValueType: string; ValueName: ".glb"; ValueData: ""; Tasks: openwith
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}\SupportedTypes"; ValueType: string; ValueName: ".gltf"; ValueData: ""; Tasks: openwith
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}\SupportedTypes"; ValueType: string; ValueName: ".ply"; ValueData: ""; Tasks: openwith
Root: HKA; Subkey: "Software\Classes\.glb\OpenWithProgids"; ValueType: string; ValueName: "Meshwerk.Model"; ValueData: ""; Flags: uninsdeletevalue; Tasks: openwith
Root: HKA; Subkey: "Software\Classes\.gltf\OpenWithProgids"; ValueType: string; ValueName: "Meshwerk.Model"; ValueData: ""; Flags: uninsdeletevalue; Tasks: openwith
Root: HKA; Subkey: "Software\Classes\.ply\OpenWithProgids"; ValueType: string; ValueName: "Meshwerk.Model"; ValueData: ""; Flags: uninsdeletevalue; Tasks: openwith
Root: HKA; Subkey: "Software\Classes\Meshwerk.Model"; ValueType: string; ValueData: "3D model"; Flags: uninsdeletekey; Tasks: openwith
Root: HKA; Subkey: "Software\Classes\Meshwerk.Model\DefaultIcon"; ValueType: string; ValueData: "{app}\{#AppExe},0"; Tasks: openwith
Root: HKA; Subkey: "Software\Classes\Meshwerk.Model\shell\open\command"; ValueType: string; ValueData: """{app}\{#AppExe}"" ""%1"""; Tasks: openwith

[Run]
; runasoriginaluser: start Meshwerk as the signed-in user, not as admin (setup itself runs elevated
; for an all-users install, and an elevated Meshwerk can't start its page process: blank window)
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent runasoriginaluser
; after a silent update from inside the app, start it again
Filename: "{app}\{#AppExe}"; Flags: nowait runasoriginaluser; Check: WizardSilent
