# 作者：Lethe；创建日期：2026-12-01。
[CmdletBinding()]
param(
    [string]$Plugin = 'auto',
    [ValidateSet('stable', 'beta')][string]$Channel = 'stable',
    [string]$Server = $(if ([string]::IsNullOrWhiteSpace($env:AUTOSHIP_DEPLOY_HOST)) { '10.0.0.10' } else { $env:AUTOSHIP_DEPLOY_HOST }),
    [int]$SSHPort = $(if ([string]::IsNullOrWhiteSpace($env:AUTOSHIP_DEPLOY_PORT)) { 22 } else { $env:AUTOSHIP_DEPLOY_PORT }),
    [string]$SSHUser = $(if ([string]::IsNullOrWhiteSpace($env:AUTOSHIP_DEPLOY_USER)) { 'deploy' } else { $env:AUTOSHIP_DEPLOY_USER }),
    [string]$BackendDirectory = $(if ([string]::IsNullOrWhiteSpace($env:AUTOSHIP_DEPLOY_DIR)) { '/vol1/opsdeck/backend' } else { $env:AUTOSHIP_DEPLOY_DIR }),
    [string]$MarketOrigin = $(if ([string]::IsNullOrWhiteSpace($env:AUTOSHIP_DEPLOY_ORIGIN)) { '' } else { $env:AUTOSHIP_DEPLOY_ORIGIN }),
    [switch]$Withdraw,
    [switch]$Plan
)
$ErrorActionPreference = 'Stop'
$scriptDirectory = if ($PSScriptRoot) { $PSScriptRoot } else { $env:AUTOSHIP_SCRIPT_ROOT }
$env:AUTOSHIP_SCRIPT_ROOT = $scriptDirectory
& ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $scriptDirectory 'Deploy-FnOS.ps1'), [Text.Encoding]::UTF8))) -Mode plugins -Plugin $Plugin -PluginChannel $Channel -Server $Server -SSHPort $SSHPort -SSHUser $SSHUser -BackendDirectory $BackendDirectory -MarketOrigin $MarketOrigin -WithdrawPlugin:$Withdraw -Plan:$Plan
