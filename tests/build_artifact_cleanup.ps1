# 作者：Lethe；创建日期：2026-11-10。
# 使用独立临时目录验证清理，不接触真实安装包、服务器或系统配置。
$ErrorActionPreference = 'Stop'
$cleanupScript = Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/Clear-BuildArtifacts.ps1'
$fixtureScratch = Join-Path ([IO.Path]::GetTempPath()) ('opsdeck-cleanup-' + [Guid]::NewGuid().ToString('N'))
$fixtureRoot = Join-Path $fixtureScratch 'project'
$junction = $null
function Assert-That { param([bool]$Condition, [string]$Message); if (-not $Condition) { throw $Message } }
function Write-Fixture { param([string]$Path, [string]$Content); [IO.File]::WriteAllText($Path, $Content, [Text.UTF8Encoding]::new($false)) }
try {
    foreach ($relative in @('scripts', 'dist', 'desktop-rust', 'source')) { New-Item -ItemType Directory -Force -Path (Join-Path $fixtureRoot $relative) | Out-Null }
    Write-Fixture (Join-Path $fixtureRoot 'scripts/Build.ps1') '# 模拟构建脚本'
    Write-Fixture (Join-Path $fixtureRoot 'desktop-rust/package.json') '{}'
    Write-Fixture (Join-Path $fixtureRoot 'source/bundle.json') '{}'
    Write-Fixture (Join-Path $fixtureRoot 'source/release-version.json') '{"version":"0.2.5"}'
    $archive = Join-Path $fixtureRoot 'dist/autoship-linux-amd64.tar.gz'
    & tar.exe -czf $archive -C (Join-Path $fixtureRoot 'source') bundle.json release-version.json
    if ($LASTEXITCODE -ne 0) { throw '模拟压缩包创建失败' }
    $oldArchive = Join-Path $fixtureRoot 'dist/autoship-backend-linux-amd64.tar.gz'
    Write-Fixture $oldArchive '旧包'
    Write-Fixture (Join-Path $fixtureRoot 'dist/notes.txt') '应保留的用户文件'
    $bundle = Join-Path $fixtureRoot ('dist/bundle-' + ('a' * 32))
    New-Item -ItemType Directory -Path $bundle | Out-Null
    Write-Fixture (Join-Path $bundle 'bundle.json') '{}'
    $localWinRelease = Join-Path $fixtureRoot '.local/desktop-release/windows/x64'
    $localLatestDir = Join-Path $localWinRelease 'versions/0.2.21'
    $localOldDir = Join-Path $localWinRelease 'versions/0.2.20'
    $localKeepNoteDir = Join-Path $localWinRelease 'versions/custom-note'
    foreach ($dir in @($localLatestDir, $localOldDir, $localKeepNoteDir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    $localLatestExe = Join-Path $localLatestDir 'OpsDeck-0.2.21-win-x64.exe'
    Write-Fixture $localLatestExe '模拟最新本地发布安装包'
    Write-Fixture (Join-Path $localOldDir 'OpsDeck-0.2.20-win-x64.exe') '模拟旧本地发布安装包'
    $localAlgorithm = [Security.Cryptography.SHA512]::Create()
    try { $localDigest = [Convert]::ToBase64String($localAlgorithm.ComputeHash([IO.File]::ReadAllBytes($localLatestExe))) } finally { $localAlgorithm.Dispose() }
    $localPayloadJson = (@{ schemaVersion = 1; platform = 'windows'; arch = 'x64'; version = '0.2.21'; files = @(@{ url = 'OpsDeck-0.2.21-win-x64.exe'; size = 1; sha512 = $localDigest }) } | ConvertTo-Json -Depth 5 -Compress)
    $localEnvelope = (@{ payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($localPayloadJson)); signature = 'test' } | ConvertTo-Json -Compress)
    Write-Fixture (Join-Path $localWinRelease 'release.json') $localEnvelope
    & $cleanupScript -ProjectRoot $fixtureRoot -ArchivePath $archive
    Assert-That (Test-Path -LiteralPath $localLatestExe) '应保留 .local/desktop-release 最新版本'
    Assert-That (-not (Test-Path -LiteralPath $localOldDir)) '应清理 .local/desktop-release 旧版本'
    Assert-That (Test-Path -LiteralPath $localKeepNoteDir) '不能删除 .local/desktop-release 下非版本号目录'
    Assert-That (Test-Path -LiteralPath $archive) '不能删除当前部署包'
    Assert-That (-not (Test-Path -LiteralPath $oldArchive)) '旧部署包应删除'
    Assert-That (-not (Test-Path -LiteralPath $bundle)) '临时构建目录应删除'
    Assert-That (Test-Path -LiteralPath (Join-Path $fixtureRoot 'dist/notes.txt')) '不能删除未知用户文件'
    $invalid = Join-Path $fixtureRoot 'dist/autoship-frontend-linux-amd64.tar.gz'
    Write-Fixture $invalid '不是有效的部署包'
    $failed = $false
    try { & $cleanupScript -ProjectRoot $fixtureRoot -ArchivePath $invalid } catch { $failed = $true }
    Assert-That $failed '无效部署包必须拒绝清理'

    # 在受控临时目录中创建链接，验证不会穿透到目标目录。
    $outside = Join-Path $fixtureScratch 'outside'
    New-Item -ItemType Directory -Path $outside | Out-Null
    Write-Fixture (Join-Path $outside 'keep.txt') '必须保留'
    New-Item -ItemType Directory -Path $bundle | Out-Null
    $junction = Join-Path $bundle 'linked'
    New-Item -ItemType Junction -Path $junction -Target $outside | Out-Null
    $failed = $false
    try { & $cleanupScript -ProjectRoot $fixtureRoot -ArchivePath $archive } catch { $failed = $true }
    Assert-That $failed '包含目录链接必须拒绝清理'
    Assert-That (Test-Path -LiteralPath (Join-Path $outside 'keep.txt')) '链接目标的文件不能被删除'
    Write-Host '构建清理测试通过：最新包保留、旧包及临时目录清理、用户文件保护、无效包保护、摘要保护、目录链接越界保护。'
} finally {
    if ($junction -and (Test-Path -LiteralPath $junction)) { [IO.Directory]::Delete($junction) }
    $resolvedScratch = [IO.Path]::GetFullPath($fixtureScratch)
    $tempBoundary = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    if (-not $resolvedScratch.StartsWith($tempBoundary, [StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($resolvedScratch) -notmatch '^opsdeck-cleanup-[a-f0-9]{32}$') { throw '临时测试目录边界校验失败' }
    if (Test-Path -LiteralPath $resolvedScratch) { Remove-Item -LiteralPath $resolvedScratch -Recurse -Force }
}
