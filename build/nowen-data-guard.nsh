; The previous uninstaller recursively removes its own installation directory,
; even with /KEEP_APP_DATA. customInstall runs AFTER that removal.
; Inspect the old locations in .onInit, including silent and elevated installs.
!macro nowenTreeFunction PREFIX
  Function ${PREFIX}NowenCheckTree
    Exch $0
    Push $1
    Push $2
    Push $3
    Push $4
    ClearErrors
    FindFirst $1 $2 "$0\*.*"
    IfErrors unsafe
  nextEntry:
    StrCmp $2 "" done
    StrCmp $2 "." advance
    StrCmp $2 ".." advance
    StrCmp $2 "nowen-note.db" unsafe
    StrCmp $2 "nowen-note.db-wal" unsafe
    StrCmp $2 ".jwt_secret" unsafe
    StrCmp $2 "backups" unsafe
    StrCmp $2 ".local_account_secret" unsafe
    StrCmp $2 "nowen-data-location.json" unsafe
    StrCmp $2 "backups-pre-update" unsafe
    StrCmp $2 "attachments" unsafe
    StrCmp $2 ".nowen-offline-cache" unsafe
    StrCpy $3 "$0\$2"
    StrLen $4 $3
    IntOp $4 $4 + 5
    IntCmp $4 ${NSIS_MAX_STRLEN} unsafe 0 unsafe
    System::Call 'kernel32::GetFileAttributesW(w r3) i.r4'
    StrCmp $4 -1 unsafe
    ; Do not follow junctions into other libraries or enter a directory loop.
    IntOp $2 $4 & 0x400
    StrCmp $2 0 +2
    Goto unsafe
    IntOp $2 $4 & 0x10
    StrCmp $2 0 advance
    Push $3
    Call ${PREFIX}NowenCheckTree
  advance:
    FindNext $1 $2
    Goto nextEntry
  done:
    FindClose $1
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
    ClearErrors
    Return
  unsafe:
    MessageBox MB_OK|MB_ICONSTOP "安装目录内发现本机数据，或无法安全检查目录。已停止安装或卸载。$\r$\n$0$\r$\n请先将完整数据备份并迁移到安装目录之外，核对笔记和附件，再移出遗留副本。$\r$\n$\r$\nSetup stopped to protect local files. Back up and move all libraries outside the installation folder before retrying." /SD IDOK
    SetErrorLevel 42
    Quit
  FunctionEnd
!macroend

!ifdef BUILD_UNINSTALLER
  !insertmacro nowenTreeFunction "un."
  !macro customUnInit
    Push "$INSTDIR"
    Call un.NowenCheckTree
  !macroend
!else
  !insertmacro nowenTreeFunction ""
  !macro nowenCheckPrevious ROOT
    ; Match the path resolution in electron-builder's include/installUtil.nsh.
    ReadRegStr $0 ${ROOT} "${INSTALL_REGISTRY_KEY}" "InstallLocation"
    ${If} $0 == ""
      ReadRegStr $1 ${ROOT} "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
      !ifdef UNINSTALL_REGISTRY_KEY_2
        ${If} $1 == ""
          ReadRegStr $1 ${ROOT} "${UNINSTALL_REGISTRY_KEY_2}" "UninstallString"
        ${EndIf}
      !endif
      ${If} $1 != ""
        Push $1
        Call GetInQuotes
        Pop $0
        ${If} $0 != ""
          Push $0
          Call GetFileParent
          Pop $0
        ${EndIf}
      ${EndIf}
    ${EndIf}
    ${If} $0 != ""
      System::Call 'kernel32::GetFileAttributesW(w r0) i.r1 ?e'
      Pop $2
      ; Missing paths can be stale registry entries. Access errors must stop setup.
      ${If} $1 == -1
      ${AndIf} $2 != 2
      ${AndIf} $2 != 3
        MessageBox MB_OK|MB_ICONSTOP "无法检查旧安装目录，已停止安装。Setup cannot inspect the previous installation.$\r$\n$0" /SD IDOK
        SetErrorLevel 42
        Quit
      ${EndIf}
      ${If} $1 != -1
        Push $0
        Call NowenCheckTree
      ${EndIf}
    ${EndIf}
  !macroend

  !macro customInit
    Push $0
    Push $1
    Push $2
    !insertmacro nowenCheckPrevious HKCU
    !insertmacro nowenCheckPrevious HKLM
    Pop $2
    Pop $1
    Pop $0
    ClearErrors
  !macroend
!endif
