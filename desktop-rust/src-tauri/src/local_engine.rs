// 作者：Lethe；创建日期：2026-12-14。
// 本机引擎 Sidecar 生命周期管理：动态空闲端口握手、高熵内存令牌与防僵尸进程停机。
use ring::rand::{SecureRandom, SystemRandom};
use std::{
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc,
    time::{Duration, Instant},
};
use tauri::Manager;
use url::Url;

const READY_PREFIX: &str = "AUTOSHIP_READY ";
const STARTUP_TIMEOUT: Duration = Duration::from_secs(15);
const STOP_TIMEOUT: Duration = Duration::from_secs(3);

#[cfg(target_os = "windows")]
const ENGINE_BINARY_NAME: &str = "autoship-engine.exe";
#[cfg(not(target_os = "windows"))]
const ENGINE_BINARY_NAME: &str = "autoship-engine";

pub struct LocalEngine {
    origin: String,
    token: String,
    child: Child,
    stdin: Option<ChildStdin>,
}

impl LocalEngine {
    /// 启动本机 Go 引擎子进程并等待标准输出握手行 `AUTOSHIP_READY http://127.0.0.1:<port>`。
    pub fn start(app: &tauri::AppHandle, data_dir: &Path) -> Result<Self, String> {
        let binary = find_engine_binary(app)?;
        let engine_data_dir = data_dir.join("local-engine");
        std::fs::create_dir_all(&engine_data_dir)
            .map_err(|_| "无法创建本机引擎数据目录，请检查磁盘权限".to_string())?;

        let token = generate_local_token()?;
        let mut command = Command::new(&binary);
        command
            .env("AUTOSHIP_LISTEN", "127.0.0.1:0")
            .env("AUTOSHIP_DATA_DIR", &engine_data_dir)
            .env("AUTOSHIP_EXIT_ON_STDIN_EOF", "1")
            .env("AUTOSHIP_LOCAL_TOKEN", &token)
            .env(
                "AUTOSHIP_LICENSE_PUBLIC_KEY_FILE",
                data_dir.join("license-issuer.pem"),
            )
            .env_remove("AUTOSHIP_LICENSE_PUBLIC_KEY")
            .env_remove("AUTOSHIP_ADMIN_PASSWORD")
            .env_remove("AUTOSHIP_ADMIN_PASSWORD_FILE")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }

        let mut child = command
            .spawn()
            .map_err(|err| format!("无法启动本机引擎（{}）：{}", binary.display(), err))?;
        let stdin = child.stdin.take();
        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill();
            let _ = child.wait();
            return Err("无法读取本机引擎启动输出".into());
        };

        let (tx, rx) = mpsc::channel::<Result<String, String>>();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line = String::new();
            let mut sent = false;
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) => {
                        if !sent {
                            let _ =
                                tx.send(Err("本机引擎启动后提前退出，请检查端口或数据目录".into()));
                        }
                        break;
                    }
                    Ok(_) => {
                        if !sent {
                            if let Some(origin) = parse_ready_origin(&line) {
                                let _ = tx.send(Ok(origin));
                                sent = true;
                            }
                        }
                    }
                    Err(_) => {
                        if !sent {
                            let _ = tx.send(Err("读取本机引擎启动状态失败".into()));
                        }
                        break;
                    }
                }
            }
        });

        let origin = match rx.recv_timeout(STARTUP_TIMEOUT) {
            Ok(Ok(origin)) => origin,
            Ok(Err(message)) => {
                drop(stdin);
                let _ = child.kill();
                let _ = child.wait();
                return Err(message);
            }
            Err(_) => {
                drop(stdin);
                let _ = child.kill();
                let _ = child.wait();
                return Err("本机引擎启动超时（15 秒），请重试或检查杀毒软件拦截".into());
            }
        };

        Ok(Self {
            origin,
            token,
            child,
            stdin,
        })
    }

    pub fn origin(&self) -> &str {
        &self.origin
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    pub fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// 优雅停机：先关闭标准输入触发引擎 EOF 停机，超时后强制结束，避免残留僵尸进程。
    pub fn stop(&mut self) {
        self.stdin.take();
        let deadline = Instant::now() + STOP_TIMEOUT;
        while Instant::now() < deadline {
            match self.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => std::thread::sleep(Duration::from_millis(50)),
                Err(_) => break,
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for LocalEngine {
    fn drop(&mut self) {
        self.stop();
    }
}

/// 生成 32 字节高熵随机十六进制令牌，仅保存在内存中，绝不写入磁盘或日志。
pub fn generate_local_token() -> Result<String, String> {
    let rng = SystemRandom::new();
    let mut bytes = [0u8; 32];
    rng.fill(&mut bytes)
        .map_err(|_| "无法生成本机安全令牌".to_string())?;
    let mut out = String::with_capacity(64);
    for byte in bytes {
        use std::fmt::Write;
        let _ = write!(&mut out, "{byte:02x}");
    }
    Ok(out)
}

/// 解析引擎标准输出中的 `AUTOSHIP_READY http://127.0.0.1:<port>` 握手行，仅接受回环地址。
pub fn parse_ready_origin(line: &str) -> Option<String> {
    let rest = line.trim().strip_prefix(READY_PREFIX)?.trim();
    let url = Url::parse(rest).ok()?;
    if url.scheme() != "http"
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let host = url.host_str()?;
    let is_loopback = host.eq_ignore_ascii_case("localhost")
        || host
            .trim_matches(|c| c == '[' || c == ']')
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    if !is_loopback || url.port().is_none() {
        return None;
    }
    Some(url.origin().ascii_serialization())
}

fn find_engine_binary(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Ok(custom) = std::env::var("OPSDECK_LOCAL_ENGINE_BIN") {
        let path = PathBuf::from(custom.trim());
        if path.is_file() {
            return Ok(path);
        }
        return Err(format!(
            "环境变量 OPSDECK_LOCAL_ENGINE_BIN 指向的本机引擎不存在：{}",
            path.display()
        ));
    }

    let mut candidates = Vec::new();
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join(ENGINE_BINARY_NAME));
        candidates.push(resource_dir.join("bin").join(ENGINE_BINARY_NAME));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(ENGINE_BINARY_NAME));
            candidates.push(dir.join("resources").join(ENGINE_BINARY_NAME));
            candidates.push(dir.join("bin").join(ENGINE_BINARY_NAME));
            // 开发态目录回退：target/debug -> src-tauri -> desktop-rust -> workspace/dist
            for ancestor in dir.ancestors().skip(1).take(5) {
                candidates.push(ancestor.join("dist").join(ENGINE_BINARY_NAME));
                candidates.push(ancestor.join(ENGINE_BINARY_NAME));
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("dist").join(ENGINE_BINARY_NAME));
        candidates.push(cwd.join(ENGINE_BINARY_NAME));
    }

    for candidate in candidates {
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    Err(format!(
        "未找到本机引擎程序（{ENGINE_BINARY_NAME}），请重新安装客户端或检查内置组件"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_64_char_hex_token() {
        let t1 = generate_local_token().expect("应成功生成令牌");
        let t2 = generate_local_token().expect("应成功生成第二个令牌");
        assert_eq!(t1.len(), 64);
        assert!(t1.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(t1, t2);
    }

    #[test]
    fn parses_only_loopback_ready_origin() {
        assert_eq!(
            parse_ready_origin("AUTOSHIP_READY http://127.0.0.1:45678\n").as_deref(),
            Some("http://127.0.0.1:45678")
        );
        assert_eq!(
            parse_ready_origin("AUTOSHIP_READY http://[::1]:45678").as_deref(),
            Some("http://[::1]:45678")
        );
        assert_eq!(
            parse_ready_origin("AUTOSHIP_READY http://10.0.0.10:8088"),
            None
        );
        assert_eq!(
            parse_ready_origin("AUTOSHIP_READY https://127.0.0.1:45678"),
            None
        );
        assert_eq!(parse_ready_origin("其他日志行"), None);
    }
}
