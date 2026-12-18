# 作者：Lethe；创建日期：2026-12-18。
# 等待旧客户端退出后再启动安装器，固定覆盖原目录，并记录安装退出码与实际版本。
param([Parameter(Mandatory = $true)][string]$ConfigPath)
$ErrorActionPreference = 'Stop'
$config = ConvertFrom-Json ([IO.File]::ReadAllText($ConfigPath))
$utf8 = New-Object Text.UTF8Encoding($false)
function Write-UpdateLog([string]$message) {
    [IO.File]::AppendAllText($config.logPath, ('{0:o} {1}' -f [DateTime]::Now, $message) + [Environment]::NewLine, $utf8)
}
try {
    # 在通知客户端退出前获取进程句柄，避免进程号复用导致等待错误的进程。
    $oldProcess = $null
    try {
        $oldProcess = [Diagnostics.Process]::GetProcessById($config.processId)
        $null = $oldProcess.Handle
    } catch [ArgumentException] { $oldProcess = $null } catch [InvalidOperationException] { $oldProcess = $null }
    [IO.File]::WriteAllText($config.readyPath, 'ready', $utf8)
    if ($oldProcess -and !$oldProcess.WaitForExit(30000)) { throw 'Client did not exit within 30 seconds' }

    # 安装器启动前再次核对摘要，防止等待期间缓存被替换。
    $installer = Get-Item -LiteralPath $config.installerPath
    $hash = [Security.Cryptography.SHA512]::Create()
    $stream = [IO.File]::OpenRead($installer.FullName)
    try { $digest = [Convert]::ToBase64String($hash.ComputeHash($stream)) } finally { $stream.Dispose(); $hash.Dispose() }
    if ($installer.Length -ne $config.size -or $digest -cne $config.sha512) { throw 'Installer integrity check failed' }

    # NSIS 要求目录参数位于末尾且不加引号；这里只传递参数，不经过命令行解释器。
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = $installer.FullName
    $start.Arguments = '/S /UPDATE /R /NS /D=' + $config.installDirectory
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    Write-UpdateLog ('Starting installer; target=' + $config.installDirectory)
    $setup = [Diagnostics.Process]::Start($start)
    $setup.WaitForExit()
    Write-UpdateLog ('Installer exit code=' + $setup.ExitCode)
    if ($setup.ExitCode -ne 0) { throw ('Installer failed: ' + $setup.ExitCode) }
    $installed = [Diagnostics.FileVersionInfo]::GetVersionInfo($config.executablePath).FileVersion
    if ($installed -ne $config.targetVersion) { throw ('Installed version mismatch: ' + $installed) }
    Write-UpdateLog ('Update verified; version=' + $installed)
} catch {
    Write-UpdateLog ('ERROR: ' + $_.Exception.Message)
    exit 1
} finally {
    # 只删除本次交接文件，不删除安装包、用户配置或安装目录。
    foreach ($file in @($config.readyPath, $ConfigPath, $PSCommandPath)) {
        if ($file) { Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue }
    }
}
