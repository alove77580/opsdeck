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
    time::Duration,
};
use tokio::io::AsyncReadExt;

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
// 系统目录默认封闭，仅保留 Nginx 配置与 hosts 的必要访问，不允许删除或移动 hosts。
fn checked_file_path(raw: &str, method: &str) -> Result<PathBuf, String> {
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
    if value.is_empty() || path.parent().is_none() {
        if matches!(method, "stat" | "list") {
            return Ok(path);
        }
        return Err("不允许修改文件系统根目录".into());
    }
    let within = |base: &str| value == base || value.starts_with(&format!("{base}/"));
    let components: Vec<_> = value.split('/').collect();
    if components
        .iter()
        .any(|part| matches!(*part, ".ssh" | ".aws" | ".azure" | ".gnupg" | ".kube"))
    {
        return Err("不允许访问本机凭据目录".into());
    }
    #[cfg(windows)]
    {
        if normalized[2.min(normalized.len())..].contains(':')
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
        let windows = std::env::var("SystemRoot")
            .unwrap_or_else(|_| "C:/Windows".into())
            .replace('\\', "/")
            .to_lowercase();
        let windows = windows.trim_end_matches('/');
        let hosts = format!("{windows}/system32/drivers/etc/hosts");
        if value == hosts && matches!(method, "read" | "write" | "stat") {
            return Ok(path);
        }
        if within(windows)
            || within("c:/programdata/microsoft")
            || components
                .iter()
                .any(|p| matches!(*p, "system volume information" | "$recycle.bin"))
        {
            return Err("不允许访问敏感系统目录".into());
        }
    }
    #[cfg(not(windows))]
    {
        if matches!(value, "/etc/hosts" | "/private/etc/hosts")
            && matches!(method, "read" | "write" | "stat")
        {
            return Ok(path);
        }
        let nginx = [
            "/etc/nginx",
            "/private/etc/nginx",
            "/usr/local/nginx",
            "/usr/local/etc/nginx",
            "/opt/homebrew/etc/nginx",
        ];
        if !nginx.iter().any(|base| within(base))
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
            .any(|base| within(base))
        {
            return Err("不允许访问敏感系统目录".into());
        }
    }
    Ok(path)
}

// 可执行程序限定为插件现有能力；进程查询严格限定参数，避免借解释器执行任意代码。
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
            if executable.contains(['/', '\\']) {
                checked_file_path(executable, "stat")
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
    let path = checked_file_path(v["path"].as_str().ok_or("缺少本机路径")?, method)?;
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
            fs::write(path, text).map_err(|_| "写入本机文件失败，请检查权限")?;
            Ok(Value::Null)
        }
        "remove" => {
            fs::remove_file(path).map_err(|_| "删除本机文件失败")?;
            Ok(Value::Null)
        }
        "rename" => {
            let target = checked_file_path(v["target"].as_str().ok_or("缺少目标路径")?, "rename")?;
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
        cmd.current_dir(checked_file_path(cwd, "cwd")?);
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
        fs::write(file, BASE64.encode(bytes)).map_err(|_| "保存加密凭据失败")?;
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
}
