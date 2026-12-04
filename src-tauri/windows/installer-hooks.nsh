!include "LogicLib.nsh"
!include "x64.nsh"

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
!macroend

!macro NSIS_HOOK_POSTINSTALL
  CreateShortCut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    SetShellVarContext current
    RMDir /r "$LOCALAPPDATA\juju"
  ${EndIf}
!macroend
