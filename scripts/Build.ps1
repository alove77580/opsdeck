# 作者：Lethe；创建日期：2026-10-13。
[CmdletBinding()]
param(
    [ValidateSet('amd64', 'arm64')][string]$Architecture = 'amd64',
    [ValidateSet('all', 'backend', 'frontend', 'desktop')][string]$Mode = 'all',
    [string]$MinimumVersion = '0.0.0',
    [ValidateSet('stable', 'beta')][string]$DesktopChannel = 'stable',
    [switch]$SkipDesktop
)
$ErrorActionPreference = 'Stop'
$scriptDirectory = if ($PSScriptRoot) { $PSScriptRoot } else { $env:AUTOSHIP_SCRIPT_ROOT }
$projectRoot = Split-Path -Parent $scriptDirectory
$outputDirectory = Join-Path $projectRoot 'dist'
function Invoke-Checked {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program 执行失败，退出码：$LASTEXITCODE" }
}
Push-Location $projectRoot
$oldGoOS = $env:GOOS
$oldGoArch = $env:GOARCH
$oldCGO = $env:CGO_ENABLED
$oldAppVersion = $env:VITE_APP_VERSION
$buildLock = $null
$pendingArchive = $null
$bundleDirectory = $null
try {
    New-Item -ItemType Directory -Force -Path $outputDirectory | Out-Null
    $buildLock = [IO.File]::Open((Join-Path $outputDirectory '.build.lock'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
    $programs = @('go', 'tar.exe', 'node', 'npm.cmd')
    foreach ($program in $programs) { if (-not (Get-Command $program -ErrorAction SilentlyContinue)) { throw "请先安装或配置 $program" } }
    $desktopOnly = $Mode -eq 'desktop'
    if ($desktopOnly -and $SkipDesktop) { throw '仅桌面端构建不能跳过桌面安装包。' }
    $reservation = Join-Path $outputDirectory 'release-version.json'
    # 仅桌面端发布使用桌面端自身版本号，不预留软件版本，也不构建前后端。
    if (-not $desktopOnly) {
        Invoke-Checked 'node' @((Join-Path $scriptDirectory 'release-tools.cjs'), 'reserve', $reservation, $MinimumVersion)
        $releaseVersion = [IO.File]::ReadAllText($reservation, [Text.Encoding]::UTF8) | ConvertFrom-Json
        $env:VITE_APP_VERSION = $releaseVersion.version
        Write-Host "本次构建预留版本：$($releaseVersion.version)。构建失败允许跳号；只有远端验证成功才标记为已部署。"
    }
    if ($Mode -in @('all', 'frontend')) {
        Write-Host '构建前端…'
        Push-Location (Join-Path $projectRoot 'frontend')
        try { Invoke-Checked 'npm.cmd' @('ci'); Invoke-Checked 'npm.cmd' @('run', 'build') } finally { Pop-Location }
    }
    New-Item -ItemType Directory -Force -Path $outputDirectory | Out-Null
    $bundleDirectory = Join-Path $outputDirectory ('bundle-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $bundleDirectory | Out-Null
    # 外层 @() 防止单元素结果被展开为字符串，导致后续 += 变成字符串拼接。
    $members = @(if ($desktopOnly) { 'bundle.json' } else { 'Dockerfile', 'entrypoint.sh', 'bundle.json', 'changelog.json', 'release-version.json' })
    if (-not $desktopOnly) { Copy-Item -LiteralPath $reservation -Destination (Join-Path $bundleDirectory 'release-version.json') }
    if (-not $SkipDesktop) {
        Invoke-Checked 'node' @((Join-Path $scriptDirectory 'release-tools.cjs'), 'desktop', $bundleDirectory, $DesktopChannel)
        $members += 'desktop-updates'
    }
    # 无论只更新前端还是后端，都携带独立日志，实际上线范围由部署成功后的记录决定。
    $env:AUTOSHIP_SCRIPT_ROOT = $scriptDirectory
    if (-not $desktopOnly) {
        & ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $scriptDirectory 'Update-Changelog.ps1'), [Text.Encoding]::UTF8))) -Mode $Mode -OutputPath (Join-Path $bundleDirectory 'changelog.json') -ReleaseVersion $releaseVersion.version
    }
    $env:CGO_ENABLED = '0'
    if ($Mode -in @('all', 'backend')) {
        Write-Host '构建后端…'
        $env:GOOS = 'linux'; $env:GOARCH = $Architecture
        Invoke-Checked 'go' @('build', '-tags', 'commercial', '-trimpath', '-ldflags=-s -w', '-o', (Join-Path $bundleDirectory 'autoship'), './cmd/autoship')
        $members += 'autoship'
    }
    if ($Mode -in @('all', 'frontend')) {
        # Live2D 资源体量大且几乎不变更，线上通过同级 /opt/autoship/live2d 挂载，部署包不再重复携带。
        $webTarget = Join-Path $bundleDirectory 'web'
        New-Item -ItemType Directory -Force -Path $webTarget | Out-Null
        Get-ChildItem -LiteralPath (Join-Path $projectRoot 'frontend/dist') -Force | Where-Object { $_.Name -ne 'live2d' } | ForEach-Object {
            Copy-Item -LiteralPath $_.FullName -Destination $webTarget -Recurse
        }
        $members += 'web'
    }
    [IO.File]::WriteAllText((Join-Path $bundleDirectory 'bundle.json'), (@{ mode = $Mode; architecture = $Architecture; desktopChannel = $DesktopChannel; deploymentLayout = 'mounted-v1' } | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
    if (-not $desktopOnly) {
        Copy-Item -LiteralPath (Join-Path $projectRoot 'deploy/Dockerfile') -Destination $bundleDirectory
        Copy-Item -LiteralPath (Join-Path $projectRoot 'deploy/entrypoint.sh') -Destination $bundleDirectory
    }
    $env:GOOS = 'windows'; $env:GOARCH = 'amd64'
    Invoke-Checked 'go' @('build', '-trimpath', '-ldflags=-s -w', '-o', (Join-Path $outputDirectory 'autoship-deploy.exe'), './cmd/deploy')
    $archiveName = if ($Mode -eq 'all') { "autoship-linux-$Architecture.tar.gz" } else { "autoship-$Mode-linux-$Architecture.tar.gz" }
    $archive = Join-Path $outputDirectory $archiveName
    # 新包先写临时文件并验证，成功后原子替换同名包，打包失败不破坏原有可用包。
    $pendingArchive = Join-Path $outputDirectory ('.' + $archiveName + '.' + [Guid]::NewGuid().ToString('N') + '.tmp')
    Invoke-Checked 'tar.exe' (@('-czf', $pendingArchive, '-C', $bundleDirectory) + $members)
    $archiveContents = @(& tar.exe -tzf $pendingArchive)
    if ($LASTEXITCODE -ne 0 -or -not ($archiveContents -match '^(?:\./)?bundle\.json$') -or -not ($archiveContents -match $(if ($desktopOnly) { '^(?:\./)?desktop-updates/windows/x64/release(?:-beta)?\.json$' } else { '^(?:\./)?release-version\.json$' }))) { throw '新部署包验证失败，原有部署包已保留。' }
    if (Test-Path -LiteralPath $archive) { [IO.File]::Replace($pendingArchive, $archive, (Join-Path $bundleDirectory 'previous-archive.tar.gz')) }
    else { [IO.File]::Move($pendingArchive, $archive) }
    $pendingArchive = $null
    Write-Host "构建完成：$archive"
    try {
        & ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $scriptDirectory 'Clear-BuildArtifacts.ps1'), [Text.Encoding]::UTF8))) -ArchivePath $archive -ProjectRoot $projectRoot
    } catch { Write-Warning "构建已成功，但旧产物清理未完成：$($_.Exception.Message)" }
 } finally {
    if ($bundleDirectory -and (Test-Path -LiteralPath $bundleDirectory)) {
        # 只清理本次构建创建且位于输出目录的临时目录。
        $bundlePath = [IO.Path]::GetFullPath($bundleDirectory)
        $outputPath = [IO.Path]::GetFullPath($outputDirectory)
        if ([IO.Path]::GetDirectoryName($bundlePath) -ne $outputPath -or [IO.Path]::GetFileName($bundlePath) -notmatch '^bundle-[a-f0-9]{32}$') { throw '临时构建目录超出允许清理范围。' }
        Remove-Item -LiteralPath $bundlePath -Recurse -Force
    }
    if ($pendingArchive -and (Test-Path -LiteralPath $pendingArchive)) { Remove-Item -LiteralPath $pendingArchive -Force }
    $env:GOOS = $oldGoOS; $env:GOARCH = $oldGoArch; $env:CGO_ENABLED = $oldCGO
    $env:VITE_APP_VERSION = $oldAppVersion
    if ($buildLock) { $buildLock.Dispose() }
    Pop-Location
}
