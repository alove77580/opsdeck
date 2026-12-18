; 作者：Lethe；创建日期：2026-12-11。
; 云舵 Windows NSIS 安装钩子：
; 1. 升级覆盖安装时自动关闭正在运行的云舵或旧版进程，保留原安装目录；
; 2. 清理旧版 Electron 残留；
; 3. 静默覆盖升级（/S）完成后自动重新启动新版云舵，且不重复强制创建桌面图标。

!macro NSIS_HOOK_PREINSTALL
  ; 1. 只关闭客户端本身，不能连带结束客户端启动的更新安装器。
  nsExec::ExecToLog 'taskkill /F /IM "云舵.exe"'
  nsExec::ExecToLog 'taskkill /F /IM yunduo.exe'
  nsExec::ExecToLog 'taskkill /F /IM autoship-engine.exe /T'
  nsExec::ExecToLog 'taskkill /F /IM opsdeck-desktop.exe'
  nsExec::ExecToLog 'taskkill /F /IM OpsDeck.exe'
  Sleep 500

  ; 2. 尝试通过注册表（当前用户 & 本机）找到旧版卸载程序并静默卸载
  StrCpy $0 ""
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\cn.opsdeck.desktop" "UninstallString"
  ${If} $0 == ""
    ReadRegStr $0 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\cn.opsdeck.desktop" "UninstallString"
  ${EndIf}
  ${If} $0 == ""
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\e8b8c9d0-opsdeck" "UninstallString"
  ${EndIf}
  ${If} $0 != ""
    nsExec::ExecToLog '$0 /S'
    Sleep 800
  ${EndIf}

  ; 3. 兜底检查默认安装路径下的旧版卸载器
  ${If} ${FileExists} "$LOCALAPPDATA\Programs\OpsDeck\Uninstall OpsDeck.exe"
    nsExec::ExecToLog '"$LOCALAPPDATA\Programs\OpsDeck\Uninstall OpsDeck.exe" /S'
    Sleep 800
  ${EndIf}
  ${If} ${FileExists} "$PROGRAMFILES64\OpsDeck\Uninstall OpsDeck.exe"
    nsExec::ExecToLog '"$PROGRAMFILES64\OpsDeck\Uninstall OpsDeck.exe" /S'
    Sleep 800
  ${EndIf}

  ; 4. 清理旧版残留程序目录、更新缓存、旧快捷方式与旧开机自启项
  RMDir /r "$LOCALAPPDATA\Programs\OpsDeck"
  RMDir /r "$LOCALAPPDATA\opsdeck-desktop-updater"
  Delete "$DESKTOP\OpsDeck.lnk"
  Delete "$SMPROGRAMS\OpsDeck.lnk"
  RMDir /r "$SMPROGRAMS\OpsDeck"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "cn.opsdeck.desktop"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "OpsDeck"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\cn.opsdeck.desktop"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; 静默覆盖升级（/S）完成后自动重新启动新版云舵（实际二进制为 yunduo.exe，同时兼容旧名）
  ${If} ${Silent}
    ; 带 /R 时交给 Tauri 的安装成功回调启动，避免重复拉起两个客户端。
    ${GetOptions} $CMDLINE "/R" $0
    ${If} ${Errors}
      ${If} ${FileExists} "$INSTDIR\yunduo.exe"
        Exec '"$INSTDIR\yunduo.exe"'
      ${ElseIf} ${FileExists} "$INSTDIR\云舵.exe"
        Exec '"$INSTDIR\云舵.exe"'
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend
