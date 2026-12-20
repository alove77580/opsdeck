# 作者：Lethe；创建日期：2026-12-11。
# 由新版云舵安装程序调用（64 位原生 PowerShell），彻底卸载旧版 Electron OpsDeck。
$ErrorActionPreference = 'SilentlyContinue'

$roots = @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
)

$legacyKeys = @('f95c55f4-aa28-5ae6-8ccb-06ccd1e77ba4', 'cn.opsdeck.desktop')
$items = Get-ItemProperty $roots | Where-Object {
    ($legacyKeys -contains $_.PSChildName) -or ($_.DisplayName -like 'OpsDeck*')
}

foreach ($item in $items) {
    $raw = if ($item.QuietUninstallString) { [string]$item.QuietUninstallString } else { [string]$item.UninstallString }
    if ([string]::IsNullOrWhiteSpace($raw)) { continue }

    $exe = $null
    if ($raw -match '^"([^"]+)"') {
        $exe = $Matches[1]
    } else {
        $exe = ($raw -split '\s+')[0]
    }
    if ([string]::IsNullOrWhiteSpace($exe) -or -not (Test-Path -LiteralPath $exe)) { continue }

    $isMachine = ($item.PSPath -like '*HKEY_LOCAL_MACHINE*') -or ($raw -match '/allusers')
    $uninstallArgs = if ($isMachine) { @('/allusers', '/S') } else { @('/currentuser', '/S') }

    try {
        if ($isMachine) {
            Start-Process -FilePath $exe -ArgumentList $uninstallArgs -Verb RunAs -Wait
        } else {
            Start-Process -FilePath $exe -ArgumentList $uninstallArgs -Wait
        }
    } catch {
        # 用户取消 UAC 或卸载器返回异常时继续兜底清理，不阻塞新版安装
        continue
    }

    # NSIS 卸载器会复制到 TEMP 异步自删除，等待卸载进程真正移除旧版程序文件（最多 15 秒）
    for ($i = 0; $i -lt 30; $i++) {
        if (-not (Test-Path -LiteralPath $exe)) { break }
        Start-Sleep -Milliseconds 500
    }
}
