!include "LogicLib.nsh"
!include "x64.nsh"

!macro JUJU_REQUIRE_CLOSED
  ${If} $UpdateMode <> 1
  ${AndIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro RestartManager_StartSession $R0
    ${If} $R0 == ""
      Abort "无法检查 JuJu 是否仍在运行。请关闭 JuJu 后重试。"
    ${EndIf}
    !insertmacro RestartManager_RegisterFile $R0 "$INSTDIR\${MAINBINARYNAME}.exe"
    ${If} $0 = 0
      System::Call 'RSTRTMGR::RmGetList(p R0, *i .r1, *i .r2, p 0, *i .r3) i .r0'
    ${EndIf}
    StrCpy $R1 $0
    !insertmacro RestartManager_EndSession $R0
    ${If} $R1 <> 0
      Abort "请先通过 JuJu 托盘菜单正常退出，再运行安装或卸载程序。"
    ${EndIf}
  ${EndIf}
!macroend

; Fail before copying application files. juju does not install WebView2.
!macro NSIS_HOOK_PREINSTALL
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "JuJu 需要 Windows 10 1809 或更新版本的 64 位系统。"
    Abort
  ${EndIf}

  SetRegView 64
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion" "CurrentBuildNumber"
  SetRegView 32
  ${If} $0 == ""
  ${OrIf} $0 < 17763
    MessageBox MB_ICONSTOP "Windows 版本过低或无法确认系统版本。JuJu 需要 Windows 10 1809（版本 17763）或更新版本。"
    Abort
  ${EndIf}

  ; NSIS is 32-bit: HKLM's 32-bit registry view maps to WOW6432Node.
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  ReadRegStr $1 HKCU "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    ${If} $1 == ""
    ${OrIf} $1 == "0.0.0.0"
      MessageBox MB_ICONSTOP "缺少 Microsoft Edge WebView2 Runtime，JuJu 无法安装和运行。请从微软官网下载并安装该组件，然后重新运行安装程序。"
      Abort
    ${EndIf}
  ${EndIf}
  !insertmacro JUJU_REQUIRE_CLOSED
!macroend

!macro NSIS_HOOK_POSTINSTALL
  CreateShortCut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
!macroend

Var JujuClearedAppData

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro JUJU_REQUIRE_CLOSED
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    ClearErrors
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --clear-local-data-on-uninstall' $0
    ${If} ${Errors}
    ${OrIf} $0 <> 0
      Abort "无法安全清理 JuJu 本机数据。可以取消勾选清除数据后重新卸载。"
    ${EndIf}
    ; The native cleanup protects current and pending business directories.
    ; Skip the template's unconditional recursive bundle-directory cleanup.
    StrCpy $JujuClearedAppData 1
    StrCpy $DeleteAppDataCheckboxState 0
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $JujuClearedAppData = 1
    SetShellVarContext current
    DeleteRegKey HKCU "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty HKCU "${MANUKEY}"
    RMDir "$LOCALAPPDATA\juju"
  ${EndIf}
!macroend
