# 作者：Lethe；创建日期：2026-10-13。
[CmdletBinding()]
param(
    [string]$Server = $(if ([string]::IsNullOrWhiteSpace($env:AUTOSHIP_DEPLOY_HOST)) { '10.0.0.10' } else { $env:AUTOSHIP_DEPLOY_HOST }),
    [int]$SSHPort = $(if ([string]::IsNullOrWhiteSpace($env:AUTOSHIP_DEPLOY_PORT)) { 22 } else { $env:AUTOSHIP_DEPLOY_PORT }),
    [string]$SSHUser = $(if ([string]::IsNullOrWhiteSpace($env:AUTOSHIP_DEPLOY_USER)) { 'deploy' } else { $env:AUTOSHIP_DEPLOY_USER }),
    [string]$BackendDirectory = $(if ([string]::IsNullOrWhiteSpace($env:AUTOSHIP_DEPLOY_DIR)) { '/vol1/opsdeck/backend' } else { $env:AUTOSHIP_DEPLOY_DIR }),
    [int]$WebPort = $(if ([string]::IsNullOrWhiteSpace($env:AUTOSHIP_DEPLOY_WEB_PORT)) { 18091 } else { $env:AUTOSHIP_DEPLOY_WEB_PORT }),
    [string]$BindAddress = '127.0.0.1',
    [string]$AdminUser = 'admin',
    [string]$BaseImage = 'docker.m.daocloud.io/library/alpine:3.23',
    [ValidateSet('amd64', 'arm64')][string]$Architecture = 'amd64',
    [ValidateSet('all', 'backend', 'frontend', 'desktop', 'plugins')][string]$Mode = 'all',
    [string]$Plugin = 'auto',
    [ValidateSet('stable', 'beta')][string]$PluginChannel = 'stable',
    [ValidateSet('stable', 'beta')][string]$DesktopChannel = 'stable',
    [string]$MarketOrigin = $(if ([string]::IsNullOrWhiteSpace($env:AUTOSHIP_DEPLOY_ORIGIN)) { '' } else { $env:AUTOSHIP_DEPLOY_ORIGIN }),
    [switch]$WithdrawPlugin,
    [switch]$SkipPlugins,
    [ValidateRange(0, 100)][int]$KeepImages = 1,
    [switch]$NoImageCleanup,
    [switch]$Interactive,
    [switch]$SkipBuild,
    [switch]$RebuildRuntime,
    [switch]$Plan,
    [switch]$ForgetSSHPassword,
    [switch]$SecureCookie
)
$ErrorActionPreference = 'Stop'
$scriptDirectory = if ($PSScriptRoot) { $PSScriptRoot } else { $env:AUTOSHIP_SCRIPT_ROOT }
$projectRoot = Split-Path -Parent $scriptDirectory
. ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $scriptDirectory 'Deploy-Credentials.ps1'), [Text.Encoding]::UTF8)))
$credentialPath = Get-DeployCredentialPath -Server $Server -Port $SSHPort -User $SSHUser
if ($ForgetSSHPassword) {
    if ($Plan) { Write-Host '仅显示计划：清除当前服务器与账号的本机 SSH 密码，没有修改本地或远程数据。'; return }
    Remove-DeployCredential -Path $credentialPath
    return
}
# 每轮在独立函数作用域中执行，避免重建环境、镜像保留等临时选择影响下一轮。
function Invoke-Deployment {
    param([string]$Mode, [string]$Plugin)
    if ($Interactive -and -not $Plan -and $Mode -notin @('desktop', 'plugins')) {
        if (-not $RebuildRuntime) {
            $runtimeChoice = Read-Host '是否重建运行环境镜像？日常更新选 N；系统依赖变化时选 Y，默认 N'
            if ($runtimeChoice -ieq 'Y') { $RebuildRuntime = $true }
            elseif ($runtimeChoice -ne '' -and $runtimeChoice -ine 'N') { throw '请输入 Y 或 N，尚未连接服务器。' }
        }
        $retention = Read-Host '成功后保留多少个历史镜像？默认 1；0 清理全部未使用历史镜像；N 不清理'
        if ($retention -ieq 'N') { $NoImageCleanup = $true }
        elseif ($retention -ne '') {
            $count = 0
            if (-not [int]::TryParse($retention, [ref]$count) -or $count -lt 0 -or $count -gt 100) { throw '保留数量必须为 0–100，尚未连接服务器。' }
            $KeepImages = $count
        }
    }
    if ($Mode -eq 'plugins') {
        if ($RebuildRuntime) { throw '仅推送插件不能重建运行环境。' }
        if ($Plugin -notmatch '^[a-z][a-z0-9.-]{0,99}$') { throw '插件目录名无效。' }
        if ($WithdrawPlugin -and $Plugin -eq 'auto') { throw '撤回插件必须通过 -Plugin 明确指定一个插件。' }
        Write-Host "部署范围：仅推送插件 $Plugin，通道 $PluginChannel；不构建前后端或桌面安装包，不重启服务。"
        Write-Host "目标服务器：$Server，应用目录：$BackendDirectory"
        Write-Host '按本次 SSH 目标的真实市场目录比较版本和包摘要；自动选择有变化的插件，内容变化时递增补丁版本，已一致的跳过。'
        if ($Plan) { Write-Host '仅显示计划，没有连接、构建或修改服务器。'; return }
        $env:AUTOSHIP_SCRIPT_ROOT = $scriptDirectory
        $oldPluginGoOS = $env:GOOS; $oldPluginGoArch = $env:GOARCH
        try {
            $env:GOOS = 'windows'; $env:GOARCH = 'amd64'
            Push-Location $projectRoot
            $pluginHelperLock = $null
            try {
                New-Item -ItemType Directory -Force -Path (Join-Path $projectRoot 'dist') | Out-Null
                $pluginHelperLock = [IO.File]::Open((Join-Path $projectRoot 'dist/.build.lock'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
                & go build -trimpath '-ldflags=-s -w' -o (Join-Path $projectRoot 'dist/autoship-deploy.exe') ./cmd/deploy
                if ($LASTEXITCODE -ne 0) { throw '插件检测部署工具构建失败。' }
            } finally { if ($pluginHelperLock) { $pluginHelperLock.Dispose() }; Pop-Location }
        } finally { $env:GOOS = $oldPluginGoOS; $env:GOARCH = $oldPluginGoArch }
    }
    if ($Mode -eq 'desktop') {
        if ($RebuildRuntime) { throw '仅推送桌面端安装包时不能重建运行环境。' }
        Write-Host "部署范围：仅推送桌面端安装包，通道：$DesktopChannel。"
        Write-Host '桌面端：内容有变化时自动递增版本、运行测试并打包签名；无变化时推送最近一次签名包供核对。'
        Write-Host '服务器：只校验签名和摘要并切换桌面更新指针；不构建前后端，不停止或重启 OpsDeck，不新增软件更新日志。'
        Write-Host '客户端：已打开的桌面端 30 分钟内检测到新版，下载完成后要求重启升级；重启客户端可立即检测。'
        Write-Host '服务器保留最新及上一版本桌面安装包，更早版本自动清理；本次上传的临时包在发布成功后删除。'
        Write-Host "目标服务器：${Server}:$SSHPort"
        Write-Host "独立后端目录：$BackendDirectory"
        if ($Plan) { Write-Host '仅显示计划，没有连接或修改服务器。'; return }
        if (-not $SkipBuild) {
            $env:AUTOSHIP_SCRIPT_ROOT = $scriptDirectory
            & ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $scriptDirectory 'Build.ps1'), [Text.Encoding]::UTF8))) -Architecture $Architecture -Mode desktop -DesktopChannel $DesktopChannel
        }
    }
    $modeText = @{ all = '前后端一起'; backend = '仅后端'; frontend = '仅前端'; desktop = '仅桌面端安装包' }[$Mode]
    if ($Mode -notin @('desktop', 'plugins')) {
    Write-Host "部署范围：$modeText。仅编译并传输选定部分，保留另一部分的当前版本。"
    Write-Host '更新日志：随选定部署包传输，健康检查通过后记录实际范围；失败或重复部署不会新增成功记录。'
    Write-Host '软件版本：新构建自动递增；桌面端内容变化时自动构建并携带签名更新包，健康及下载路由检查通过后发布。'
    Write-Host '本地产物：新包验证成功后清理旧部署包和临时目录；桌面安装包按平台仅保留最新一套。'
    Write-Host '桌面下载：部署成功后网页版自动识别 Windows / macOS 并引导下载；已有 Mac 产物从 .local/desktop-macos 自动纳入，没有产物时保留原 Mac 版本。'
    Write-Host $(if ($RebuildRuntime) { '运行环境：重建镜像，并重建 OpsDeck 自身容器。' } else { '运行环境：优先复用当前镜像；挂载模式下仅前端更新不重启，后端更新只重启 OpsDeck。首次部署会构建运行环境，旧版首次升级会迁移容器配置。' })
    Write-Host $(if ($NoImageCleanup) { '历史镜像清理：关闭' } else { "历史镜像清理：仅本工具未使用镜像，保留 $KeepImages 个历史版本和当前版本" })
    Write-Host "目标服务器：${Server}:$SSHPort"
    Write-Host "独立后端目录：$BackendDirectory"
    if ($BindAddress -eq '127.0.0.1') {
        Write-Host "后端仅在服务器本机 http://127.0.0.1:$WebPort 提供服务，请通过反向代理网站访问。"
    } else {
        Write-Host "前后端访问地址：http://${Server}:$WebPort"
    }
    if ($Plan) { Write-Host '仅显示计划，没有连接或修改服务器。'; return }
    if (-not $SkipBuild) {
        # 读取已部署版本作为下限，防止换电脑后从旧版本重新计数；旧服务尚无此接口时由远端部署器再次校验。
        $minimumVersion = '0.0.0'
        $probeOrigins = @(node -e "for (const origin of require(process.argv[1]).deployOrigins()) console.log(origin)" (Join-Path $scriptDirectory 'deploy-target.cjs'))
        if ($LASTEXITCODE -ne 0) { throw '部署服务地址配置无效，尚未连接服务器。' }
        foreach ($entry in $probeOrigins) {
            try {
                $published = Invoke-RestMethod -Uri ($entry + '/api/version') -TimeoutSec 3
                if ($published.version -match '^\d+\.\d+\.\d+$') {
                    if ([version]$published.version -gt [version]$minimumVersion) { $minimumVersion = [string]$published.version }
                }
            } catch { Write-Host '版本下限探测未完成，将使用本地版本并在远端严格校验。' }
        }
        $env:AUTOSHIP_SCRIPT_ROOT = $scriptDirectory
        & ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $scriptDirectory 'Build.ps1'), [Text.Encoding]::UTF8))) -Architecture $Architecture -Mode $Mode -MinimumVersion $minimumVersion -DesktopChannel $DesktopChannel
    }
    }
    $helper = Join-Path $projectRoot 'dist/autoship-deploy.exe'
    $bundleName = if ($Mode -eq 'plugins') { 'autoship-plugins.tar.gz' } elseif ($Mode -eq 'all') { "autoship-linux-$Architecture.tar.gz" } else { "autoship-$Mode-linux-$Architecture.tar.gz" }
    $bundle = Join-Path $projectRoot "dist/$bundleName"
    if (-not (Test-Path -LiteralPath $helper) -or ($Mode -ne 'plugins' -and -not (Test-Path -LiteralPath $bundle))) { throw '缺少部署包，请先执行 Build.ps1。' }
    if ($Mode -ne 'plugins') {
        $bundleText = & tar.exe -xOf $bundle bundle.json
        if ($LASTEXITCODE -ne 0) { throw '无法读取部署包通道信息。' }
        $bundleMetadata = ($bundleText -join "`n") | ConvertFrom-Json
        $bundleChannel = if ($bundleMetadata.desktopChannel) { $bundleMetadata.desktopChannel } else { 'stable' }
        if ($bundleChannel -ne $DesktopChannel) { throw "部署包通道为 $bundleChannel，与指定的 $DesktopChannel 不一致，请重新构建。" }
    }
    $localDirectory = Join-Path $projectRoot '.local'
    New-Item -ItemType Directory -Force -Path $localDirectory | Out-Null
    $fingerprintsPath = Join-Path $localDirectory 'server-fingerprints.json'
    $fingerprints = @{}
    if (Test-Path -LiteralPath $fingerprintsPath) {
        $saved = Get-Content -LiteralPath $fingerprintsPath -Raw | ConvertFrom-Json
        foreach ($property in $saved.PSObject.Properties) { $fingerprints[$property.Name] = $property.Value }
    }
    $identity = "${Server}:$SSHPort"
    $fingerprint = & $helper --host $Server --port $SSHPort --probe
    if ($LASTEXITCODE -ne 0) { throw 'SSH 主机身份检测失败。' }
    $fingerprint = ($fingerprint | Select-Object -Last 1).Trim()
    if ($fingerprints.ContainsKey($identity)) {
        if ($fingerprints[$identity] -ne $fingerprint) { throw 'SSH 主机指纹发生变化，已停止部署。请联系服务器管理员核对。' }
    } else {
        Write-Host "SSH 主机指纹：$fingerprint"
        if ((Read-Host '与管理员核对指纹后，输入 YES 保存并继续') -cne 'YES') { throw '未确认主机身份，未发送认证信息。' }
        $fingerprints[$identity] = $fingerprint
        [IO.File]::WriteAllText($fingerprintsPath, ($fingerprints | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
    }
    $inheritedCredential = [bool]$env:AUTOSHIP_DEPLOY_SSH_PASSWORD
    $sshPassword = if ($inheritedCredential) { $null } else { Get-DeployCredential -Path $credentialPath -Fingerprint $fingerprint }
    $usingSavedCredential = $null -ne $sshPassword
    if (-not $inheritedCredential) {
        if ($usingSavedCredential) { Write-Host "已读取本机加密保存的 SSH 密码：${SSHUser}@${Server}:$SSHPort；如需更换，请在一键菜单选择 6。" }
        else {
            $sshPassword = Read-Host '输入飞牛 SSH 密码（成功部署后在本机加密保存）' -AsSecureString
            if ($sshPassword.Length -eq 0) { $sshPassword.Dispose(); throw 'SSH 密码不能为空。' }
        }
    }
    $adminPassword = if ($Mode -in @('desktop', 'plugins') -or $inheritedCredential) { [Security.SecureString]::new() } else { Read-Host '输入首次管理员密码，至少 12 位；已有账号时留空' -AsSecureString }
    function Convert-Secret {
        param([Security.SecureString]$Value)
        $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Value)
        try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
    }
    try {
        if (-not $inheritedCredential) { $env:AUTOSHIP_DEPLOY_SSH_PASSWORD = Convert-Secret $sshPassword }
        $env:AUTOSHIP_DEPLOY_ADMIN_PASSWORD = Convert-Secret $adminPassword
        $arguments = @('--host', $Server, '--port', "$SSHPort", '--user', $SSHUser, '--fingerprint', $fingerprint, '--bundle', $bundle, '--directory', $BackendDirectory, '--http-port', "$WebPort", '--bind', $BindAddress, '--admin', $AdminUser, '--base-image', $BaseImage, '--mode', $Mode, '--keep-images', "$KeepImages", "--cleanup-images=$(-not $NoImageCleanup)")
        if ($RebuildRuntime) { $arguments += '--rebuild-runtime' }
        if ($SecureCookie) { $arguments += '--secure-cookie' }
        if ($Mode -eq 'plugins') {
            Invoke-PluginDeployment -Helper $helper -Fingerprint $fingerprint -Requested $Plugin
        } else {
            & $helper @arguments
            if ($LASTEXITCODE -ne 0) {
                if ($usingSavedCredential) { Write-Host '如果 SSH 密码已修改，请在一键菜单选择 6 清除本机密码，再重新运行；其他错误无需清除。' }
                throw '部署没有完成，请查看上方诊断信息。'
            }
        }
        if (-not $inheritedCredential -and -not $usingSavedCredential) {
            try { Save-DeployCredential -Path $credentialPath -Fingerprint $fingerprint -Password $sshPassword; Write-Host 'SSH 密码已在本机加密保存，后续部署自动读取，不进入项目目录或 Git。' }
            catch { Write-Warning '本次部署成功，但本机密码保存失败；下次部署仍需输入密码。' }
        }
        # 新版云舵 Rust 桌面端已原生内置全部插件，不再随后端推送旧版 Electron .cjs 插件。
    } finally {
        if (-not $inheritedCredential) { Remove-Item Env:AUTOSHIP_DEPLOY_SSH_PASSWORD -ErrorAction SilentlyContinue }
        Remove-Item Env:AUTOSHIP_DEPLOY_ADMIN_PASSWORD -ErrorAction SilentlyContinue
        if ($null -ne $sshPassword) { $sshPassword.Dispose() }
        if ($null -ne $adminPassword) { $adminPassword.Dispose() }
    }
}

function Select-DeploymentPlugin {
    param([object[]]$Items, [string]$Requested)
    $recommended = @($Items | Where-Object recommended | ForEach-Object directory)
    if ($Requested -ne 'auto') {
        $item = @($Items | Where-Object { $_.directory -eq $Requested })
        if ($item.Count -ne 1) { throw "本地没有找到插件 $Requested。" }
        if ($item[0].status -in @('behind', 'error')) { throw $item[0].reason }
        return $Requested
    }
    if (-not $Interactive) { return $recommended }
    if ($Items.Count -eq 0) { Write-Host '没有找到本地插件。'; return }
    Write-Host '选择要推送的插件（默认只推送有变化的插件）：'
    for ($i = 0; $i -lt $Items.Count; $i++) {
        $item = $Items[$i]
        Write-Host ('  {0}. {1} · 本地 {2} / 服务器 {3} · {4}' -f ($i + 1), $item.name, $item.localVersion, $item.remoteVersion, $item.reason)
    }
    Write-Host '  A. 推送全部推荐项'
    Write-Host '  0. 返回主菜单'
    while ($true) {
        $choice = Read-Host '输入编号（多个用逗号分隔），默认 A'
        if ($choice -eq '0') { return }
        if ($choice -eq '' -or $choice -ieq 'A') { return $recommended }
        $chosen = @(); $valid = $true
        foreach ($part in ($choice -split '[,，]')) {
            $index = 0
            if (-not [int]::TryParse($part.Trim(), [ref]$index) -or $index -lt 1 -or $index -gt $Items.Count) { $valid = $false; break }
            $item = $Items[$index - 1]
            if ($item.status -in @('behind', 'error')) { Write-Host $item.reason -ForegroundColor Yellow; $valid = $false; break }
            $chosen += $item.directory
        }
        if ($valid) { return @($chosen | Select-Object -Unique) }
        Write-Host '请重新选择有效的插件编号。' -ForegroundColor Yellow
    }
}

function Invoke-PluginDeployment {
    param([string]$Helper, [string]$Fingerprint, [string]$Requested)
    $temporaryRoot = Join-Path $projectRoot ('.local/plugin-detection-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $temporaryRoot | Out-Null
    $catalogFile = Join-Path $temporaryRoot 'target-catalog.json'
    $comparisonFile = Join-Path $temporaryRoot 'comparison.json'
    $connectionArgs = @('--host', $Server, '--port', "$SSHPort", '--user', $SSHUser, '--fingerprint', $Fingerprint, '--directory', $BackendDirectory)
    function Read-TargetPluginCatalog {
        $raw = & $Helper @connectionArgs --plugin-catalog --plugin-channel $PluginChannel
        if ($LASTEXITCODE -ne 0) { throw '无法核对目标服务器的插件目录，已停止推送。' }
        [IO.File]::WriteAllText($catalogFile, ($raw -join "`n"), [Text.UTF8Encoding]::new($false))
    }
    try {
        Write-Host "正在核对 ${Server}:$SSHPort 的插件市场，通道 $PluginChannel…"
        Read-TargetPluginCatalog
        if ($WithdrawPlugin) {
            $selected = @($Requested)
        } else {
            & node (Join-Path $scriptDirectory 'plugin-tools-v2.cjs') inspect-target $catalogFile $comparisonFile $PluginChannel
            if ($LASTEXITCODE -ne 0) { throw '目标插件目录验签或本地插件比较失败，未上传文件。' }
            $comparison = [IO.File]::ReadAllText($comparisonFile, [Text.Encoding]::UTF8) | ConvertFrom-Json
            foreach ($item in $comparison.plugins) { Write-Host ('{0}：本地 {1} / 服务器 {2} · {3}' -f $item.name, $item.localVersion, $item.remoteVersion, $item.reason) }
            $selected = @(Select-DeploymentPlugin -Items @($comparison.plugins) -Requested $Requested)
        }
        if ($selected.Count -eq 0) { Write-Host '没有选中需要推送的插件，本次未上传。'; return }
        foreach ($name in $selected) {
            $item = if ($WithdrawPlugin) { $null } else { $comparison.plugins | Where-Object { $_.directory -eq $name } }
            if ($item -and $item.status -eq 'same') { Write-Host "$($item.name) 与服务器一致，跳过。"; continue }
            # 每个插件发布前重新读取目录，串行合并，保留其他插件及并发发布保护。
            Read-TargetPluginCatalog
            & ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $scriptDirectory 'Build-Plugin.ps1'), [Text.Encoding]::UTF8))) -Plugin $name -Channel $PluginChannel -CatalogFile $catalogFile -AutoVersion -SkipDeployHelper -Withdraw:$WithdrawPlugin
            $pluginBundle = Join-Path $projectRoot 'dist/autoship-plugins.tar.gz'
            & $Helper @connectionArgs --bundle $pluginBundle --mode plugins
            if ($LASTEXITCODE -ne 0) { throw "插件 $name 未完成推送，已停止后续插件；已成功发布的插件会在下次比较时自动跳过。" }
        }
    } finally {
        $allowedRoot = [IO.Path]::GetFullPath((Join-Path $projectRoot '.local')) + [IO.Path]::DirectorySeparatorChar
        if (-not [IO.Path]::GetFullPath($temporaryRoot).StartsWith($allowedRoot, [StringComparison]::OrdinalIgnoreCase)) { throw '插件临时目录不在指定工作区内，停止清理。' }
        Remove-Item -LiteralPath $temporaryRoot -Recurse -Force
    }
}

if ($Interactive -and -not $Plan) {
    while ($true) {
        Write-Host ''
        Write-Host '选择部署范围：'
        Write-Host '  1. 仅后端'
        Write-Host '  2. 仅前端（公司 Web 工作台）'
        Write-Host '  3. 前后端一起（含新版 Rust 桌面端）'
        Write-Host '  4. 仅推送云舵 Rust 桌面端底座'
        Write-Host '  5. 清除本机 SSH 密码'
        Write-Host '  6. 仅推送独立插件（v2 市场，无需更新桌面主体）'
        Write-Host '  0. 退出'
        $selectedMode = $null
        $selectedPlugin = $Plugin
        try {
            switch (Read-Host '输入选项，默认 3') {
                '1' { $selectedMode = 'backend' }
                '2' { $selectedMode = 'frontend' }
                '3' { $selectedMode = 'all' }
                '' { $selectedMode = 'all' }
                '4' { $selectedMode = 'desktop' }
                '5' { Remove-DeployCredential -Path $credentialPath }
                '6' { $selectedMode = 'plugins' }
                '0' { return }
                default { throw '选项无效，尚未连接服务器。' }
            }
            if ($selectedMode) {
                Invoke-Deployment -Mode $selectedMode -Plugin $selectedPlugin
                Write-Host '本次部署已完成。' -ForegroundColor Green
            }
        } catch {
            Write-Host ("本次操作未完成：" + $_.Exception.Message) -ForegroundColor Red
        }
        [void](Read-Host '按回车返回菜单')
    }
}
Invoke-Deployment -Mode $Mode -Plugin $Plugin
