# 作者：Lethe；创建日期：2026-12-01。
[CmdletBinding()]
param(
    [string]$Plugin = 'config-diff',
    [ValidateSet('stable', 'beta')][string]$Channel = 'stable',
    [string]$MarketOrigin = '',
    [string]$CatalogFile = '',
    [switch]$AutoVersion,
    [switch]$SkipDeployHelper,
    [switch]$Withdraw
)
$ErrorActionPreference = 'Stop'
$scriptDirectory = if ($PSScriptRoot) { $PSScriptRoot } else { $env:AUTOSHIP_SCRIPT_ROOT }
$projectRoot = Split-Path -Parent $scriptDirectory
$output = Join-Path $projectRoot 'dist'
$stage = Join-Path $output ('plugin-stage-' + [Guid]::NewGuid().ToString('N'))
$lock = $null
$oldGoOS = $env:GOOS
$oldGoArch = $env:GOARCH
Push-Location $projectRoot
try {
    New-Item -ItemType Directory -Force -Path $output | Out-Null
    $lock = [IO.File]::Open((Join-Path $output '.build.lock'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
    $operation = if ($Withdraw) { 'withdraw' } else { 'prepare' }
    $arguments = @((Join-Path $scriptDirectory 'plugin-tools-v2.cjs'), $operation, $Plugin, $stage, $Channel)
    $arguments += $(if ($MarketOrigin) { $MarketOrigin } else { '-' })
    $arguments += $(if ($CatalogFile) { $CatalogFile } else { '-' })
    $arguments += $(if ($AutoVersion) { 'true' } else { 'false' })
    & node @arguments
    if ($LASTEXITCODE -ne 0) { throw '插件构建、签名或线上目录校验失败，未上传文件。' }
    if (-not $SkipDeployHelper) {
        $env:GOOS = 'windows'; $env:GOARCH = 'amd64'
        & go build -trimpath '-ldflags=-s -w' -o (Join-Path $output 'autoship-deploy.exe') ./cmd/deploy
        if ($LASTEXITCODE -ne 0) { throw '插件部署工具构建失败。' }
    }
    $pending = Join-Path $stage 'bundle.tar.gz'
    & tar.exe -czf $pending -C $stage bundle.json plugin-market
    if ($LASTEXITCODE -ne 0) { throw '插件发布包压缩失败。' }
    & tar.exe -tzf $pending | Out-Null
    if ($LASTEXITCODE -ne 0) { throw '插件发布包验证失败。' }
    $archive = Join-Path $output 'autoship-plugins.tar.gz'
    if (Test-Path -LiteralPath $archive) { [IO.File]::Replace($pending, $archive, (Join-Path $stage 'previous.tar.gz')) }
    else { [IO.File]::Move($pending, $archive) }
    Write-Host "插件发布包已准备：$archive"
} finally {
    $env:GOOS = $oldGoOS; $env:GOARCH = $oldGoArch
    if ($lock) { $lock.Dispose() }
    # 暂存目录由本脚本在工作区内创建，删除前再次核对真实位置与链接属性。
    $resolvedOutput = [IO.Path]::GetFullPath($output).TrimEnd('\') + '\'
    $resolvedStage = [IO.Path]::GetFullPath($stage)
    if ($resolvedStage.StartsWith($resolvedOutput, [StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $stage) -and -not ((Get-Item -LiteralPath $stage -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { Remove-Item -LiteralPath $stage -Recurse -Force }
    Pop-Location
}
