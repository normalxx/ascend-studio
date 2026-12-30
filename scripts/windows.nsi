Unicode true
RequestExecutionLevel user
; Keep the unified payload independently seekable. Solid extraction
; would buffer a second full copy of the expanded runtime in %TEMP%.
!ifdef UNIFIED
  !ifdef FAST_BUILD
    SetCompressor zlib
  !else
    SetCompressor lzma
    SetCompressorDictSize 16
  !endif
!else
  !ifdef FAST_BUILD
    SetCompressor /SOLID zlib
  !else
    SetCompressor /SOLID lzma
    SetCompressorDictSize 32
  !endif
!endif
!include "MUI2.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"
!define PRODUCT "Ascend Studio"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\AscendStudioFly"
Name "${PRODUCT} ${VER}"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\Ascend Studio"
ShowInstDetails nevershow
ShowUninstDetails nevershow
VIProductVersion "${NUMVER}"
VIAddVersionKey /LANG=1033 "ProductName" "${PRODUCT}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${VER}"
VIAddVersionKey /LANG=1033 "FileVersion" "${VER}"
VIAddVersionKey /LANG=1033 "FileDescription" "Ascend Studio Setup"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Ascend Studio contributors"
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\Ascend Studio.exe"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!insertmacro MUI_PAGE_LICENSE "${TERMS}"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "Windows x64 required." /SD IDOK
    Abort
  ${EndIf}
  SetShellVarContext current
FunctionEnd

Section "Ascend Studio"
  SetOverwrite on
  !include "${INSTALL}"
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  IfSilent registry
  CreateShortcut "$SMPROGRAMS\Ascend Studio.lnk" "$INSTDIR\Ascend Studio.exe"
  CreateShortcut "$DESKTOP\Ascend Studio.lnk" "$INSTDIR\Ascend Studio.exe"
  WriteRegDWORD HKCU "${KEY}" "Shortcuts" 1
  registry:
  ; A silent staging install must not replace a user's existing uninstall entry.
  IfSilent 0 registerProduct
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/NOREGISTER" $1
  IfErrors registerProduct installed
  registerProduct:
  WriteRegStr HKCU "${KEY}" "DisplayName" "${PRODUCT} (fly)"
  WriteRegStr HKCU "${KEY}" "Publisher" "Ascend Studio contributors"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VER}"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Ascend Studio.exe"
  WriteRegStr HKCU "${KEY}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegDWORD HKCU "${KEY}" "EstimatedSize" ${KIB}
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  installed:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
  StrCmp $0 "$INSTDIR" 0 files
  ReadRegDWORD $1 HKCU "${KEY}" "Shortcuts"
  DeleteRegKey HKCU "${KEY}"
  StrCmp $1 1 0 files
  Delete "$SMPROGRAMS\Ascend Studio.lnk"
  Delete "$DESKTOP\Ascend Studio.lnk"
  files:
  !include "${REMOVE}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
