# 作者：Lethe；创建日期：2026-12-02。
function Get-DeployCredentialPath {
    param([string]$Server, [int]$Port, [string]$User)
    $identity = @($Server.Trim().ToLowerInvariant(), [string]$Port, $User) | ConvertTo-Json -Compress
    $hasher = [Security.Cryptography.SHA256]::Create()
    try { $name = [BitConverter]::ToString($hasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($identity))).Replace('-', '').ToLowerInvariant() }
    finally { $hasher.Dispose() }
    # 放在当前用户的本地应用数据目录，避免随工作区打包或提交到 Git。
    $directory = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'OpsDeck/deploy/ssh-credentials'
    return Join-Path $directory ($name + '.json')
}

function Get-DeployCredential {
    param([string]$Path, [string]$Fingerprint)
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT -or -not (Test-Path -LiteralPath $Path)) { return $null }
    try {
        $saved = [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) | ConvertFrom-Json
        if ($saved.version -ne 1 -or $saved.fingerprint -cne $Fingerprint -or $saved.password -isnot [string]) { throw '本机凭据记录无效' }
        $password = ConvertTo-SecureString -String $saved.password -ErrorAction Stop
        if ($password.Length -eq 0) { $password.Dispose(); throw '本机凭据为空' }
        return $password
    } catch {
        Write-Warning '本机 SSH 密码无法读取或与当前主机不匹配，本次请重新输入；成功部署后会更新保存。'
        return $null
    }
}

function Save-DeployCredential {
    param([string]$Path, [string]$Fingerprint, [Security.SecureString]$Password)
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { throw '自动保存 SSH 密码仅支持 Windows，未写入密码文件。' }
    if (-not $Password -or $Password.Length -eq 0) { throw '不能保存空的 SSH 密码。' }
    # 不指定自建密钥，使用 Windows DPAPI；解密绑定当前电脑和 Windows 用户。
    $record = @{ version = 1; fingerprint = $Fingerprint; password = (ConvertFrom-SecureString -SecureString $Password -ErrorAction Stop) }
    $directory = Split-Path -Parent $Path
    [IO.Directory]::CreateDirectory($directory) | Out-Null
    $temporary = Join-Path $directory ([Guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::WriteAllText($temporary, ($record | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
        Move-Item -LiteralPath $temporary -Destination $Path -Force
    } finally {
        if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force }
    }
}

function Remove-DeployCredential {
    param([string]$Path)
    if (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path -Force }
    Write-Host '已清除当前服务器与账号的本机 SSH 密码，下次部署会重新询问。'
}
