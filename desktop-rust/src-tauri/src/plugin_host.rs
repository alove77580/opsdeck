// 作者：Lethe；创建日期：2026-12-12。
// 通用本机原语，不包含任何插件的业务规则；调用权限由独立插件运行时检查。
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
#[cfg(not(windows))]
use ring::{
    aead,
    rand::{SecureRandom, SystemRandom},
};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::Duration,
};
use tokio::io::AsyncReadExt;

static PROTECTED_ROOTS: OnceLock<Mutex<Vec<PathBuf>>> = OnceLock::new();

/// 注册宿主自身的数据根目录（含基础重定向目录与实际数据目录），禁止插件经 `localSystem` 越权访问。
pub fn set_protected_roots(roots: Vec<PathBuf>) {
    let lock = PROTECTED_ROOTS.get_or_init(|| Mutex::new(Vec::new()));
    if let Ok(mut guard) = lock.lock() {
        *guard = roots;
    }
}

fn current_protected_roots() -> Vec<PathBuf> {
    PROTECTED_ROOTS
        .get()
        .and_then(|lock| lock.lock().ok().map(|g| g.clone()))
        .unwrap_or_default()
}

fn normalize_path_str(raw: &str) -> String {
    let trimmed = raw
        .strip_prefix("\\\\?\\UNC\\")
        .map(|rest| format!("//{rest}"))
        .or_else(|| raw.strip_prefix("\\\\?\\").map(str::to_owned))
        .unwrap_or_else(|| raw.to_owned());
    let normalized = trimmed.replace('\\', "/");
    #[cfg(windows)]
    let normalized = normalized.to_lowercase();
    normalized.trim_end_matches('/').to_owned()
}

/// 将路径或其最长已存在祖先规范化为真实长路径，防止 Windows 8.3 短文件名或联接点绕过黑名单。
fn canonical_compare_value(path: &Path) -> Option<String> {
    let mut existing = path;
    let mut suffix = Vec::new();
    while !existing.exists() {
        if let Some(name) = existing.file_name() {
            suffix.push(name.to_os_string());
        } else {
            return None;
        }
        existing = existing.parent()?;
    }
    let mut resolved = fs::canonicalize(existing).ok()?;
    for part in suffix.into_iter().rev() {
        resolved.push(part);
    }
    Some(normalize_path_str(&resolved.to_string_lossy()))
}

fn is_disallowed_write_extension(path_str: &str) -> bool {
    let name = path_str.rsplit('/').next().unwrap_or(path_str);
    let Some((_, ext)) = name.rsplit_once('.') else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "exe"
            | "dll"
            | "sys"
            | "com"
            | "bat"
            | "cmd"
            | "ps1"
            | "psm1"
            | "vbs"
            | "vbe"
            | "js"
            | "jse"
            | "wsf"
            | "wsh"
            | "scr"
            | "msi"
            | "msp"
            | "hta"
            | "lnk"
            | "sh"
            | "dylib"
            | "so"
    )
}

fn within_base(value: &str, base: &str) -> bool {
    !base.is_empty() && (value == base || value.starts_with(&format!("{base}/")))
}

pub fn checked_path(raw: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(raw);
    if !path.is_absolute()
        || raw.contains('\0')
        || raw.len() > 2000
        || path
            .components()
            .any(|p| matches!(p, std::path::Component::ParentDir))
    {
        return Err("本机路径必须是无上级跳转的绝对路径".into());
    }
    let mut current = PathBuf::new();
    for part in path.components() {
        current.push(part);
        if let Ok(meta) = fs::symlink_metadata(&current) {
            if meta.file_type().is_symlink() {
                return Err("本机路径不允许链接".into());
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    return Err("本机路径不允许重解析点".into());
                }
            }
        }
    }
    Ok(path)
}
// 系统目录与宿主数据目录默认封闭，仅保留 Nginx 配置、hosts 及插件自身数据目录的必要访问。
#[cfg(test)]
fn checked_file_path(raw: &str, method: &str) -> Result<PathBuf, String> {
    checked_file_path_with_scope(raw, method, None, &[])
}

fn checked_file_path_with_scope(
    raw: &str,
    method: &str,
    self_data: Option<&Path>,
    extra_protected: &[PathBuf],
) -> Result<PathBuf, String> {
    #[cfg(target_os = "macos")]
    let mapped = if raw.starts_with("/etc/") {
        format!("/private{raw}")
    } else {
        raw.to_owned()
    };
    #[cfg(target_os = "macos")]
    let raw = mapped.as_str();
    let path = checked_path(raw)?;
    let normalized = raw.replace('\\', "/");
    #[cfg(windows)]
    let normalized = normalized.to_lowercase();
    #[cfg(windows)]
    if normalized.starts_with("//") {
        return Err("不允许设备路径或网络路径".into());
    }
    let value = normalized.trim_end_matches('/');
    let canon_value = canonical_compare_value(&path);
    if let Some(ref canon) = canon_value {
        #[cfg(windows)]
        if canon.starts_with("//") {
            return Err("不允许设备路径或网络路径".into());
        }
    }
    let candidates: Vec<&str> = match canon_value.as_deref() {
        Some(canon) if canon != value => vec![value, canon],
        _ => vec![value],
    };
    if value.is_empty() || path.parent().is_none() {
        if matches!(method, "stat" | "list") {
            return Ok(path);
        }
        return Err("不允许修改文件系统根目录".into());
    }
    if matches!(method, "write" | "rename")
        && candidates.iter().any(|c| is_disallowed_write_extension(c))
    {
        return Err("不允许写入或重命名为可执行脚本或程序文件".into());
    }
    // 检查宿主自身受保护目录（含 vault.key、official-session.enc、registry.json 等），
    // 文件原语仅放行当前插件自己的 data/<id> 目录；exec/cwd 一律禁止进入宿主目录。
    let mut protected_roots = current_protected_roots();
    protected_roots.extend_from_slice(extra_protected);
    if let Some(self_dir) = self_data {
        if let (Some(data_dir), Some(plugins_dir)) = (
            self_dir.parent(),
            self_dir.parent().and_then(Path::parent),
        ) {
            if data_dir.file_name().is_some_and(|n| n == "data")
                && plugins_dir.file_name().is_some_and(|n| n == "plugins-v2")
            {
                if let Some(host_root) = plugins_dir.parent() {
                    protected_roots.push(host_root.to_path_buf());
                }
            }
        }
    }
    let self_bases: Vec<String> = self_data
        .filter(|_| !matches!(method, "exec" | "cwd"))
        .map(|d| {
            let mut list = vec![normalize_path_str(&d.to_string_lossy())];
            if let Some(c) = canonical_compare_value(d) {
                if !list.contains(&c) {
                    list.push(c);
                }
            }
            list
        })
        .unwrap_or_default();
    let in_self = !self_bases.is_empty()
        && candidates
            .iter()
            .all(|c| self_bases.iter().any(|b| within_base(c, b)));
    if !in_self {
        for root in &protected_roots {
            let mut root_bases = vec![normalize_path_str(&root.to_string_lossy())];
            if let Some(c) = canonical_compare_value(root) {
                if !root_bases.contains(&c) {
                    root_bases.push(c);
                }
            }
            if candidates
                .iter()
                .any(|c| root_bases.iter().any(|b| within_base(c, b)))
            {
                return Err("不允许访问云舵宿主数据目录".into());
            }
        }
    }
    for candidate in &candidates {
        let components: Vec<_> = candidate.split('/').collect();
        if components
            .iter()
            .any(|part| matches!(*part, ".ssh" | ".aws" | ".azure" | ".gnupg" | ".kube"))
        {
            return Err("不允许访问本机凭据目录".into());
        }
        #[cfg(windows)]
        {
            if candidate[2.min(candidate.len())..].contains(':')
                || components.iter().any(|part| {
                    part.ends_with('.')
                        || part.ends_with(' ')
                        || matches!(
                            part.split('.').next().unwrap_or(""),
                            "con"
                                | "prn"
                                | "aux"
                                | "nul"
                                | "com1"
                                | "com2"
                                | "com3"
                                | "com4"
                                | "com5"
                                | "com6"
                                | "com7"
                                | "com8"
                                | "com9"
                                | "lpt1"
                                | "lpt2"
                                | "lpt3"
                                | "lpt4"
                                | "lpt5"
                                | "lpt6"
                                | "lpt7"
                                | "lpt8"
                                | "lpt9"
                        )
                })
            {
                return Err("不允许设备路径、网络路径或特殊文件名".into());
            }
            let windows = normalize_path_str(
                &std::env::var("SystemRoot").unwrap_or_else(|_| "C:/Windows".into()),
            );
            let program_data = normalize_path_str(
                &std::env::var("ProgramData").unwrap_or_else(|_| "C:/ProgramData".into()),
            );
            let hosts = format!("{windows}/system32/drivers/etc/hosts");
            if *candidate == hosts && matches!(method, "read" | "write" | "stat") {
                continue;
            }
            if within_base(candidate, &windows)
                || within_base(candidate, &format!("{program_data}/microsoft"))
                || components
                    .iter()
                    .any(|p| matches!(*p, "system volume information" | "$recycle.bin"))
            {
                return Err("不允许访问敏感系统目录".into());
            }
        }
        #[cfg(not(windows))]
        {
            if matches!(*candidate, "/etc/hosts" | "/private/etc/hosts")
                && matches!(method, "read" | "write" | "stat")
            {
                continue;
            }
            let nginx = [
                "/etc/nginx",
                "/private/etc/nginx",
                "/usr/local/nginx",
                "/usr/local/etc/nginx",
                "/opt/homebrew/etc/nginx",
            ];
            if !nginx.iter().any(|base| within_base(candidate, base))
                && [
                    "/etc",
                    "/private/etc",
                    "/private/var/root",
                    "/private/var/db",
                    "/private/var/run",
                    "/System",
                    "/Library",
                    "/bin",
                    "/sbin",
                    "/usr",
                    "/dev",
                    "/proc",
                    "/sys",
                    "/boot",
                    "/root",
                    "/var/run",
                    "/var/db",
                    "/var/root",
                ]
                .iter()
                .any(|base| within_base(candidate, base))
            {
                return Err("不允许访问敏感系统目录".into());
            }
        }
    }
    Ok(path)
}

fn validate_nginx_args(values: &[&str]) -> Result<(), String> {
    let mut i = 0;
    while i < values.len() {
        match values[i] {
            "-t" | "-T" | "-v" | "-V" => i += 1,
            "-s" => {
                let signal = values.get(i + 1).copied().ok_or("Nginx 信号参数缺失")?;
                if !matches!(signal, "reload" | "stop" | "quit" | "reopen") {
                    return Err("Nginx 信号参数不在允许范围".into());
                }
                i += 2;
            }
            "-p" | "-c" | "-e" => {
                let target = values.get(i + 1).copied().ok_or("Nginx 路径参数缺失")?;
                let _ = checked_file_path_with_scope(target, "stat", None, &[])?;
                i += 2;
            }
            _ => return Err("Nginx 参数不在允许范围".into()),
        }
    }
    Ok(())
}

fn is_valid_nginx_binary_path(path: &Path) -> bool {
    let candidate = canonical_compare_value(path)
        .unwrap_or_else(|| normalize_path_str(&path.to_string_lossy()));
    let temp = canonical_compare_value(&std::env::temp_dir())
        .unwrap_or_else(|| normalize_path_str(&std::env::temp_dir().to_string_lossy()));
    if within_base(&candidate, &temp) {
        return false;
    }
    if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        let home_norm = normalize_path_str(&home);
        for sub in ["downloads", "desktop"] {
            if within_base(&candidate, &format!("{home_norm}/{sub}"))
                || within_base(&candidate, &format!("{home_norm}/Downloads"))
                || within_base(&candidate, &format!("{home_norm}/Desktop"))
            {
                return false;
            }
        }
    }
    #[cfg(not(windows))]
    if matches!(
        candidate.as_str(),
        "/usr/sbin/nginx"
            | "/usr/bin/nginx"
            | "/usr/local/bin/nginx"
            | "/usr/local/sbin/nginx"
            | "/opt/homebrew/bin/nginx"
            | "/opt/homebrew/sbin/nginx"
    ) {
        return path.is_file();
    }
    let Some(parent) = path.parent() else {
        return false;
    };
    let has_conf = |dir: &Path| dir.join("conf/nginx.conf").is_file() || dir.join("nginx.conf").is_file();
    let parent_ok = has_conf(parent) || parent.parent().is_some_and(has_conf);
    path.is_file() && parent_ok
}

// 可执行程序限定为插件现有能力；进程查询与 Nginx 参数严格限定，避免借解释器或伪造二进制执行任意代码。
fn checked_executable(executable: &str, args: &[Value]) -> Result<PathBuf, String> {
    let name = executable
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .to_lowercase();
    let values: Vec<&str> = args
        .iter()
        .map(|v| v.as_str().ok_or("进程参数必须为文本"))
        .collect::<Result<_, _>>()?;
    match name.as_str() {
        "nginx" | "nginx.exe" => {
            validate_nginx_args(&values)?;
            if executable.contains(['/', '\\']) {
                let path = checked_file_path_with_scope(executable, "exec", None, &[])?;
                if !is_valid_nginx_binary_path(&path) {
                    return Err("Nginx 可执行路径不在允许范围或缺少配置目录".into());
                }
                Ok(path)
            } else {
                Ok(PathBuf::from(executable))
            }
        }
        "ps" => {
            if values.len() != 4
                || values[0] != "-p"
                || values[2..] != ["-o", "comm="]
                || !valid_pid(values[1])
            {
                return Err("进程查询参数不在允许范围".into());
            }
            #[cfg(windows)]
            return Err("当前平台不允许此程序".into());
            #[cfg(not(windows))]
            Ok(PathBuf::from("/bin/ps"))
        }
        "powershell.exe" => {
            if values.len() != 4 || values[..3] != ["-NoProfile", "-NonInteractive", "-Command"] {
                return Err("进程查询参数不在允许范围".into());
            }
            let pid = values[3]
                .strip_prefix("Get-Process -Id ")
                .and_then(|v| {
                    v.strip_suffix(" -ErrorAction Stop | Select-Object -ExpandProperty Path")
                })
                .ok_or("仅允许查询指定进程路径")?;
            if !valid_pid(pid) {
                return Err("进程编号无效".into());
            }
            #[cfg(windows)]
            {
                Ok(PathBuf::from(
                    std::env::var("SystemRoot").unwrap_or_else(|_| "C:/Windows".into()),
                )
                .join("System32/WindowsPowerShell/v1.0/powershell.exe"))
            }
            #[cfg(not(windows))]
            {
                Err("当前平台不允许此程序".into())
            }
        }
        _ => Err("可执行程序不在本机能力白名单中".into()),
    }
}
fn valid_pid(value: &str) -> bool {
    !value.is_empty()
        && value.bytes().all(|c| c.is_ascii_digit())
        && value.parse::<u32>().is_ok_and(|pid| pid > 0)
}

// 仅判定当前系统唯一的 hosts 文件路径，用于受限按需提权与错误提示。
fn is_hosts_path(raw: &str) -> bool {
    #[cfg(target_os = "macos")]
    let mapped = if raw.starts_with("/etc/") {
        format!("/private{raw}")
    } else {
        raw.to_owned()
    };
    #[cfg(target_os = "macos")]
    let raw = mapped.as_str();
    let normalized = raw.replace('\\', "/");
    #[cfg(windows)]
    let normalized = normalized.to_lowercase();
    let value = normalized.trim_end_matches('/');
    #[cfg(windows)]
    {
        let windows = std::env::var("SystemRoot")
            .unwrap_or_else(|_| "C:/Windows".into())
            .replace('\\', "/")
            .to_lowercase();
        let windows = windows.trim_end_matches('/');
        value == format!("{windows}/system32/drivers/etc/hosts")
    }
    #[cfg(not(windows))]
    {
        matches!(value, "/etc/hosts" | "/private/etc/hosts")
    }
}

fn should_elevate_hosts_write(
    is_hosts: bool,
    err_kind: std::io::ErrorKind,
    allow_elevate: bool,
) -> bool {
    is_hosts && err_kind == std::io::ErrorKind::PermissionDenied && allow_elevate
}

#[cfg(any(windows, test))]
fn ps_quote(raw: &str) -> String {
    // PowerShell 5.1 将弯单引号同样视作单引号分隔符，需一并双写转义。
    let mut out = String::with_capacity(raw.len() + 2);
    out.push('\'');
    for ch in raw.chars() {
        if matches!(ch, '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}') {
            out.push(ch);
        }
        out.push(ch);
    }
    out.push('\'');
    out
}

// 构造固定提权写入脚本：校验暂存文件 SHA-256，原地覆盖 hosts 以保留原有 ACL，并尝试刷新 DNS 缓存。
#[cfg(any(windows, test))]
fn build_elevated_hosts_script(src: &Path, dst: &Path, expected_sha256: &str) -> String {
    let src_text = src.to_string_lossy().replace('/', "\\");
    let dst_text = dst.to_string_lossy().replace('/', "\\");
    format!(
        "$ErrorActionPreference = 'Stop'\n\
try {{\n\
  $src = {src}\n\
  $dst = {dst}\n\
  $expected = {expected}\n\
  $bytes = [System.IO.File]::ReadAllBytes($src)\n\
  $sha = [System.Security.Cryptography.SHA256]::Create()\n\
  try {{\n\
    $actual = [System.BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '').ToLowerInvariant()\n\
  }} finally {{\n\
    $sha.Dispose()\n\
  }}\n\
  if ($actual -ne $expected) {{ exit 3 }}\n\
  if ([System.IO.File]::Exists($dst)) {{\n\
    $attr = [System.IO.File]::GetAttributes($dst)\n\
    if ($attr -band [System.IO.FileAttributes]::ReadOnly) {{\n\
      [System.IO.File]::SetAttributes($dst, ($attr -band (-bnot [System.IO.FileAttributes]::ReadOnly)))\n\
    }}\n\
  }}\n\
  $fs = [System.IO.File]::Open($dst, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::Write, [System.IO.FileShare]::Read)\n\
  try {{\n\
    $fs.SetLength(0)\n\
    $fs.Write($bytes, 0, $bytes.Length)\n\
    $fs.Flush($true)\n\
  }} finally {{\n\
    $fs.Dispose()\n\
  }}\n\
  try {{ Clear-DnsClientCache -ErrorAction SilentlyContinue }} catch {{}}\n\
  exit 0\n\
}} catch {{\n\
  exit 2\n\
}}",
        src = ps_quote(&src_text),
        dst = ps_quote(&dst_text),
        expected = ps_quote(expected_sha256),
    )
}

#[cfg(windows)]
fn to_wide_null(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn encode_ps_command(script: &str) -> String {
    let mut bytes = Vec::with_capacity(script.len() * 2);
    for unit in script.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    BASE64.encode(bytes)
}

// 仅在普通写入系统 hosts 出现权限不足时，通过 ShellExecuteExW(runas) 按需弹一次 UAC 授权。
#[cfg(windows)]
fn write_hosts_elevated(dst: &Path, text: &str, data: &Path) -> Result<(), String> {
    use std::io::Write;
    const SEE_MASK_NOCLOSEPROCESS: u32 = 0x0000_0040;
    const SW_HIDE: i32 = 0;
    const WAIT_OBJECT_0: u32 = 0;
    const WAIT_TIMEOUT: u32 = 0x0000_0102;
    const ERROR_CANCELLED: i32 = 1223;

    #[repr(C)]
    struct ShellExecuteInfoW {
        cb_size: u32,
        f_mask: u32,
        hwnd: *mut std::ffi::c_void,
        lp_verb: *const u16,
        lp_file: *const u16,
        lp_parameters: *const u16,
        lp_directory: *const u16,
        n_show: i32,
        h_inst_app: *mut std::ffi::c_void,
        lp_id_list: *mut std::ffi::c_void,
        lp_class: *const u16,
        hkey_class: *mut std::ffi::c_void,
        dw_hot_key: u32,
        h_icon_or_monitor: *mut std::ffi::c_void,
        h_process: *mut std::ffi::c_void,
    }
    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteExW(exec_info: *mut ShellExecuteInfoW) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn WaitForSingleObject(handle: *mut std::ffi::c_void, milliseconds: u32) -> u32;
        fn GetExitCodeProcess(handle: *mut std::ffi::c_void, exit_code: *mut u32) -> i32;
        fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
    }
    struct StageCleanup(PathBuf);
    impl Drop for StageCleanup {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
        }
    }
    struct HandleGuard(*mut std::ffi::c_void);
    impl Drop for HandleGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
    }

    if !is_hosts_path(&dst.to_string_lossy()) {
        return Err("仅允许对系统 hosts 文件执行按需提权写入".into());
    }
    fs::create_dir_all(data).map_err(|_| "创建 hosts 暂存目录失败")?;
    let stage = data.join(format!("hosts-stage-{}.tmp", uuid::Uuid::new_v4().simple()));
    let stage_str = stage.to_str().ok_or("hosts 暂存路径无效")?;
    checked_path(stage_str)?;
    let _cleanup = StageCleanup(stage.clone());
    {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&stage)
            .map_err(|_| "创建 hosts 暂存文件失败")?;
        file.write_all(text.as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|_| "写入 hosts 暂存文件失败")?;
    }
    let expected = crate::plugin_package::hash(text.as_bytes());
    let script = build_elevated_hosts_script(&stage, dst, &expected);
    let encoded = encode_ps_command(&script);
    let ps_exe = PathBuf::from(std::env::var("SystemRoot").unwrap_or_else(|_| "C:/Windows".into()))
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let verb = to_wide_null("runas");
    let file = to_wide_null(&ps_exe.to_string_lossy());
    let params = to_wide_null(&format!(
        "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand {encoded}"
    ));
    let mut info = ShellExecuteInfoW {
        cb_size: std::mem::size_of::<ShellExecuteInfoW>() as u32,
        f_mask: SEE_MASK_NOCLOSEPROCESS,
        hwnd: std::ptr::null_mut(),
        lp_verb: verb.as_ptr(),
        lp_file: file.as_ptr(),
        lp_parameters: params.as_ptr(),
        lp_directory: std::ptr::null(),
        n_show: SW_HIDE,
        h_inst_app: std::ptr::null_mut(),
        lp_id_list: std::ptr::null_mut(),
        lp_class: std::ptr::null(),
        hkey_class: std::ptr::null_mut(),
        dw_hot_key: 0,
        h_icon_or_monitor: std::ptr::null_mut(),
        h_process: std::ptr::null_mut(),
    };
    let ok = unsafe { ShellExecuteExW(&mut info) };
    if ok == 0 {
        return match std::io::Error::last_os_error().raw_os_error() {
            Some(ERROR_CANCELLED) => Err("已取消管理员授权，本机 hosts 未修改".into()),
            Some(code) => Err(format!("请求管理员权限写入 hosts 失败（错误码 {code}）")),
            None => Err("请求管理员权限写入 hosts 失败".into()),
        };
    }
    if info.h_process.is_null() {
        return Err("无法确认管理员写入 hosts 的执行结果".into());
    }
    let _handle = HandleGuard(info.h_process);
    let wait_res = unsafe { WaitForSingleObject(info.h_process, 60_000) };
    if wait_res == WAIT_TIMEOUT {
        return Err("等待管理员写入 hosts 超时".into());
    }
    if wait_res != WAIT_OBJECT_0 {
        return Err("等待管理员写入 hosts 状态异常".into());
    }
    let mut exit_code: u32 = 1;
    let code_ok = unsafe { GetExitCodeProcess(info.h_process, &mut exit_code) };
    if code_ok == 0 {
        return Err("读取管理员写入 hosts 结果失败".into());
    }
    match exit_code {
        0 => Ok(()),
        3 => Err("hosts 临时内容校验失败，已中止写入".into()),
        _ => Err(format!("管理员写入 hosts 失败（退出码 {exit_code}）")),
    }
}

pub fn files(method: &str, v: &Value, data: &Path) -> Result<Value, String> {
    if method == "paths" {
        let legacy = data
            .parent()
            .and_then(Path::parent)
            .and_then(Path::parent)
            .ok_or("插件数据路径无效")?
            .join("plugin-data")
            .join(data.file_name().ok_or("插件数据路径无效")?);
        return Ok(
            json!({"platform":std::env::consts::OS,"data":data,"legacyData":legacy,"home":std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap_or_default(),"systemRoot":std::env::var("SystemRoot").unwrap_or_default()}),
        );
    }
    let raw_path = v["path"].as_str().ok_or("缺少本机路径")?;
    let path = checked_file_path_with_scope(raw_path, method, Some(data), &[])?;
    match method {
        "stat" => match fs::metadata(&path) {
            Ok(m) => {
                Ok(json!({"exists":true,"file":m.is_file(),"directory":m.is_dir(),"size":m.len()}))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({"exists":false})),
            Err(_) => Err("读取文件属性失败".into()),
        },
        "read" => {
            use std::io::{Read, Seek, SeekFrom};
            let mut file = fs::File::open(path).map_err(|_| "读取本机文件失败")?;
            let len = file.metadata().map_err(|_| "读取文件大小失败")?.len();
            let tail = v["tailBytes"].as_u64().unwrap_or(0).min(4 * 1024 * 1024);
            if tail > 0 {
                file.seek(SeekFrom::Start(len.saturating_sub(tail)))
                    .map_err(|_| "读取尾部失败")?;
            } else if len > 4 * 1024 * 1024 {
                return Err("本机文件超过读取限制".into());
            }
            let mut raw = Vec::new();
            file.take(4 * 1024 * 1024 + 1)
                .read_to_end(&mut raw)
                .map_err(|_| "读取文件失败")?;
            Ok(json!({"content":String::from_utf8_lossy(&raw)}))
        }
        "list" => {
            let mut entries = Vec::new();
            for item in fs::read_dir(path)
                .map_err(|_| "读取本机目录失败")?
                .take(2000)
            {
                let e = item.map_err(|_| "读取目录项失败")?;
                let m = e.file_type().map_err(|_| "读取目录项属性失败")?;
                entries.push(json!({"name":e.file_name().to_string_lossy(),"path":e.path(),"file":m.is_file(),"directory":m.is_dir()}));
            }
            Ok(json!(entries))
        }
        "mkdir" => {
            fs::create_dir_all(path).map_err(|_| "创建本机目录失败")?;
            Ok(Value::Null)
        }
        "write" => {
            let text = v["content"].as_str().ok_or("缺少文件内容")?;
            if text.len() > 4 * 1024 * 1024 {
                return Err("本机写入内容过大".into());
            }
            let hosts_target = is_hosts_path(raw_path);
            let allow_elevate = v["elevate"].as_bool().unwrap_or(true);
            match fs::write(&path, text) {
                Ok(()) => Ok(Value::Null),
                Err(err)
                    if should_elevate_hosts_write(hosts_target, err.kind(), allow_elevate) =>
                {
                    #[cfg(windows)]
                    {
                        write_hosts_elevated(&path, text, data)?;
                        Ok(json!({"elevated": true}))
                    }
                    #[cfg(not(windows))]
                    {
                        Err("写入本机 hosts 需要管理员权限，请使用管理员权限运行或手动修改".into())
                    }
                }
                Err(err)
                    if hosts_target && err.kind() == std::io::ErrorKind::PermissionDenied =>
                {
                    Err("写入本机 hosts 需要管理员权限".into())
                }
                Err(_) => Err("写入本机文件失败，请检查权限".into()),
            }
        }
        "remove" => {
            fs::remove_file(path).map_err(|_| "删除本机文件失败")?;
            Ok(Value::Null)
        }
        "rename" => {
            let target = checked_file_path_with_scope(
                v["target"].as_str().ok_or("缺少目标路径")?,
                "rename",
                Some(data),
                &[],
            )?;
            if target.exists() {
                return Err("目标文件已经存在".into());
            }
            fs::rename(path, target).map_err(|_| "重命名本机文件失败")?;
            Ok(Value::Null)
        }
        _ => Err("本机文件原语不存在".into()),
    }
}
pub async fn exec(v: &Value) -> Result<Value, String> {
    let executable = v["executable"].as_str().ok_or("缺少可执行文件")?;
    let args = v["args"].as_array().ok_or("进程参数必须是数组")?;
    if args.len() > 64 || executable.len() > 2000 {
        return Err("进程参数过多".into());
    }
    let executable = checked_executable(executable, args)?;
    let mut cmd = tokio::process::Command::new(executable);
    for arg in args {
        let arg = arg.as_str().ok_or("进程参数必须为文本")?;
        if arg.len() > 8192 {
            return Err("进程参数过长".into());
        }
        cmd.arg(arg);
    }
    if let Some(cwd) = v["cwd"].as_str() {
        cmd.current_dir(checked_file_path_with_scope(cwd, "cwd", None, &[])?);
    }
    #[cfg(windows)]
    {
        cmd.creation_flags(0x08000000);
    }
    cmd.stdin(std::process::Stdio::null());
    if v["detach"] == true {
        cmd.stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        let mut child = cmd.spawn().map_err(|_| "启动本机进程失败")?;
        let pid = child.id();
        tauri::async_runtime::spawn(async move {
            let _ = child.wait().await;
        });
        return Ok(json!({"code":0,"pid":pid,"stdout":"","stderr":""}));
    }
    cmd.kill_on_drop(true)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let mut child = cmd.spawn().map_err(|_| "启动本机进程失败")?;
    let stdout = child.stdout.take().ok_or("进程输出不可用")?;
    let stderr = child.stderr.take().ok_or("进程错误输出不可用")?;
    let read = |pipe: tokio::io::Take<_>| async move {
        let mut bytes = Vec::new();
        let mut pipe = pipe;
        pipe.read_to_end(&mut bytes).await.map(|_| bytes)
    };
    let out = read(stdout.take(1024 * 1024 + 1));
    // 分开声明以保留标准输出与标准错误的不同管道类型。
    let err = async move {
        let mut bytes = Vec::new();
        stderr
            .take(1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .await
            .map(|_| bytes)
    };
    let run = async {
        let (status, out, err) = tokio::join!(child.wait(), out, err);
        Ok::<_, String>((
            status.map_err(|_| "等待本机进程失败")?,
            out.map_err(|_| "读取进程输出失败")?,
            err.map_err(|_| "读取进程错误失败")?,
        ))
    };
    let (status, out, err) = tokio::time::timeout(
        Duration::from_secs(v["timeoutSeconds"].as_u64().unwrap_or(15).clamp(1, 30)),
        run,
    )
    .await
    .map_err(|_| "本机进程执行超时")??;
    if out.len() > 1024 * 1024 || err.len() > 1024 * 1024 {
        return Err("本机进程输出过大".into());
    }
    Ok(
        json!({"code":status.code(),"stdout":String::from_utf8_lossy(&out),"stderr":String::from_utf8_lossy(&err)}),
    )
}

// Windows 使用当前用户 DPAPI；其他系统使用仅当前用户可读的随机主密钥和认证加密。
#[cfg(windows)]
fn protect(raw: &[u8], decrypt: bool) -> Result<Vec<u8>, String> {
    #[repr(C)]
    struct Blob {
        len: u32,
        data: *mut u8,
    }
    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            a: *const Blob,
            b: *const u16,
            c: *const Blob,
            d: *mut std::ffi::c_void,
            e: *mut std::ffi::c_void,
            f: u32,
            g: *mut Blob,
        ) -> i32;
        fn CryptUnprotectData(
            a: *const Blob,
            b: *mut *mut u16,
            c: *const Blob,
            d: *mut std::ffi::c_void,
            e: *mut std::ffi::c_void,
            f: u32,
            g: *mut Blob,
        ) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(p: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
    }
    let input = Blob {
        len: raw.len() as u32,
        data: raw.as_ptr() as *mut u8,
    };
    let mut output = Blob {
        len: 0,
        data: std::ptr::null_mut(),
    };
    unsafe {
        let ok = if decrypt {
            CryptUnprotectData(
                &input,
                std::ptr::null_mut(),
                std::ptr::null(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                1,
                &mut output,
            )
        } else {
            CryptProtectData(
                &input,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                1,
                &mut output,
            )
        };
        if ok == 0 {
            return Err("本机凭据保护失败".into());
        }
        let bytes = std::slice::from_raw_parts(output.data, output.len as usize).to_vec();
        LocalFree(output.data.cast());
        Ok(bytes)
    }
}
pub fn secret(root: &Path, file: &Path, method: &str, value: &Value) -> Result<Value, String> {
    if method == "remove" {
        if file.exists() {
            fs::remove_file(file).map_err(|_| "删除凭据失败")?;
        }
        return Ok(Value::Null);
    }
    if method == "get" && !file.exists() {
        return Ok(Value::Null);
    }
    fs::create_dir_all(file.parent().ok_or("凭据路径无效")?).map_err(|_| "创建凭据目录失败")?;
    #[cfg(not(windows))]
    let key = {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let path = root.join("vault.key");
        if !path.exists() {
            let mut key = [0; 32];
            SystemRandom::new()
                .fill(&mut key)
                .map_err(|_| "生成凭据密钥失败")?;
            let mut f = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .mode(0o600)
                .open(&path)
                .map_err(|_| "创建凭据密钥失败")?;
            f.write_all(&key).map_err(|_| "保存凭据密钥失败")?;
        }
        let raw = fs::read(path).map_err(|_| "读取凭据密钥失败")?;
        aead::LessSafeKey::new(
            aead::UnboundKey::new(&aead::AES_256_GCM, &raw).map_err(|_| "凭据密钥无效")?,
        )
    };
    let _ = root;
    if method == "set" {
        let raw = value["data"].as_str().ok_or("凭据必须是文本")?.as_bytes();
        if raw.len() > 16384 {
            return Err("凭据过长".into());
        }
        #[cfg(windows)]
        let bytes = protect(raw, false)?;
        #[cfg(not(windows))]
        let bytes = {
            let mut nonce = [0; 12];
            SystemRandom::new()
                .fill(&mut nonce)
                .map_err(|_| "生成凭据随机数失败")?;
            let mut data = raw.to_vec();
            key.seal_in_place_append_tag(
                aead::Nonce::assume_unique_for_key(nonce),
                aead::Aad::from(file.to_string_lossy().as_bytes()),
                &mut data,
            )
            .map_err(|_| "加密凭据失败")?;
            [nonce.to_vec(), data].concat()
        };
        let tmp = file.with_file_name(format!(
            "{}.{}.tmp",
            file.file_name().and_then(|s| s.to_str()).unwrap_or("secret"),
            uuid::Uuid::new_v4().simple()
        ));
        let encoded = BASE64.encode(bytes);
        #[cfg(not(windows))]
        let write_result = {
            use std::io::Write;
            use std::os::unix::fs::OpenOptionsExt;
            fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .mode(0o600)
                .open(&tmp)
                .and_then(|mut f| f.write_all(encoded.as_bytes()).and_then(|()| f.sync_all()))
        };
        #[cfg(windows)]
        let write_result = fs::write(&tmp, encoded.as_bytes());
        if write_result
            .and_then(|()| fs::rename(&tmp, file))
            .is_err()
        {
            let _ = fs::remove_file(&tmp);
            return Err("保存加密凭据失败".into());
        }
        Ok(Value::Null)
    } else if method == "get" {
        let raw = fs::read(file).map_err(|_| "读取凭据失败")?;
        let bytes = BASE64.decode(raw).map_err(|_| "凭据损坏")?;
        #[cfg(windows)]
        let plain = protect(&bytes, true)?;
        #[cfg(not(windows))]
        let plain = {
            if bytes.len() < 28 {
                return Err("凭据损坏".into());
            }
            let nonce: [u8; 12] = bytes[..12].try_into().map_err(|_| "凭据损坏")?;
            let mut data = bytes[12..].to_vec();
            key.open_in_place(
                aead::Nonce::assume_unique_for_key(nonce),
                aead::Aad::from(file.to_string_lossy().as_bytes()),
                &mut data,
            )
            .map_err(|_| "解密凭据失败")?
            .to_vec()
        };
        Ok(json!(String::from_utf8(plain).map_err(|_| "凭据编码损坏")?))
    } else {
        Err("凭据原语不存在".into())
    }
}

#[cfg(test)]
mod boundary_tests {
    use super::*;
    #[test]
    fn executable_allowlist_and_query_arguments() {
        for program in ["cmd.exe", "sh", "bash", "python", "node", "pwsh.exe"] {
            assert!(checked_executable(program, &[]).is_err());
        }
        assert!(checked_executable("nginx", &[]).is_ok());
        assert!(checked_executable("nginx", &[json!("-g"), json!("daemon off;")]).is_err());
        assert!(checked_executable("nginx", &[json!("-s"), json!("bad")]).is_err());
        assert!(checked_executable(
            &std::env::temp_dir().join("nginx.exe").to_string_lossy(),
            &[]
        )
        .is_err());
        assert!(checked_executable(
            "powershell.exe",
            &[json!("-Command"), json!("Remove-Item C:/")]
        )
        .is_err());
        assert!(checked_executable(
            "powershell.exe",
            &[
                json!("-NoProfile"),
                json!("-NonInteractive"),
                json!("-Command"),
                json!(
                    "Get-Process -Id 1;calc -ErrorAction Stop | Select-Object -ExpandProperty Path"
                )
            ]
        )
        .is_err());
        assert!(checked_executable(
            "ps",
            &[json!("-p"), json!("1;sh"), json!("-o"), json!("comm=")]
        )
        .is_err());
        #[cfg(windows)]
        assert!(checked_executable(
            "powershell.exe",
            &[
                json!("-NoProfile"),
                json!("-NonInteractive"),
                json!("-Command"),
                json!("Get-Process -Id 123 -ErrorAction Stop | Select-Object -ExpandProperty Path")
            ]
        )
        .unwrap()
        .ends_with("powershell.exe"));
        #[cfg(not(windows))]
        assert_eq!(
            checked_executable(
                "ps",
                &[json!("-p"), json!("123"), json!("-o"), json!("comm=")]
            )
            .unwrap(),
            PathBuf::from("/bin/ps")
        );
    }
    #[test]
    fn sensitive_paths_and_nginx_compatibility() {
        assert!(checked_file_path("relative/path", "read").is_err());
        let home = std::env::temp_dir();
        assert!(checked_file_path(home.join("../escape").to_str().unwrap(), "read").is_err());
        assert!(checked_file_path(home.join(".ssh/id_rsa").to_str().unwrap(), "read").is_err());
        // 宿主受保护目录除当前插件自身 data/<id> 外一律拒绝读写，且禁止写入可执行文件扩展名。
        let host_root = home.join(format!("opsdeck-host-{}", uuid::Uuid::new_v4()));
        let self_data = host_root.join("plugins-v2/data/nginx-manager");
        let other_data = host_root.join("plugins-v2/data/ai-usage");
        assert!(checked_file_path_with_scope(
            host_root.join("vault.key").to_str().unwrap(),
            "read",
            Some(&self_data),
            std::slice::from_ref(&host_root)
        )
        .is_err());
        assert!(checked_file_path_with_scope(
            host_root.join("official-session.enc").to_str().unwrap(),
            "read",
            Some(&self_data),
            std::slice::from_ref(&host_root)
        )
        .is_err());
        assert!(checked_file_path_with_scope(
            other_data.join("http-proxy.json").to_str().unwrap(),
            "read",
            Some(&self_data),
            std::slice::from_ref(&host_root)
        )
        .is_err());
        assert!(checked_file_path_with_scope(
            self_data.join("backups/nginx.conf").to_str().unwrap(),
            "write",
            Some(&self_data),
            std::slice::from_ref(&host_root)
        )
        .is_ok());
        assert!(checked_file_path_with_scope(
            self_data.join("evil.exe").to_str().unwrap(),
            "write",
            Some(&self_data),
            std::slice::from_ref(&host_root)
        )
        .is_err());
        assert!(checked_file_path_with_scope(
            self_data.join("backups").to_str().unwrap(),
            "cwd",
            Some(&self_data),
            std::slice::from_ref(&host_root)
        )
        .is_err());
        #[cfg(windows)]
        {
            assert!(checked_file_path("C:/Windows/System32/config/SAM", "read").is_err());
            assert!(checked_file_path("C:/Windows/System32/drivers/etc/hosts", "write").is_ok());
            assert!(checked_file_path("C:/Windows/System32/drivers/etc/hosts", "remove").is_err());
            assert!(checked_file_path("C:/nginx/conf/nginx.conf", "write").is_ok());
            assert!(checked_file_path("C:/nginx/secret:stream", "write").is_err());
            assert!(checked_file_path("C:/nginx/NUL", "write").is_err());
            assert!(checked_file_path("C:/nginx/COM9.log", "write").is_err());
            assert!(checked_file_path("//localhost/share/", "list").is_err());
            assert!(checked_file_path("C:/Windows./win.ini", "read").is_err());
            assert!(checked_file_path("C:/", "write").is_err());
            assert!(checked_file_path("C:/", "list").is_ok());
            assert!(checked_file_path("\\\\localhost/share/file", "read").is_err());
        }
        #[cfg(not(windows))]
        {
            assert!(checked_file_path("/etc/passwd", "read").is_err());
            assert!(checked_file_path("/dev/null", "write").is_err());
            assert!(checked_file_path("/etc/nginx/conf.d/site.conf", "write").is_ok());
            assert!(checked_file_path("/usr/local/nginx/logs/error.log", "read").is_ok());
            assert!(checked_file_path("/", "remove").is_err());
        }
    }
    #[test]
    fn file_operations_reject_sensitive_rename_target() {
        #[cfg(windows)]
        let base = std::env::temp_dir();
        #[cfg(not(windows))]
        let base = std::env::temp_dir().canonicalize().unwrap();
        let temp = base.join(format!("opsdeck-boundary-{}", uuid::Uuid::new_v4()));
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(temp.clone());
        fs::create_dir_all(&temp).unwrap();
        let path = temp.join("nginx.conf");
        let data = temp.join("data");
        assert!(files("write", &json!({"path":path,"content":"原配置"}), &data).is_ok());
        #[cfg(windows)]
        let target = "C:/Windows/System32/drivers/etc/hosts";
        #[cfg(not(windows))]
        let target = "/etc/hosts";
        assert!(files("rename", &json!({"path":path,"target":target}), &data).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "原配置");
        fs::remove_dir_all(&temp).unwrap();
    }
    #[test]
    fn gateway_csp_matches_config_and_needed_sources() {
        let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["app"]["security"]["csp"], crate::gateway::MAIN_CSP);
        for directive in [
            "connect-src 'self' ws://127.0.0.1:* ipc: http://ipc.localhost",
            "frame-src 'none'",
            "object-src 'none'",
            "script-src 'self'",
        ] {
            assert!(crate::gateway::MAIN_CSP.contains(directive));
        }
        assert!(!crate::gateway::MAIN_CSP.contains("https:"));
    }
    #[test]
    fn hosts_elevation_guards_and_script() {
        assert!(should_elevate_hosts_write(
            true,
            std::io::ErrorKind::PermissionDenied,
            true
        ));
        assert!(!should_elevate_hosts_write(
            false,
            std::io::ErrorKind::PermissionDenied,
            true
        ));
        assert!(!should_elevate_hosts_write(
            true,
            std::io::ErrorKind::NotFound,
            true
        ));
        assert!(!should_elevate_hosts_write(
            true,
            std::io::ErrorKind::PermissionDenied,
            false
        ));
        #[cfg(windows)]
        {
            assert!(is_hosts_path("C:/Windows/System32/drivers/etc/hosts"));
            assert!(is_hosts_path(
                "c:\\windows\\System32\\Drivers\\etc\\HOSTS"
            ));
            assert!(!is_hosts_path("C:/nginx/conf/nginx.conf"));
        }
        #[cfg(not(windows))]
        {
            assert!(is_hosts_path("/etc/hosts"));
            assert!(is_hosts_path("/private/etc/hosts"));
            assert!(!is_hosts_path("/etc/nginx/conf.d/site.conf"));
        }
        let script = build_elevated_hosts_script(
            Path::new("C:/tmp/it's/hosts-stage.tmp"),
            Path::new("C:/Windows/System32/drivers/etc/hosts"),
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        );
        assert!(script.contains("'C:\\tmp\\it''s\\hosts-stage.tmp'"));
        assert!(script.contains("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"));
        assert!(script.contains("FileMode]::OpenOrCreate"));
        assert!(script.contains("Clear-DnsClientCache"));
        assert_eq!(ps_quote("a'b\u{2019}c"), "'a''b\u{2019}\u{2019}c'");
    }
}
