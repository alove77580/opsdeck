; 作者：Lethe；创建日期：2026-12-11。
; 云舵 Windows NSIS 安装钩子：
; 1. 升级覆盖安装时自动关闭正在运行的云舵与本机引擎进程，保留原安装目录；
; 2. 静默覆盖升级（/S）完成后自动重新启动新版云舵，且不重复强制创建桌面图标。

!macro NSIS_HOOK_PREINSTALL
  ; 只关闭客户端本身，不能连带结束客户端启动的更新安装器。
  nsExec::ExecToLog 'taskkill /F /IM "云舵.exe"'
  nsExec::ExecToLog 'taskkill /F /IM yunduo.exe'
  nsExec::ExecToLog 'taskkill /F /IM autoship-engine.exe /T'
  Sleep 500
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
