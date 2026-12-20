; 作者：Lethe；创建日期：2026-12-11。
; 云舵（OpsDeck）Windows 安装脚本：
; 1. 兼容旧版 Electron updater 静默升级（/S）及用户双击图形化安装；
; 2. 安装前彻底卸载旧版 Electron OpsDeck 并清理旧快捷方式、自启项与更新缓存；
; 3. 安装全新 Rust 版云舵并在完成后自动启动。

Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

!ifndef APP_VERSION
  !define APP_VERSION "0.2.0"
!endif
!ifndef APP_EXE_PATH
  !define APP_EXE_PATH "target\release\yunduo.exe"
!endif
!ifndef APP_ENGINE_PATH
  !define APP_ENGINE_PATH "target\release\autoship-engine.exe"
!endif
!ifndef APP_ICON_PATH
  !define APP_ICON_PATH "icons\icon.ico"
!endif
!ifndef OUT_FILE
  !define OUT_FILE "target\release\bundle\nsis\OpsDeck-${APP_VERSION}-win-x64.exe"
!endif

Name "云舵 ${APP_VERSION}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\Yunduo"
InstallDirRegKey HKCU "Software\Yunduo" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma

!define MUI_ICON "${APP_ICON_PATH}"
!define MUI_UNICON "${APP_ICON_PATH}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\yunduo.exe"
!define MUI_FINISHPAGE_RUN_TEXT "立即启动云舵"

Var IsUpgrade

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  StrCpy $IsUpgrade "0"
  ; 自动更新已通过 /D 指定真实安装目录，不能再被旧注册表路径覆盖。
  ${GetOptions} $CMDLINE "/UPDATE" $0
  ${IfNot} ${Errors}
    StrCpy $IsUpgrade "1"
    SetSilent silent
    Return
  ${EndIf}
  ReadRegStr $0 HKCU "Software\Yunduo" "InstallDir"
  ${If} $0 != ""
    ${If} ${FileExists} "$0\yunduo.exe"
      StrCpy $IsUpgrade "1"
      StrCpy $INSTDIR "$0"
      ; 已安装环境下自动进入静默覆盖升级模式：跳过欢迎页与目录选择，直接覆盖原目录并重启新版。
      SetSilent silent
    ${EndIf}
  ${EndIf}
FunctionEnd

Section "云舵主程序" SecMain
  SetShellVarContext current

  ; 1. 结束可能运行中的旧版 OpsDeck、旧版云舵及本机引擎进程
  ; 不结束进程树，避免误杀旧客户端刚刚启动的安装器。
  nsExec::ExecToLog 'taskkill /F /IM OpsDeck.exe'
  nsExec::ExecToLog 'taskkill /F /IM yunduo.exe'
  nsExec::ExecToLog 'taskkill /F /IM autoship-engine.exe /T'
  Sleep 400

  ; 2. 彻底卸载旧版 Electron OpsDeck（使用 64 位原生 PowerShell 扫描 HKCU/HKLM/WOW6432Node，
  ;    兼容 electron-builder UUID 键 f95c55f4-aa28-5ae6-8ccb-06ccd1e77ba4、自定义安装路径与 /allusers 提权卸载）
  InitPluginsDir
  File "/oname=$PLUGINSDIR\uninstall-legacy.ps1" "uninstall-legacy.ps1"
  ${If} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    nsExec::ExecToLog '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\uninstall-legacy.ps1"'
  ${Else}
    nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\uninstall-legacy.ps1"'
  ${EndIf}

  ; 兜底：若用户跳过注册表直接移动过目录，检查默认路径
  ${If} ${FileExists} "$LOCALAPPDATA\Programs\OpsDeck\Uninstall OpsDeck.exe"
    nsExec::ExecToLog '"$LOCALAPPDATA\Programs\OpsDeck\Uninstall OpsDeck.exe" /currentuser /S'
    Sleep 1500
  ${EndIf}
  ${If} ${FileExists} "$PROGRAMFILES64\OpsDeck\Uninstall OpsDeck.exe"
    nsExec::ExecToLog '"$PROGRAMFILES64\OpsDeck\Uninstall OpsDeck.exe" /allusers /S'
    Sleep 1500
  ${EndIf}

  ; 3. 清理旧版程序残留、更新缓存、旧桌面/开始菜单快捷方式与旧自启项
  RMDir /r "$LOCALAPPDATA\Programs\OpsDeck"
  RMDir /r "$LOCALAPPDATA\opsdeck-desktop-updater"
  Delete "$DESKTOP\OpsDeck.lnk"
  Delete "$SMPROGRAMS\OpsDeck.lnk"
  RMDir /r "$SMPROGRAMS\OpsDeck"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "cn.opsdeck.desktop"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "OpsDeck"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\cn.opsdeck.desktop"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\f95c55f4-aa28-5ae6-8ccb-06ccd1e77ba4"

  ; 4. 安装新版 Rust 云舵与本机直连引擎 Sidecar
  SetOutPath "$INSTDIR"
  File "/oname=yunduo.exe" "${APP_EXE_PATH}"
  File "/oname=autoship-engine.exe" "${APP_ENGINE_PATH}"
  File "/oname=icon.ico" "${APP_ICON_PATH}"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  ; 5. 写入注册表与卸载信息
  WriteRegStr HKCU "Software\Yunduo" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\cn.opsdeck.rust.v1" "DisplayName" "云舵"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\cn.opsdeck.rust.v1" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\cn.opsdeck.rust.v1" "Publisher" "Lethe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\cn.opsdeck.rust.v1" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\cn.opsdeck.rust.v1" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\cn.opsdeck.rust.v1" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\cn.opsdeck.rust.v1" "NoRepair" 1
  ; 注册 Windows AppUserModelID，确保 WinRT 右下角系统通知稳定弹出
  WriteRegStr HKCU "Software\Classes\AppUserModelId\cn.opsdeck.rust.v1" "DisplayName" "云舵"
  WriteRegStr HKCU "Software\Classes\AppUserModelId\cn.opsdeck.rust.v1" "IconUri" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "Software\Classes\AppUserModelId\cn.opsdeck.rust.v1" "IconBackgroundColor" "0"
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Notifications\Settings\cn.opsdeck.rust.v1" "ShowInActionCenter" 1

  ; 6. 创建快捷方式：仅初次安装创建桌面图标，覆盖升级时不重复创建桌面图标
  ${If} $IsUpgrade != "1"
    CreateShortcut "$DESKTOP\云舵.lnk" "$INSTDIR\yunduo.exe" "" "$INSTDIR\icon.ico"
  ${EndIf}
  CreateDirectory "$SMPROGRAMS\云舵"
  CreateShortcut "$SMPROGRAMS\云舵\云舵.lnk" "$INSTDIR\yunduo.exe" "" "$INSTDIR\icon.ico"
  CreateShortcut "$SMPROGRAMS\云舵\卸载云舵.lnk" "$INSTDIR\Uninstall.exe"

  ; 覆盖升级或静默升级模式（/S）下自动拉起新版云舵
  ${If} $IsUpgrade == "1"
  ${OrIf} ${Silent}
    Exec '"$INSTDIR\yunduo.exe"'
  ${EndIf}
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  nsExec::ExecToLog 'taskkill /F /IM yunduo.exe'
  nsExec::ExecToLog 'taskkill /F /IM autoship-engine.exe /T'
  Sleep 300
  Delete "$DESKTOP\云舵.lnk"
  RMDir /r "$SMPROGRAMS\云舵"
  Delete "$INSTDIR\yunduo.exe"
  Delete "$INSTDIR\autoship-engine.exe"
  Delete "$INSTDIR\icon.ico"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "云舵"
  DeleteRegKey HKCU "Software\Yunduo"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\cn.opsdeck.rust.v1"
  DeleteRegKey HKCU "Software\Classes\AppUserModelId\cn.opsdeck.rust.v1"
SectionEnd
