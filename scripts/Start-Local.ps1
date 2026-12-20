# 作者：Lethe；创建日期：2026-10-13。
[CmdletBinding()]
param([int]$Port = 8088)
$ErrorActionPreference = 'Stop'
$scriptDirectory = if ($PSScriptRoot) { $PSScriptRoot } else { $env:AUTOSHIP_SCRIPT_ROOT }
$projectRoot = Split-Path -Parent $scriptDirectory
Push-Location $projectRoot
try {
    if (-not (Test-Path -LiteralPath 'frontend/dist/index.html')) {
        Push-Location 'frontend'
        try { & npm.cmd ci; if ($LASTEXITCODE -ne 0) { throw '前端依赖安装失败' }; & npm.cmd run build; if ($LASTEXITCODE -ne 0) { throw '前端构建失败' } } finally { Pop-Location }
    }
    if (-not (Test-Path -LiteralPath 'data/state.json')) {
        $password = Read-Host '设置首次管理员密码，至少 12 位' -AsSecureString
        $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($password)
        try { $env:AUTOSHIP_ADMIN_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
    }
    $env:AUTOSHIP_LISTEN = "127.0.0.1:$Port"
    Write-Host "本地访问：http://127.0.0.1:$Port"
    & go run ./cmd/autoship
    if ($LASTEXITCODE -ne 0) { throw '后端启动失败' }
} finally {
    Remove-Item Env:AUTOSHIP_ADMIN_PASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:AUTOSHIP_LISTEN -ErrorAction SilentlyContinue
    Pop-Location
}
