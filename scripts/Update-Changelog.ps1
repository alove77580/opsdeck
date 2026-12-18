# 作者：Lethe；创建日期：2026-10-28。
# 读取人工维护的功能说明；Git 只用于标识构建，不把提交历史当作用户更新日志。
[CmdletBinding()]
param(
    [ValidateSet('all', 'backend', 'frontend')][string]$Mode = 'all',
    [Parameter(Mandatory = $true)][string]$OutputPath,
    [string]$ReleaseVersion = ''
)
$ErrorActionPreference = 'Stop'
$scriptDirectory = if ($PSScriptRoot) { $PSScriptRoot } else { $env:AUTOSHIP_SCRIPT_ROOT }
$projectRoot = Split-Path -Parent $scriptDirectory
$cataloguePath = Join-Path $projectRoot 'internal/app/changelog/catalog.json'
$catalogue = [IO.File]::ReadAllText($cataloguePath, [Text.Encoding]::UTF8) | ConvertFrom-Json
$entries = @($catalogue.entries)
$commit = 'local'
$dirty = $false
function Get-TextDigest {
    param([string]$Text)
    $hash = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text))).Replace('-', '').ToLowerInvariant() }
    finally { $hash.Dispose() }
}
if (Get-Command git -ErrorAction SilentlyContinue) {
    $head = @(& git -C $projectRoot rev-parse HEAD 2>$null)
    if ($LASTEXITCODE -eq 0 -and $head.Count -and $head[0] -match '^[a-f0-9]{40,64}$') {
        $commit = $head[0]
        $dirty = @(& git -C $projectRoot status --porcelain --untracked-files=normal -- frontend/src internal cmd scripts deploy go.mod go.sum).Count -gt 0

    }
}
$entries = @($entries | Sort-Object -Property @{ Expression = 'date'; Descending = $true })
$catalogueDigest = Get-TextDigest ($entries | ConvertTo-Json -Depth 12 -Compress)
function Get-ComponentDigest {
    param([string[]]$Paths)
    $lines = @('catalogue:' + $catalogueDigest)
    foreach ($relative in $Paths) {
        $target = Join-Path $projectRoot $relative
        if (-not (Test-Path -LiteralPath $target)) { continue }
        $item = Get-Item -LiteralPath $target
        $files = if ($item.PSIsContainer) { @(Get-ChildItem -LiteralPath $target -File -Recurse | Where-Object { ($_.Extension -in @('.go', '.py', '.vue', '.ts', '.css', '.json', '.html', '.ps1', '.cmd', '.cjs', '.sh', '.conf', '.yml', '.yaml') -or $_.Name -eq 'Dockerfile') -and $_.Name -notmatch '_test\.go$' }) } else { @($item) }
        foreach ($file in @($files | Sort-Object FullName)) {
            $name = $file.FullName.Substring($projectRoot.Length).Replace('\', '/')
            $lines += $name + ':' + (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        }
    }
    return Get-TextDigest ([string]::Join("`n", $lines))
}
$fingerprints = @{
    backend = Get-ComponentDigest @('internal', 'cmd/autoship', 'go.mod', 'go.sum')
    frontend = Get-ComponentDigest @('frontend/src', 'frontend/index.html', 'frontend/package.json', 'frontend/package-lock.json', 'frontend/vite.config.ts')
    deployment = Get-ComponentDigest @('scripts', 'cmd/deploy', 'deploy', '一键部署飞牛.cmd')
}
$now = [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8)).ToString('yyyy-MM-ddTHH:mm:sszzz')
# 构建编号由时间和内容生成；正式时间轴使用健康检查通过后的实际部署时间。
$version = '构建 ' + ([DateTimeOffset]::Parse($now)).ToString('yyyy.MM.dd-HHmmss') + ' · ' + $fingerprints[$(if ($Mode -eq 'frontend') { 'frontend' } else { 'backend' })].Substring(0, 8)
if ($ReleaseVersion) { $version = $ReleaseVersion }
$metadata = @{ schemaVersion = 1; version = $version; commit = $commit; builtAt = $now; mode = $Mode; fingerprints = $fingerprints; entries = $entries }
$outputDirectory = Split-Path -Parent ([IO.Path]::GetFullPath($OutputPath))
New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
[IO.File]::WriteAllText($OutputPath, ($metadata | ConvertTo-Json -Depth 16), [Text.UTF8Encoding]::new($false))
Write-Host "已生成更新日志：$version；本地构建不标记为部署成功。"
