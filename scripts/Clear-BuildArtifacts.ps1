# 作者：Lethe；创建日期：2026-11-10。
# 只在完整部署包构建成功后调用，限制清理本机已知的构建产物。
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$ArchivePath,
    [string]$ProjectRoot = (Split-Path -Parent $PSScriptRoot)
)
$ErrorActionPreference = 'Stop'
$ProjectRoot = [IO.Path]::GetFullPath($ProjectRoot).TrimEnd([IO.Path]::DirectorySeparatorChar)
$outputDirectory = Join-Path $ProjectRoot 'dist'

function Assert-LocalPath {
    param([string]$Path, [string]$Parent)
    $absolute = [IO.Path]::GetFullPath($Path)
    $boundary = [IO.Path]::GetFullPath($Parent).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    if (-not $absolute.StartsWith($boundary, [StringComparison]::OrdinalIgnoreCase)) { throw '清理目标超出指定构建目录，已停止。' }
    return $absolute
}
function Assert-SafeTree {
    param([string]$Path)
    $queue = [Collections.Generic.Stack[string]]::new()
    $queue.Push($Path)
    while ($queue.Count) {
        $item = Get-Item -LiteralPath $queue.Pop() -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "构建目录包含链接或重解析点，未清理：$($item.FullName)" }
        if ($item.PSIsContainer) {
            foreach ($child in Get-ChildItem -LiteralPath $item.FullName -Force) { $queue.Push($child.FullName) }
        }
    }
}
function Get-DigestBase64 {
    param([string]$Path)
    $algorithm = [Security.Cryptography.SHA512]::Create()
    $stream = [IO.File]::OpenRead($Path)
    try { return [Convert]::ToBase64String($algorithm.ComputeHash($stream)) }
    finally { $stream.Dispose(); $algorithm.Dispose() }
}

if (-not (Test-Path -LiteralPath (Join-Path $ProjectRoot 'scripts/Build.ps1')) -or -not (Test-Path -LiteralPath (Join-Path $ProjectRoot 'desktop-rust/package.json'))) { throw '目标不是预期的项目目录，未清理。' }
foreach ($directory in @($ProjectRoot, $outputDirectory)) {
    if (Test-Path -LiteralPath $directory) {
        if ((Get-Item -LiteralPath $directory -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '构建目录本身是链接，未清理。' }
    }
}
$archive = Assert-LocalPath $ArchivePath $outputDirectory
if ([IO.Path]::GetDirectoryName($archive) -ne $outputDirectory -or [IO.Path]::GetFileName($archive) -notmatch '^autoship-(?:(?:backend|frontend|desktop)-)?linux-(?:amd64|arm64)\.tar\.gz$') { throw '当前部署包不在预期目录或名称无效，未清理。' }
Assert-SafeTree $archive
if ((Get-Item -LiteralPath $archive).Length -le 0) { throw '当前部署包为空，未清理。' }
$contents = @(& tar.exe -tzf $archive)
if ($LASTEXITCODE -ne 0 -or -not ($contents -match '^(?:\./)?bundle\.json$') -or -not ($contents -match $(if ([IO.Path]::GetFileName($archive) -like 'autoship-desktop-*') { '^(?:\./)?desktop-updates/windows/x64/release(?:-beta)?\.json$' } else { '^(?:\./)?release-version\.json$' }))) { throw '当前部署包验证未通过，原有产物已保留。' }

$remove = [Collections.Generic.List[string]]::new()
foreach ($item in Get-ChildItem -LiteralPath $outputDirectory -Force) {
    if ($item.FullName -eq $archive) { continue }
    if (($item.PSIsContainer -and $item.Name -match '^bundle-[a-f0-9]{32}$') -or (-not $item.PSIsContainer -and ($item.Name -match '^autoship-(?:(?:backend|frontend|desktop)-)?linux-(?:amd64|arm64)\.tar\.gz$' -or $item.Name -match '^\.autoship-(?:(?:backend|frontend|desktop)-)?linux-(?:amd64|arm64)\.tar\.gz\.[a-f0-9]{32}\.tmp$'))) {
        $remove.Add((Assert-LocalPath $item.FullName $outputDirectory))
    }
}
# Rust 安装包由统一构建入口原子替换；这里仅清理已验证的部署包与发布缓存。
$localReleaseRoot = Join-Path $ProjectRoot '.local/desktop-release'
if (Test-Path -LiteralPath $localReleaseRoot) {
    if ((Get-Item -LiteralPath $localReleaseRoot -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '本地桌面发布缓存目录本身是链接，未清理。' }
    $releaseChannels = @(
        @{ Relative = 'windows/x64'; Pointer = 'release.json' },
        @{ Relative = 'windows/x64/beta'; Pointer = 'release-beta.json' },
        @{ Relative = 'mac/universal'; Pointer = 'release.json' }
    )
    foreach ($channel in $releaseChannels) {
        $channelDir = Join-Path $localReleaseRoot $channel.Relative
        $pointerPath = Join-Path $channelDir $channel.Pointer
        $versionsDir = Join-Path $channelDir 'versions'
        if (-not (Test-Path -LiteralPath $pointerPath -PathType Leaf) -or -not (Test-Path -LiteralPath $versionsDir -PathType Container)) { continue }
        Assert-SafeTree $pointerPath
        $payload = $null
        try {
            $envelope = [IO.File]::ReadAllText($pointerPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
            if ($envelope.payload) {
                $payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$envelope.payload)) | ConvertFrom-Json
            }
        } catch { Write-Warning "桌面发布指针解析失败，保留该通道全部旧版本：$pointerPath"; continue }
        $keepVersion = if ($payload -and $payload.version) { [string]$payload.version } else { '' }
        if ($keepVersion -notmatch '^\d+\.\d+\.\d+$') { Write-Warning "桌面发布指针缺少有效版本，保留该通道全部旧版本：$pointerPath"; continue }
        $keepDir = Join-Path $versionsDir $keepVersion
        if (-not (Test-Path -LiteralPath $keepDir -PathType Container)) { Write-Warning "最新桌面版本目录缺失，保留该通道全部旧版本：$keepDir"; continue }
        $declaredFiles = @()
        if ($payload.files) { $declaredFiles += @($payload.files) }
        if ($payload.downloads) { $declaredFiles += @($payload.downloads) }
        $complete = $declaredFiles.Count -gt 0
        foreach ($entry in $declaredFiles) {
            $fileName = [string]$entry.url
            if ([string]::IsNullOrWhiteSpace($fileName)) { $complete = $false; break }
            $artifactPath = Assert-LocalPath (Join-Path $keepDir $fileName) $keepDir
            if (-not (Test-Path -LiteralPath $artifactPath -PathType Leaf)) { $complete = $false; break }
            Assert-SafeTree $artifactPath
            $fileInfo = Get-Item -LiteralPath $artifactPath
            if ($fileInfo.Length -le 0 -or ($entry.sha512 -and (Get-DigestBase64 $artifactPath) -ne [string]$entry.sha512)) { $complete = $false; break }
        }
        if (-not $complete) { Write-Warning "最新桌面版本包缺失或摘要不符，保留该通道全部旧版本：$keepDir"; continue }
        foreach ($item in Get-ChildItem -LiteralPath $versionsDir -Directory -Force) {
            if ($item.Name -match '^\d+\.\d+\.\d+$' -and $item.Name -ne $keepVersion) {
                $remove.Add((Assert-LocalPath $item.FullName $versionsDir))
            }
        }
    }
}
# 先验证整份删除清单及其所有子项，拒绝通过目录链接删除工作区外的文件。
foreach ($target in $remove) { Assert-SafeTree $target }
$count = 0
foreach ($target in $remove) {
    try {
        Remove-Item -LiteralPath $target -Recurse -Force
        $count++
    } catch { Write-Warning "旧产物暂时无法删除，已保留：$target" }
}
Write-Host "本机构建产物清理完成：移除 $count 项旧产物；保留本次部署包及各平台最新桌面包。"
