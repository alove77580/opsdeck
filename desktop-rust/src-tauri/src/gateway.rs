// 作者：Lethe；创建日期：2026-12-11。
// 同源网关隔离旧客户端会话；只监听回环地址，启动凭证不写文件或日志。
use axum::{
    body::Body,
    extract::{
        ws::{Message, WebSocketUpgrade},
        State,
    },
    http::{header, HeaderMap, HeaderValue, Request, StatusCode},
    response::{IntoResponse, Response},
    Router,
};
use futures_util::{SinkExt, StreamExt};
use include_dir::{include_dir, Dir};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::Manager;
use tokio::sync::{watch, RwLock};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message as RemoteMessage};
use url::Url;

// 主窗口从本机 HTTP 网关加载，必须通过响应头落实 CSP。
// Live2D 的内置 Pixi 运行时用动态函数生成着色器，保留 unsafe-eval；脚本来源仅限同源。
pub const MAIN_CSP: &str = "default-src 'none'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self' ws://127.0.0.1:* ipc: http://ipc.localhost; frame-src 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'";

// 随机端口只放行当前网关的 WebSocket，不扩大到其他本机服务。
fn main_csp(origin: &str) -> String {
    MAIN_CSP.replace("ws://127.0.0.1:*", &origin.replacen("http://", "ws://", 1))
}

static ASSETS: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/../dist");
// 编译期可覆盖默认模式与远程地址；未指定时默认进入远程工作台自动模式（内网优先），本机直连加速默认关闭。
const DEFAULT_MODE: &str = match option_env!("OPSDECK_DEFAULT_MODE") {
    Some(value) => value,
    None => "auto",
};
const OFFICIAL_ENDPOINT: &str = match option_env!("OPSDECK_OFFICIAL_ENDPOINT") {
    Some(v) if !v.is_empty() => v,
    _ => "https://opsdeck.itzkb.cn",
};
const LAN_ENDPOINT: &str = match option_env!("OPSDECK_DEFAULT_LAN") {
    Some(value) => value,
    None => "",
};
const WAN_ENDPOINT: &str = match option_env!("OPSDECK_DEFAULT_WAN") {
    Some(value) => value,
    None => "",
};
const LOCAL_TOKEN_HEADER: &str = "x-autoship-local-token";

static CURRENT_APPEARANCE: std::sync::OnceLock<std::sync::Mutex<(String, String, String, String)>> =
    std::sync::OnceLock::new();

fn set_current_appearance(theme: &str, glass: &str) {
    let lock = CURRENT_APPEARANCE
        .get_or_init(|| std::sync::Mutex::new(("dark".into(), "full".into(), "default".into(), "none".into())));
    if let Ok(mut guard) = lock.lock() {
        guard.0 = theme.into();
        guard.1 = glass.into();
    }
}

fn set_current_seasonal(skin: &str, decor: &str) {
    let lock = CURRENT_APPEARANCE
        .get_or_init(|| std::sync::Mutex::new(("dark".into(), "full".into(), "default".into(), "none".into())));
    if let Ok(mut guard) = lock.lock() {
        guard.2 = skin.into();
        guard.3 = decor.into();
    }
}

/// 生成跨窗口外观同步脚本：兼容 `system` 跟随系统解析及多节日皮肤状态，供新开插件窗口首帧注入与运行中广播复用。
pub fn appearance_sync_script() -> String {
    let (theme, glass, skin, decor) = CURRENT_APPEARANCE
        .get_or_init(|| std::sync::Mutex::new(("dark".into(), "full".into(), "default".into(), "none".into())))
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| ("dark".into(), "full".into(), "default".into(), "none".into()));
    let safe_theme = if matches!(theme.as_str(), "system" | "light" | "dark") {
        theme.as_str()
    } else {
        "dark"
    };
    let safe_glass = if matches!(glass.as_str(), "full" | "reduced") {
        glass.as_str()
    } else {
        "full"
    };
    let safe_skin = if skin == "default" || crate::desktop::is_valid_holiday_id(&skin) {
        skin.as_str()
    } else {
        "default"
    };
    let safe_decor = if decor == "none" || crate::desktop::is_valid_holiday_id(&decor) {
        decor.as_str()
    } else {
        "none"
    };
    let (light_tokens, dark_tokens) = crate::theme_tokens::host_theme_tokens_json(safe_skin);
    let token_keys = serde_json::to_string(crate::theme_tokens::HOST_THEME_TOKEN_KEYS)
        .unwrap_or_else(|_| "[]".into());
    format!(
        "(function(){{if(window!==window.top||location.pathname.indexOf('/packs/')===0)return;var t='{}',g='{}',s='{}',d='{}',L={},D={},K={};var apply=function(){{var st=window.__yunduoThemeState||{{t:t,g:g,s:s,d:d,L:L,D:D,K:K}};var r=st.t==='system'?(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):st.t;var tok=r==='dark'?st.D:st.L;var root=document.documentElement;if(root){{root.dataset.rustTheme=r;root.dataset.rustGlass=st.g;root.dataset.rustSkin=st.s;root.dataset.rustDecor=st.d;if(st.s==='default'){{for(var i=0;i<st.K.length;i++){{root.style.removeProperty(st.K[i]);}}}}else{{for(var k in tok){{root.style.setProperty(k,tok[k]);}}}}}}window.dispatchEvent(new CustomEvent('yunduo:theme-sync',{{detail:{{theme:st.t,resolvedTheme:r,glass:st.g,skin:st.s,decor:st.d,tokens:tok}}}}));}};window.__yunduoThemeState={{t:t,g:g,s:s,d:d,L:L,D:D,K:K,apply:apply}};if(!window.__yunduoThemeMediaBound&&window.matchMedia){{window.__yunduoThemeMediaBound=true;var mq=window.matchMedia('(prefers-color-scheme: dark)');var onMq=function(){{if(window.__yunduoThemeState&&window.__yunduoThemeState.t==='system')window.__yunduoThemeState.apply();}};if(mq.addEventListener)mq.addEventListener('change',onMq);else if(mq.addListener)mq.addListener(onMq);}}apply();if(document.readyState==='loading'){{document.addEventListener('DOMContentLoaded',apply,{{once:true}});}}}})();",
        safe_theme, safe_glass, safe_skin, safe_decor, light_tokens, dark_tokens, token_keys
    )
}

/// 供独立插件标题栏切换浅/深色时回传宿主：严格校验白名单、原子持久化并广播全部窗口。
pub async fn set_theme_from_plugin(app: &tauri::AppHandle, theme: &str) -> Result<String, String> {
    if !matches!(theme, "light" | "dark" | "system") {
        return Err("主题选项无效".into());
    }
    let session = app
        .try_state::<PluginSession>()
        .ok_or_else(|| "桌面服务尚未就绪".to_owned())?;
    let state = session.0.clone();
    let _guard = state.connecting.lock().await;
    let mut config = state.config.read().await.clone();
    config.theme = theme.into();
    let temporary = state.config_path.with_extension("tmp");
    let raw = serde_json::to_vec_pretty(&config).map_err(|_| "桌面设置序列化失败".to_owned())?;
    std::fs::write(&temporary, raw)
        .and_then(|_| std::fs::rename(&temporary, &state.config_path))
        .map_err(|_| "无法保存外观设置".to_owned())?;
    *state.config.write().await = config.clone();
    set_current_appearance(&config.theme, &config.glass);
    let sync_js = appearance_sync_script();
    for (_label, win) in state.app.webview_windows() {
        let _ = win.eval(&sync_js);
    }
    Ok(config.theme)
}

pub fn default_endpoints() -> Vec<String> {
    [OFFICIAL_ENDPOINT, LAN_ENDPOINT, WAN_ENDPOINT]
        .into_iter()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .collect()
}

fn default_service_profile() -> String {
    "official".into()
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Config {
    #[serde(default = "default_service_profile")]
    service_profile: String,
    #[serde(default)]
    setup_completed: bool,
    mode: String,
    #[serde(default)]
    local_accelerate: bool,
    lan: String,
    wan: String,
    theme: String,
    glass: String,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            service_profile: default_service_profile(),
            setup_completed: false,
            mode: DEFAULT_MODE.into(),
            local_accelerate: false,
            lan: LAN_ENDPOINT.into(),
            wan: WAN_ENDPOINT.into(),
            theme: "dark".into(),
            glass: "full".into(),
        }
    }
}

/// 解析磁盘上的 connection.json，老版本升级用户（JSON 中无 setup_completed 字段）自动无感迁移为 self_hosted + setup_completed = true。
fn load_config_from_bytes(bytes: &[u8]) -> Config {
    let raw_obj = serde_json::from_slice::<serde_json::Value>(bytes).ok();
    let is_legacy_without_setup = raw_obj
        .as_ref()
        .and_then(|v| v.as_object())
        .is_some_and(|obj| !obj.contains_key("setup_completed"));
    let mut config: Config = serde_json::from_slice(bytes).unwrap_or_default();
    if is_legacy_without_setup {
        config.setup_completed = true;
        config.service_profile = "self_hosted".into();
    }
    normalize_config(&mut config);
    config
}

/// 判断当前配置下是否生效本机直连加速：官方云端模式强制开启本机直连加速，严禁大文件与 SSH 经过官方服务器中转。
fn effective_local_accelerate(config: &Config) -> bool {
    if config.service_profile == "official" {
        true
    } else {
        config.local_accelerate
    }
}

/// 解析当前配置对应的远程连接候选地址：官方模式锁定 OFFICIAL_ENDPOINT，私有模式按 mode 返回非空内网/外网。
fn resolve_remote_candidates(config: &Config) -> Vec<String> {
    if config.service_profile == "official" {
        return vec![OFFICIAL_ENDPOINT.to_owned()];
    }
    let raw = match config.mode.as_str() {
        "lan" => vec![config.lan.clone()],
        "wan" => vec![config.wan.clone()],
        _ => vec![config.lan.clone(), config.wan.clone()],
    };
    raw.into_iter()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .collect()
}

/// 归一化配置：兼容旧版 `mode == "local"`，平滑转换为 `mode = "auto"` + `local_accelerate = true`。
fn normalize_config(config: &mut Config) {
    if !matches!(config.service_profile.as_str(), "official" | "self_hosted") {
        config.service_profile = default_service_profile();
    }
    if config.mode == "local" {
        config.mode = "auto".into();
        config.local_accelerate = true;
    } else if !matches!(config.mode.as_str(), "auto" | "lan" | "wan") {
        config.mode = "auto".into();
    }
    if config.lan.trim().is_empty() && !LAN_ENDPOINT.trim().is_empty() {
        config.lan = LAN_ENDPOINT.into();
    }
    if config.wan.trim().is_empty() && !WAN_ENDPOINT.trim().is_empty() {
        config.wan = WAN_ENDPOINT.into();
    }
}

#[derive(Clone)]
struct Target {
    origin: String,
    generation: u64,
    // 远程主目标始终为 None；仅用于统一上游目标类型安全校验。
    local_token: Option<String>,
}

#[derive(Clone)]
struct LocalUpstream {
    origin: String,
    token: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RouteTarget {
    Remote,
    Local,
    LocalTaskPrefer,
}

/// 混合路由分流纯函数：
/// - 未开启 `local_accelerate` 时，100% 转发至远程工作台；
/// - 开启 `local_accelerate` 时，仅将大文件直读导入、本机元信息/凭据同步、环境探测、SSH 终端、远程文件、实时日志/容器控制、纯应用发布与远端离线定时任务同步分流至本机 Sidecar 引擎；
/// - 登录鉴权、文档中心、项目协作、审批、通知、AI 对话与记忆、账号角色权限、服务器增删改查、备份管理、历史任务列表、数据库发布与插件更新始终走远程。
fn decide_route(method: &str, path: &str, local_accelerate: bool) -> RouteTarget {
    if !local_accelerate {
        return RouteTarget::Remote;
    }
    if path == "/api/artifacts"
        || path.starts_with("/api/artifacts/")
        || path == "/api/artifact-policy"
        || path == "/api/local-sync"
        || path.starts_with("/api/local-sync/")
    {
        return RouteTarget::Local;
    }
    if path == "/api/releases" && method.eq_ignore_ascii_case("POST") {
        return RouteTarget::Local;
    }
    if let Some(rest) = path.strip_prefix("/api/servers/") {
        if let Some((server_id, sub)) = rest.split_once('/') {
            if !server_id.is_empty() && server_id != "probe" {
                if sub == "discover"
                    || sub == "discovery"
                    || sub == "environment/recommendations"
                    || sub == "environment/install"
                    || sub == "test-connection"
                    || sub == "terminal"
                    || sub.starts_with("terminal/")
                    || sub == "files"
                    || sub.starts_with("files/")
                    || sub == "logs"
                    || sub.starts_with("logs/")
                    || sub == "log-files"
                    || sub == "containers"
                    || sub.starts_with("containers/")
                    || sub == "container-networks"
                    || sub == "container-stats"
                    || sub == "container-control"
                    || sub == "container-build-repair"
                    || sub == "docker-cleanup"
                    || sub == "compose-release"
                    || sub == "jar-batch-release"
                    || sub == "jar-reuse-check"
                {
                    return RouteTarget::Local;
                }
            }
        }
    }
    if let Some(rest) = path.strip_prefix("/api/tasks/") {
        if !rest.is_empty() && rest != "report-local" {
            if let Some((task_id, sub)) = rest.split_once('/') {
                if !task_id.is_empty() {
                    if sub == "sync-remote" {
                        return RouteTarget::Local;
                    }
                    if sub == "inspect" || sub == "schedule" {
                        return RouteTarget::LocalTaskPrefer;
                    }
                }
            } else if method.eq_ignore_ascii_case("GET") {
                return RouteTarget::LocalTaskPrefer;
            }
        }
    }
    RouteTarget::Remote
}

fn is_local_task_producing_path(method: &str, path: &str) -> bool {
    if !method.eq_ignore_ascii_case("POST") {
        return false;
    }
    if path == "/api/releases" {
        return true;
    }
    if let Some(rest) = path.strip_prefix("/api/servers/") {
        if let Some((server_id, sub)) = rest.split_once('/') {
            if !server_id.is_empty()
                && matches!(
                    sub,
                    "containers"
                        | "compose-release"
                        | "jar-batch-release"
                        | "container-control"
                        | "container-build-repair"
                        | "docker-cleanup"
                        | "environment/install"
                )
            {
                return true;
            }
        }
    }
    if let Some(rest) = path.strip_prefix("/api/tasks/") {
        if let Some((task_id, sub)) = rest.split_once('/') {
            if !task_id.is_empty() && matches!(sub, "sync-remote" | "schedule") {
                return true;
            }
        }
    }
    false
}

fn is_terminal_task_status(status: &str) -> bool {
    matches!(
        status,
        "succeeded"
            | "failed"
            | "rolled_back"
            | "partial"
            | "cancelled"
            | "expired"
            | "interrupted"
    )
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalAccessCheck {
    permission: String,
    server_id: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    task_id: String,
}

/// 与 Go `encoding/json` 的大小写折叠语义对齐（含 Unicode K/ſ 折叠），用于杜绝重复键与大小写覆盖绕过。
fn fold_json_key(key: &str) -> String {
    let mut folded = String::with_capacity(key.len());
    for ch in key.chars() {
        match ch {
            '\u{212A}' => folded.push('k'),
            '\u{017F}' => folded.push('s'),
            _ => {
                for lower in ch.to_lowercase() {
                    folded.push(lower);
                }
            }
        }
    }
    folded
}

struct StrictJsonValue(serde_json::Value);

impl<'de> serde::Deserialize<'de> for StrictJsonValue {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct StrictVisitor;
        impl<'de> serde::de::Visitor<'de> for StrictVisitor {
            type Value = serde_json::Value;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("valid JSON value without duplicate keys")
            }
            fn visit_bool<E>(self, v: bool) -> Result<Self::Value, E> {
                Ok(serde_json::Value::Bool(v))
            }
            fn visit_i64<E>(self, v: i64) -> Result<Self::Value, E> {
                Ok(serde_json::Value::Number(v.into()))
            }
            fn visit_u64<E>(self, v: u64) -> Result<Self::Value, E> {
                Ok(serde_json::Value::Number(v.into()))
            }
            fn visit_f64<E: serde::de::Error>(self, v: f64) -> Result<Self::Value, E> {
                serde_json::Number::from_f64(v)
                    .map(serde_json::Value::Number)
                    .ok_or_else(|| E::custom("invalid JSON number"))
            }
            fn visit_str<E>(self, v: &str) -> Result<Self::Value, E> {
                Ok(serde_json::Value::String(v.to_owned()))
            }
            fn visit_string<E>(self, v: String) -> Result<Self::Value, E> {
                Ok(serde_json::Value::String(v))
            }
            fn visit_unit<E>(self) -> Result<Self::Value, E> {
                Ok(serde_json::Value::Null)
            }
            fn visit_none<E>(self) -> Result<Self::Value, E> {
                Ok(serde_json::Value::Null)
            }
            fn visit_some<D: serde::Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
                StrictJsonValue::deserialize(d).map(|v| v.0)
            }
            fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                let mut items = Vec::new();
                while let Some(StrictJsonValue(item)) = seq.next_element()? {
                    items.push(item);
                }
                Ok(serde_json::Value::Array(items))
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut out = serde_json::Map::new();
                let mut seen = HashSet::new();
                while let Some(key) = map.next_key::<String>()? {
                    if !seen.insert(fold_json_key(&key)) {
                        return Err(serde::de::Error::custom("duplicate or case-colliding key"));
                    }
                    let StrictJsonValue(val) = map.next_value()?;
                    out.insert(key, val);
                }
                Ok(serde_json::Value::Object(out))
            }
        }
        deserializer.deserialize_any(StrictVisitor).map(StrictJsonValue)
    }
}

fn parse_strict_json(bytes: &[u8]) -> Result<serde_json::Value, &'static str> {
    let mut de = serde_json::Deserializer::from_slice(bytes);
    let StrictJsonValue(value) = serde::Deserialize::deserialize(&mut de)
        .map_err(|_| "本机操作参数无效或包含重复/大小写冲突字段")?;
    de.end().map_err(|_| "本机操作参数格式无效")?;
    Ok(value)
}

fn get_ci<'a>(value: &'a serde_json::Value, target: &str) -> Option<&'a serde_json::Value> {
    let folded = fold_json_key(target);
    value
        .as_object()?
        .iter()
        .find(|(k, _)| fold_json_key(k) == folded)
        .map(|(_, v)| v)
}

fn should_clear_official_session_on_401(path: &str) -> bool {
    let path = path.split('?').next().unwrap_or(path);
    !matches!(path, "/api/login" | "/api/logout")
        && !path.starts_with("/api/auth/")
        && !path.starts_with("/api/relay/")
}

// 只发送权限与资源编号，文件、SQL 和 SSH 凭据始终留在本机。
fn local_access_checks(
    method: &str,
    path: &str,
    body: &serde_json::Value,
    task: &serde_json::Value,
) -> Result<Vec<LocalAccessCheck>, &'static str> {
    let mut checks = Vec::new();
    let mut add = |permission: &str, server_id: &str, task_id: &str| {
        checks.push(LocalAccessCheck {
            permission: permission.into(),
            server_id: server_id.into(),
            task_id: task_id.into(),
        });
    };
    let value = |key: &str| get_ci(body, key).and_then(|v| v.as_str()).unwrap_or("");
    if path == "/api/local-sync/servers" && method == "POST" {
        let servers = body
            .as_array()
            .or_else(|| get_ci(body, "servers").and_then(|v| v.as_array()))
            .ok_or("服务器列表无效")?;
        for server in servers {
            let id = get_ci(server, "id")
                .and_then(|v| v.as_str())
                .filter(|v| !v.is_empty())
                .ok_or("服务器编号无效")?;
            add("server.view", id, "");
        }
    } else if path == "/api/local-sync/credentials-status" && method == "GET" {
        // 查询本机凭据是否存在只要求远程登录有效，不传递凭据内容。
    } else if let Some(id) = path
        .strip_prefix("/api/local-sync/credentials/")
        .filter(|id| !id.is_empty() && !id.contains('/'))
    {
        if method != "POST" {
            return Err("不支持的本机凭据操作");
        }
        add("server.view", id, "");
    } else if path == "/api/releases" && method == "POST" {
        let perm = match value("kind") {
            "site" => "site.release",
            "jar" => "container.release",
            _ => return Err("发布类型无效"),
        };
        if value("serverId").is_empty() {
            return Err("发布缺少服务器编号");
        }
        add(perm, value("serverId"), "");
    } else if path == "/api/artifacts"
        || path.starts_with("/api/artifacts/")
        || path == "/api/artifact-policy"
    {
        let perm = match (method, path) {
            ("GET", "/api/artifacts" | "/api/artifact-policy") => "artifact.view",
            ("POST", "/api/artifacts" | "/api/artifacts/import-local") => "artifact.upload",
            ("POST", "/api/artifacts/cleanup" | "/api/artifact-policy") => "artifact.delete",
            ("DELETE", _) if path.starts_with("/api/artifacts/") => "artifact.delete",
            _ => return Err("不支持的安装包操作"),
        };
        add(perm, "", "");
    } else if let Some(rest) = path.strip_prefix("/api/servers/") {
        let (id, sub) = rest
            .split_once('/')
            .filter(|(id, _)| !id.is_empty())
            .ok_or("服务器路径无效")?;
        let perm = match (method, sub) {
            ("POST", "discover") | ("GET", "discovery") | ("GET", "environment/recommendations") => "server.view",
            ("POST", "environment/install") => "server.env.install",
            ("POST", "test-connection") => "server.test",
            ("GET", "terminal") | ("POST", "terminal/check") => "terminal.connect",
            ("GET", "files") => "terminal.files.view",
            ("POST", "files") if value("action") == "read" => "terminal.files.view",
            ("POST", "files") => "terminal.files.write",
            (
                "GET",
                "logs" | "log-files" | "container-stats" | "container-networks" | "docker-cleanup",
            ) => "container.view",
            ("POST", "container-control") => "container.control",
            (
                "POST",
                "containers"
                | "container-build-repair"
                | "compose-release"
                | "jar-batch-release"
                | "jar-reuse-check",
            ) => "container.release",
            ("POST", "docker-cleanup") => "container.cleanup",
            _ => return Err("不支持的服务器直连操作"),
        };
        add(perm, id, "");
    } else if let Some(rest) = path.strip_prefix("/api/tasks/") {
        let (id, sub) = rest.split_once('/').unwrap_or((rest, ""));
        let server = task
            .get("serverId")
            .and_then(|v| v.as_str())
            .filter(|v| !v.is_empty())
            .ok_or("本机任务缺少服务器编号")?;
        let perm = match (method, sub) {
            ("GET", "") | ("POST", "inspect" | "sync-remote") => "task.view",
            ("POST", "schedule") => match task.get("kind").and_then(|v| v.as_str()) {
                Some("site") => "site.release",
                Some("jar" | "compose") => "container.release",
                _ => return Err("任务类型不支持计划管理"),
            },
            _ => return Err("不支持的本机任务操作"),
        };
        add(perm, server, if sub == "schedule" { id } else { "" });
    } else {
        return Err("未登记的本机直连操作");
    }
    Ok(checks)
}

// 权限服务不可用、会话失效或旧后端尚未提供预检入口时，一律拒绝直连执行。
async fn verify_local_access(
    state: &Shared,
    target: &Target,
    headers: &HeaderMap,
    checks: &[LocalAccessCheck],
) -> Result<(), Response> {
    let mut headers = headers.clone();
    headers.remove(LOCAL_TOKEN_HEADER);
    headers.remove(header::HOST);
    headers.remove(header::CONTENT_LENGTH);
    headers.remove(header::CONTENT_TYPE);
    headers.remove(header::ORIGIN);
    headers.insert("x-autoship-request", HeaderValue::from_static("1"));
    let address = format!("{}/api/local-access/check", target.origin);
    let (client, relay_port) = state.http_client_for(&target.origin).await;
    let address = if let Some(port) = relay_port {
        if let Some((address, host)) = crate::relay::rewrite_url_for_relay(&address, port) {
            let host = HeaderValue::from_str(&host)
                .map_err(|_| error(StatusCode::BAD_GATEWAY, "权限服务地址无效"))?;
            headers.insert(header::HOST, host);
            address
        } else {
            return Err(error(StatusCode::BAD_GATEWAY, "权限服务地址无效"));
        }
    } else {
        address
    };
    let response = client
        .post(address)
        .headers(headers)
        .json(&serde_json::json!({"checks": checks}))
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|_| {
            error(
                StatusCode::BAD_GATEWAY,
                "无法核对远程账号权限，已停止本机操作",
            )
        })?;
    if *state.changes.borrow() != target.generation {
        return Err(error(StatusCode::CONFLICT, "连接已改变，请重新操作"));
    }
    let status = response.status();
    if !status.is_success() {
        let status = if matches!(
            status,
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND
        ) {
            status
        } else {
            StatusCode::BAD_GATEWAY
        };
        return Err(error(
            status,
            "远程登录已失效、权限不足或权限服务不可用，已停止本机操作",
        ));
    }
    let result = response
        .json::<serde_json::Value>()
        .await
        .map_err(|_| error(StatusCode::BAD_GATEWAY, "权限服务响应无效"))?;
    if result.get("ok").and_then(|v| v.as_bool()) != Some(true)
        || result
            .get("userId")
            .and_then(|v| v.as_str())
            .filter(|v| !v.is_empty())
            .is_none()
    {
        return Err(error(StatusCode::BAD_GATEWAY, "权限服务未确认当前账号"));
    }
    Ok(())
}

// 官方分发与业务连接独立，公司内网只作为最后兜底，迁移不修改连接配置。
fn release_origins(config: &Config, target: Option<&Target>) -> Vec<String> {
    let mut origins = vec![OFFICIAL_ENDPOINT.to_owned()];
    if let Some(target) = target.filter(|t| t.local_token.is_none()) {
        if !origins.contains(&target.origin) {
            origins.push(target.origin.clone());
        }
    }
    if config.service_profile == "official" {
        return origins;
    }
    for value in [&config.lan, &config.wan] {
        if let Ok(origin) = checked_origin(value) {
            if !origins.contains(&origin) {
                origins.push(origin);
            }
        }
    }
    origins
}
struct Shared {
    app: tauri::AppHandle,
    origin: String,
    cookie_name: String,
    secret: String,
    bootstrapped: AtomicBool,
    data_dir: PathBuf,
    config_path: PathBuf,
    config: RwLock<Config>,
    target: RwLock<Option<Target>>,
    local_upstream: RwLock<Option<LocalUpstream>>,
    local_engine: tokio::sync::Mutex<Option<crate::local_engine::LocalEngine>>,
    license: crate::client_license::LicenseManager,
    license_operation: tokio::sync::Mutex<()>,
    active_local_tasks: RwLock<HashSet<String>>,
    pending_report_tasks: tokio::sync::Mutex<HashSet<String>>,
    changes: watch::Sender<u64>,
    client: reqwest::Client,
    relay: crate::relay::RelayPool,
    connecting: tokio::sync::Mutex<()>,
    session: RwLock<Option<(u64, String)>>,
    official_auth: crate::official_auth::OfficialAuth,
}

impl Shared {
    // 授权请求固定访问官方发行方，并复用当前中继的 TLS 与域名校验。
    async fn issuer_get(&self, path: &str) -> reqwest::RequestBuilder {
        let address = format!("{}{}", OFFICIAL_ENDPOINT.trim_end_matches('/'), path);
        let (client, relay_port) = self.http_client_for(OFFICIAL_ENDPOINT).await;
        let (url, host) = relay_port
            .and_then(|port| crate::relay::rewrite_url_for_relay(&address, port))
            .map(|(url, host)| (url, Some(host)))
            .unwrap_or((address, None));
        let request = client.get(url).timeout(Duration::from_secs(15));
        match host {
            Some(host) => request.header(header::HOST, host),
            None => request,
        }
    }

    async fn http_client_for(&self, origin: &str) -> (reqwest::Client, Option<u16>) {
        if origin.trim_end_matches('/') == OFFICIAL_ENDPOINT.trim_end_matches('/') {
            if let Some((relay_client, port)) = self.relay.active_client_and_port().await {
                return (relay_client, Some(port));
            }
        }
        (self.client.clone(), None)
    }
}

pub struct Gateway {
    pub origin: String,
    pub entry: String,
}

pub async fn start(
    app: tauri::AppHandle,
    data: PathBuf,
) -> Result<Gateway, Box<dyn std::error::Error>> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let origin = format!("http://127.0.0.1:{port}");
    let secret = uuid::Uuid::new_v4().simple().to_string();
    let config_path = data.join("connection.json");
    let config: Config = std::fs::read(&config_path)
        .ok()
        .map(|bytes| load_config_from_bytes(&bytes))
        .unwrap_or_default();
    set_current_appearance(&config.theme, &config.glass);
    let (changes, _) = watch::channel(0);
    let license = crate::client_license::LicenseManager::load(&data);
    let state = Arc::new(Shared {
        app,
        origin: origin.clone(),
        cookie_name: format!("opsdeck_rust_gateway_{port}"),
        secret: secret.clone(),
        bootstrapped: AtomicBool::new(false),
        official_auth: crate::official_auth::OfficialAuth::load(data.clone(), OFFICIAL_ENDPOINT),
        data_dir: data,
        config_path,
        config: RwLock::new(config),
        target: RwLock::new(None),
        local_upstream: RwLock::new(None),
        local_engine: tokio::sync::Mutex::new(None),
        license,
        license_operation: tokio::sync::Mutex::new(()),
        active_local_tasks: RwLock::new(HashSet::new()),
        pending_report_tasks: tokio::sync::Mutex::new(HashSet::new()),
        changes,
        client: reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(8))
            .redirect(reqwest::redirect::Policy::none())
            .build()?,
        relay: crate::relay::RelayPool::new(),
        connecting: tokio::sync::Mutex::new(()),
        session: RwLock::new(None),
    });
    state.app.manage(PluginSession(state.clone()));
    let retry_state = state.clone();
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(15));
        loop {
            interval.tick().await;
            flush_pending_local_reports(retry_state.clone()).await;
        }
    });
    tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, Router::new().fallback(handle).with_state(state)).await;
    });
    Ok(Gateway {
        entry: format!("{origin}/_desktop/bootstrap/{secret}"),
        origin,
    })
}

fn error(status: StatusCode, message: &str) -> Response {
    (status, axum::Json(serde_json::json!({ "error": message }))).into_response()
}

fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .filter_map(|part| part.trim().split_once('='))
        .find(|(key, _)| *key == name)
        .map(|(_, value)| value)
}

fn checked_origin(value: &str) -> Result<String, &'static str> {
    let url = Url::parse(value.trim()).map_err(|_| "服务地址格式不正确")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
    {
        return Err("请填写不含账号、密码和路径的 HTTP 或 HTTPS 服务地址");
    }
    Ok(url.origin().ascii_serialization())
}

async fn handle(
    State(state): State<Arc<Shared>>,
    ws: Result<WebSocketUpgrade, axum::extract::ws::rejection::WebSocketUpgradeRejection>,
    request: Request<Body>,
) -> Response {
    let path = request.uri().path().to_owned();
    let local_authority = state.origin.trim_start_matches("http://");
    if request
        .headers()
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        != Some(local_authority)
    {
        return error(StatusCode::FORBIDDEN, "不允许访问其他主机");
    }
    if path == format!("/_desktop/bootstrap/{}", state.secret)
        && request.method() == "GET"
        && !state.bootstrapped.swap(true, Ordering::SeqCst)
    {
        let mut response = StatusCode::SEE_OTHER.into_response();
        response
            .headers_mut()
            .insert(header::LOCATION, HeaderValue::from_static("/"));
        let cookie_value = match HeaderValue::from_str(&format!(
            "{}={}; HttpOnly; SameSite=Strict; Path=/",
            state.cookie_name, state.secret
        )) {
            Ok(value) => value,
            Err(_) => {
                return error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "桌面会话 Cookie 格式无效",
                )
            }
        };
        response
            .headers_mut()
            .insert(header::SET_COOKIE, cookie_value);
        response.headers_mut().insert(
            header::REFERRER_POLICY,
            HeaderValue::from_static("no-referrer"),
        );
        return response;
    }
    if cookie(request.headers(), &state.cookie_name) != Some(state.secret.as_str()) {
        return error(StatusCode::FORBIDDEN, "桌面会话无效，请重新启动客户端");
    }
    if let Some(origin) = request.headers().get(header::ORIGIN) {
        if origin.to_str().ok() != Some(state.origin.as_str()) {
            return error(StatusCode::FORBIDDEN, "不允许跨站访问桌面服务");
        }
    }
    if request.method() != "GET"
        && request.method() != "HEAD"
        && request
            .headers()
            .get("X-AutoShip-Request")
            .and_then(|value| value.to_str().ok())
            != Some("1")
    {
        return error(StatusCode::FORBIDDEN, "请求缺少来源校验标识");
    }
    let mut response = if path.starts_with("/_desktop/") || path.starts_with("/api/_desktop/") {
        desktop(&state, request).await
    } else if path.starts_with("/themes/") {
        if request.method() == "GET" || request.method() == "HEAD" {
            let rest = path.trim_start_matches("/themes/");
            let mut parts = rest.splitn(3, '/');
            match (parts.next(), parts.next(), parts.next()) {
                (Some(id), Some(version), Some(rel)) => {
                    let mut resp = crate::themes::serve_static(&state.app, id, version, rel).await;
                    if request.method() == "HEAD" {
                        *resp.body_mut() = Body::empty();
                    }
                    resp
                }
                _ => error(StatusCode::NOT_FOUND, "主题资源不存在"),
            }
        } else {
            error(StatusCode::METHOD_NOT_ALLOWED, "请求方式不支持")
        }
    } else if path.starts_with("/themes-preview/") {
        if request.method() == "GET" || request.method() == "HEAD" {
            let rest = path.trim_start_matches("/themes-preview/");
            let mut parts = rest.splitn(3, '/');
            match (parts.next(), parts.next(), parts.next()) {
                (Some(id), Some(version), Some(file)) => {
                    let mut resp = crate::themes::serve_preview(&state.app, id, version, file).await;
                    if request.method() == "HEAD" {
                        *resp.body_mut() = Body::empty();
                    }
                    resp
                }
                _ => error(StatusCode::NOT_FOUND, "主题预览图不存在"),
            }
        } else {
            error(StatusCode::METHOD_NOT_ALLOWED, "请求方式不支持")
        }
    } else if path.starts_with("/api/")
        || path == "/healthz"
        || path.starts_with("/desktop-updates/")
        || path.starts_with("/live2d/")
    {
        proxy(state.clone(), ws.ok(), request).await
    } else if request.method() == "GET" || request.method() == "HEAD" {
        asset(&state, request).await
    } else {
        error(StatusCode::METHOD_NOT_ALLOWED, "请求方式不支持")
    };
    response.headers_mut().insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    response.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    response
        .headers_mut()
        .insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    // 不覆盖代理接口自带的下载隔离策略，仅对本机页面资源设置主窗口策略。
    if response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("text/html"))
        && !path.starts_with("/api/")
        && !path.starts_with("/live2d/")
        && !path.starts_with("/desktop-updates/")
    {
        let csp = main_csp(&state.origin);
        #[cfg(debug_assertions)]
        let csp = match &state.app.config().build.dev_url {
            Some(dev_url) => {
                let hmr_origin = dev_url.origin().ascii_serialization().replacen("http", "ws", 1);
                csp.replace("connect-src 'self'", &format!("connect-src 'self' {hmr_origin}"))
            }
            None => csp,
        };
        response.headers_mut().insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_str(&csp).expect("本机 CSP 地址有效"),
        );
    }
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn desktop(state: &Arc<Shared>, request: Request<Body>) -> Response {
    let raw_path = request.uri().path().to_owned();
    let path = raw_path
        .strip_prefix("/api")
        .unwrap_or(raw_path.as_str())
        .to_owned();
    if path.starts_with("/_desktop/auth/") {
        if path == "/_desktop/auth/session" && request.method() == "GET" {
            return axum::Json(state.official_auth.snapshot().await).into_response();
        }
        if request.method() != "POST" { return error(StatusCode::METHOD_NOT_ALLOWED, "请求方式不支持"); }
        let bytes = match axum::body::to_bytes(request.into_body(), 8192).await {
            Ok(bytes) => bytes,
            Err(_) => return error(StatusCode::BAD_REQUEST, "授权请求过大"),
        };
        let input: serde_json::Value = match serde_json::from_slice(&bytes) {
            Ok(value) => value,
            Err(_) => return error(StatusCode::BAD_REQUEST, "授权请求格式无效"),
        };
        let result = match path.as_str() {
            "/_desktop/auth/begin" => return match state.official_auth.begin().await {
                Ok(value) => axum::Json(value).into_response(),
                Err(message) => error(StatusCode::BAD_REQUEST, &message),
            },
            "/_desktop/auth/exchange" => {
                let (auth_client, relay_port) = state.http_client_for(OFFICIAL_ENDPOINT).await;
                state.official_auth.exchange(&auth_client, relay_port, &input).await
            }
            "/_desktop/auth/refresh" => {
                let (auth_client, relay_port) = state.http_client_for(OFFICIAL_ENDPOINT).await;
                state.official_auth.refresh(&auth_client, relay_port).await
            }
            "/_desktop/auth/select" => {
                if !state.active_local_tasks.read().await.is_empty() || !state.pending_report_tasks.lock().await.is_empty() {
                    return error(StatusCode::CONFLICT, "本机任务尚未完成归档，请稍后切换工作空间");
                }
                let selected = state.official_auth.select(input["id"].as_str().unwrap_or("")).await;
                if selected.is_ok() {
                    *state.session.write().await = None;
                    let generation = *state.changes.borrow() + 1;
                    if let Some(target) = state.target.write().await.as_mut() { target.generation = generation; }
                    state.changes.send_replace(generation);
                }
                selected
            },
            "/_desktop/auth/cancel" => { state.official_auth.cancel().await; Ok(()) },
            "/_desktop/auth/clear" => state.official_auth.clear().await,
            _ => return error(StatusCode::NOT_FOUND, "授权操作不存在"),
        };
        return match result {
            Ok(()) => axum::Json(state.official_auth.snapshot().await).into_response(),
            Err(message) => error(StatusCode::BAD_REQUEST, &message),
        };
    }
    if path == "/_desktop/status" && request.method() == "GET" {
        let target = state.target.read().await;
        let local_ready = state.local_upstream.read().await.is_some();
        let config = state.config.read().await.clone();
        let effective_accel = effective_local_accelerate(&config);
        let plugin_snapshot = crate::plugins::snapshot(&state.app).await;
        let active_relay = if config.service_profile == "official" {
            state.relay.active_summary().await
        } else {
            None
        };
        return axum::Json(serde_json::json!({
            "native": true,
            "version": state.app.package_info().version.to_string(),
            "connected": target.is_some(),
            "localMode": false,
            "localAccelerate": effective_accel && local_ready,
            "effectiveLocalAccelerate": effective_accel,
            "setupCompleted": config.setup_completed,
            "serviceProfile": config.service_profile,
            "officialEndpoint": OFFICIAL_ENDPOINT,
            "activeRelay": active_relay,
            "origin": target.as_ref().map(|item| &item.origin),
            "config": config,
            "desktop": crate::desktop::snapshot(&state.app),
            "pluginCenter": plugin_snapshot,
            "license": state.license.status()
        }))
        .into_response();
    }
    if path == "/_desktop/client-announcement" && request.method() == "GET" {
        let acked = load_acked_announcements(&state.data_dir);
        let resp = state
            .issuer_get("/api/announcements/client-latest")
            .await
            .header(header::CACHE_CONTROL, "no-store")
            .send()
            .await;
        let Ok(resp) = resp else {
            return axum::Json(serde_json::json!({ "item": null })).into_response();
        };
        if !resp.status().is_success() {
            return axum::Json(serde_json::json!({ "item": null })).into_response();
        }
        let body: serde_json::Value = match resp.json().await {
            Ok(v) => v,
            Err(_) => return axum::Json(serde_json::json!({ "item": null })).into_response(),
        };
        let item = body.get("item").cloned().unwrap_or(serde_json::Value::Null);
        let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("").trim();
        let client_popup = item.get("clientPopup").and_then(|v| v.as_bool()).unwrap_or(false);
        let published = item.get("published").and_then(|v| v.as_bool()).unwrap_or(false);
        if id.is_empty() || !client_popup || !published || acked.iter().any(|k| k == id) {
            return axum::Json(serde_json::json!({ "item": null })).into_response();
        }
        return axum::Json(serde_json::json!({ "item": item })).into_response();
    }
    if path == "/_desktop/client-announcement/ack" && request.method() == "POST" {
        let bytes = match axum::body::to_bytes(request.into_body(), 4096).await {
            Ok(b) => b,
            Err(_) => return error(StatusCode::BAD_REQUEST, "请求过大"),
        };
        let input: serde_json::Value = match serde_json::from_slice(&bytes) {
            Ok(v) => v,
            Err(_) => return error(StatusCode::BAD_REQUEST, "请求格式无效"),
        };
        let id = input.get("id").and_then(|v| v.as_str()).unwrap_or("").trim();
        if id.is_empty() || id.len() > 128 {
            return error(StatusCode::BAD_REQUEST, "公告编号无效");
        }
        if let Err(msg) = record_acked_announcement(&state.data_dir, id) {
            return error(StatusCode::INTERNAL_SERVER_ERROR, &msg);
        }
        return axum::Json(serde_json::json!({ "ok": true })).into_response();
    }
    if path == "/_desktop/themes" {
        if request.method() == "GET" {
            return axum::Json(crate::themes::snapshot(&state.app)).into_response();
        }
        if request.method() == "POST" {
            let bytes = match axum::body::to_bytes(request.into_body(), 65536).await {
                Ok(b) => b,
                Err(_) => return error(StatusCode::BAD_REQUEST, "主题请求过大"),
            };
            let input: serde_json::Value = match serde_json::from_slice(&bytes) {
                Ok(v) => v,
                Err(_) => return error(StatusCode::BAD_REQUEST, "主题请求格式无效"),
            };
            return match crate::themes::handle_action(&state.app, input).await {
                Ok(val) => axum::Json(val).into_response(),
                Err(msg) => error(StatusCode::BAD_REQUEST, &msg),
            };
        }
        return error(StatusCode::METHOD_NOT_ALLOWED, "请求方式不支持");
    }
    if path == "/_desktop/license" && request.method() == "GET" {
        return axum::Json(state.license.status()).into_response();
    }
    if request.method() != "POST" {
        return error(StatusCode::METHOD_NOT_ALLOWED, "请求方式不支持");
    }
    if path == "/_desktop/license/sync" {
        let _license_operation = state.license_operation.lock().await;
        let session_cookie = business_cookie(request.headers());
        let bytes = match axum::body::to_bytes(request.into_body(), 65536).await {
            Ok(bytes) => bytes,
            Err(_) => return error(StatusCode::BAD_REQUEST, "授权令牌请求体无效"),
        };
        let value: serde_json::Value = match serde_json::from_slice(&bytes) {
            Ok(value) => value,
            Err(_) => return error(StatusCode::BAD_REQUEST, "授权令牌 JSON 格式无效"),
        };
        let source = value
            .get("source")
            .and_then(|v| v.as_str())
            .unwrap_or("offline");
        let mut trusted_response = serde_json::Value::Null;
        if source == "cloud" {
            if state.config.read().await.service_profile != "official" {
                return axum::Json(state.license.status()).into_response();
            }
            let official_headers = state.official_auth.headers().await;
            if !official_headers.contains_key(header::AUTHORIZATION) && session_cookie.is_none() {
                return error(StatusCode::UNAUTHORIZED, "请先登录官方云端账号");
            }
            // 云端令牌与公钥直接从固定发行方 HTTPS 获取，不采信网页提交的授权材料。
            let mut issuer = state.issuer_get("/api/account/subscription").await.headers(official_headers);
            if let Some(cookie) = session_cookie { issuer = issuer.header(header::COOKIE, cookie); }
            let response = issuer.send()
                .await;
            trusted_response = match response {
                Ok(response) if response.status().is_success() => {
                    match response.json::<serde_json::Value>().await {
                        Ok(data) => data,
                        Err(_) => return error(StatusCode::BAD_GATEWAY, "发行方授权响应无效"),
                    }
                }
                _ => return error(StatusCode::BAD_GATEWAY, "无法从发行方同步授权，请稍后重试"),
            };
            let key = trusted_response
                .get("publicKey")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if let Err(message) = state.license.trust_issuer_key(key) {
                return error(StatusCode::BAD_REQUEST, &message);
            }
        } else if source == "offline" {
            if state.license.trusted_key().is_err() {
                let response = state
                    .issuer_get("/api/license/public-key")
                    .await
                    .send()
                    .await;
                let data = match response {
                    Ok(response) if response.status().is_success() => {
                        response.json::<serde_json::Value>().await.ok()
                    }
                    _ => None,
                };
                let result = data
                    .as_ref()
                    .and_then(|v| v.get("publicKey"))
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "首次导入前需联网获取可信发行方公钥".to_owned())
                    .and_then(|key| state.license.trust_issuer_key(key));
                if let Err(message) = result {
                    return error(StatusCode::BAD_REQUEST, &message);
                }
            }
        } else {
            return error(StatusCode::BAD_REQUEST, "授权来源无效");
        }
        let material = if source == "cloud" {
            &trusted_response
        } else {
            &value
        };
        let token = material
            .get(if source == "cloud" {
                "licenseToken"
            } else {
                "token"
            })
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let public_key = material.get("publicKey").and_then(|v| v.as_str());
        match state.license.sync_token(token, public_key, Some(source)) {
            Ok((_, status)) => {
                if let Some(local) = state.local_upstream.read().await.clone() {
                    if let Err(message) = state
                        .license
                        .push_to_local_engine(&state.client, &local.origin, &local.token)
                        .await
                    {
                        return error(StatusCode::BAD_GATEWAY, &message);
                    }
                }
                return axum::Json(status).into_response();
            }
            Err(message) => return error(StatusCode::BAD_REQUEST, &message),
        }
    }
    if path == "/_desktop/license/clear" {
        let _license_operation = state.license_operation.lock().await;
        if let Err(message) = state.license.clear() {
            return error(StatusCode::INTERNAL_SERVER_ERROR, &message);
        }
        if let Some(local) = state.local_upstream.read().await.clone() {
            state
                .license
                .clear_local_engine(&state.client, &local.origin, &local.token)
                .await;
        }
        return axum::Json(state.license.status()).into_response();
    }
    if path == "/_desktop/license/clear-cloud" {
        let _license_operation = state.license_operation.lock().await;
        if let Err(message) = state.license.clear_cloud() {
            return error(StatusCode::INTERNAL_SERVER_ERROR, &message);
        }
        if let Some(local) = state.local_upstream.read().await.clone() {
            state
                .license
                .clear_local_engine(&state.client, &local.origin, &local.token)
                .await;
            let _ = state
                .license
                .push_to_local_engine(&state.client, &local.origin, &local.token)
                .await;
        }
        return axum::Json(state.license.status()).into_response();
    }
    if path == "/_desktop/preferences" {
        let bytes = match axum::body::to_bytes(request.into_body(), 16384).await {
            Ok(bytes) => bytes,
            Err(_) => return error(StatusCode::BAD_REQUEST, "外观配置无效"),
        };
        let value: serde_json::Value = match serde_json::from_slice(&bytes) {
            Ok(value) => value,
            Err(_) => return error(StatusCode::BAD_REQUEST, "外观配置无效"),
        };
        let theme = value
            .get("theme")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        let glass = value
            .get("glass")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        if !matches!(theme, "system" | "light" | "dark") || !matches!(glass, "full" | "reduced") {
            return error(StatusCode::BAD_REQUEST, "外观选项无效");
        }
        let _guard = state.connecting.lock().await;
        if let Some(preferences) = value.get("desktop") {
            let preferences =
                match serde_json::from_value::<crate::desktop::Preferences>(preferences.clone()) {
                    Ok(preferences) => preferences,
                    Err(_) => return error(StatusCode::BAD_REQUEST, "桌面设置格式无效"),
                };
            if let Err(message) = crate::desktop::save(&state.app, preferences) {
                return error(StatusCode::BAD_REQUEST, &message);
            }
        }
        let mut config = state.config.read().await.clone();
        config.theme = theme.into();
        config.glass = glass.into();
        let temporary = state.config_path.with_extension("tmp");
        if std::fs::write(
            &temporary,
            match serde_json::to_vec_pretty(&config) {
                Ok(raw) => raw,
                Err(_) => return error(StatusCode::INTERNAL_SERVER_ERROR, "桌面设置序列化失败"),
            },
        )
        .and_then(|_| std::fs::rename(&temporary, &state.config_path))
        .is_err()
        {
            return error(StatusCode::INTERNAL_SERVER_ERROR, "无法保存外观设置");
        }
        *state.config.write().await = config.clone();
        set_current_appearance(&config.theme, &config.glass);
        if let Some(skin) = value.get("skin").and_then(|v| v.as_str()) {
            if skin == "default" || crate::desktop::is_valid_holiday_id(skin) {
                let decor = value
                    .get("decor")
                    .and_then(|v| v.as_str())
                    .filter(|d| *d == "none" || crate::desktop::is_valid_holiday_id(d))
                    .unwrap_or("none");
                set_current_seasonal(skin, decor);
            }
        }
        // 统一广播外观到主窗口、托盘与所有已打开插件窗口，保持全客户端深浅色与节日皮肤一致。
        let sync_js = appearance_sync_script();
        for (_label, win) in state.app.webview_windows() {
            let _ = win.eval(&sync_js);
        }
        return axum::Json(serde_json::json!({ "ok": true })).into_response();
    }
    if path == "/_desktop/action" {
        let bytes = match axum::body::to_bytes(request.into_body(), 4 * 1024 * 1024).await {
            Ok(bytes) => bytes,
            Err(_) => return error(StatusCode::BAD_REQUEST, "桌面请求过大"),
        };
        let value: serde_json::Value = match serde_json::from_slice(&bytes) {
            Ok(value) => value,
            Err(_) => return error(StatusCode::BAD_REQUEST, "桌面请求格式无效"),
        };
        let action = value
            .get("action")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        if action == "plugins" {
            let payload = value
                .get("value")
                .cloned()
                .unwrap_or(serde_json::Value::Null);
            if payload.is_object() && payload.get("action").is_some() {
                return match crate::plugins::handle_action(&state.app, payload).await {
                    Ok(val) => axum::Json(val).into_response(),
                    Err(msg) => error(StatusCode::BAD_REQUEST, &msg),
                };
            }
        }
        if action == "relay-status" {
            let mut snap = state.relay.snapshot(&state.data_dir).await;
            if snap.probed_at.is_none() {
                snap = state
                    .relay
                    .discover_and_select(&state.client, OFFICIAL_ENDPOINT, &state.data_dir)
                    .await;
            }
            return axum::Json(serde_json::json!({ "relay": snap })).into_response();
        }
        if action == "relay-probe" {
            let snap = state
                .relay
                .discover_and_select(&state.client, OFFICIAL_ENDPOINT, &state.data_dir)
                .await;
            return axum::Json(serde_json::json!({ "relay": snap })).into_response();
        }
        if action == "relay-config" {
            let raw = value
                .get("value")
                .cloned()
                .unwrap_or(serde_json::Value::Null);
            let next_cfg: crate::relay::RelayConfig = match serde_json::from_value(raw) {
                Ok(cfg) => cfg,
                Err(_) => return error(StatusCode::BAD_REQUEST, "中继路由配置格式无效"),
            };
            if let Err(msg) = state.relay.update_config(&state.data_dir, next_cfg).await {
                return error(StatusCode::BAD_REQUEST, &msg);
            }
            let snap = state
                .relay
                .discover_and_select(&state.client, OFFICIAL_ENDPOINT, &state.data_dir)
                .await;
            return axum::Json(serde_json::json!({ "relay": snap })).into_response();
        }
        if action == "diagnose" {
            let config = state.config.read().await.clone();
            if config.service_profile == "official" {
                let snap = state
                    .relay
                    .discover_and_select(&state.client, OFFICIAL_ENDPOINT, &state.data_dir)
                    .await;
                let mut results = Vec::new();
                results.extend(snap.custom_probes.clone());
                results.extend(snap.official_nodes.clone());
                return axum::Json(serde_json::json!({
                    "results": results,
                    "relay": snap,
                    "activeRelay": snap.active_relay
                }))
                .into_response();
            }
            let mut results = Vec::new();
            let targets: Vec<(&str, String)> =
                vec![("内网", config.lan.clone()), ("外网", config.wan.clone())];
            for (name, origin) in targets {
                let start = std::time::Instant::now();
                let response = state
                    .client
                    .get(format!("{origin}/healthz"))
                    .timeout(Duration::from_millis(1800))
                    .send()
                    .await;
                let online = match response {
                    Ok(response) if response.status().is_success() => {
                        response
                            .json::<serde_json::Value>()
                            .await
                            .ok()
                            .and_then(|value| {
                                value
                                    .get("status")
                                    .and_then(|value| value.as_str())
                                    .map(str::to_owned)
                            })
                            .as_deref()
                            == Some("ok")
                    }
                    _ => false,
                };
                results.push(serde_json::json!({ "name": name, "online": online, "milliseconds": start.elapsed().as_millis() }));
            }
            return axum::Json(serde_json::json!({ "results": results })).into_response();
        }
        let update_channel = value
            .get("value")
            .and_then(|v| v.get("channel"))
            .and_then(|v| v.as_str())
            .map(str::to_owned)
            .unwrap_or_else(|| crate::desktop::preferences(&state.app).update_channel);
        if action == "update-status" {
            let target = state.target.read().await.clone();
            let config = state.config.read().await.clone();
            let mut failure = "请在连接设置中配置远程更新服务地址".to_owned();
            for origin in release_origins(&config, target.as_ref()) {
                match crate::updater::check(&state.app, &state.client, &origin, &update_channel)
                    .await
                {
                    Ok(val) => return axum::Json(val).into_response(),
                    Err(message) => failure = message,
                }
            }
            return error(StatusCode::BAD_GATEWAY, &failure);
        }
        if action == "update-download" {
            let target = state.target.read().await.clone();
            let data_dir = state
                .config_path
                .parent()
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("."));
            let config = state.config.read().await.clone();
            let origins = release_origins(&config, target.as_ref());
            if origins.is_empty() {
                return error(
                    StatusCode::BAD_GATEWAY,
                    "请在连接设置中配置远程更新服务地址",
                );
            }
            return match crate::updater::download_origins(
                state.app.clone(),
                origins,
                data_dir,
                update_channel,
            )
            .await
            {
                Ok(val) => axum::Json(val).into_response(),
                Err(message) => error(StatusCode::BAD_GATEWAY, &message),
            };
        }
        if action == "update-start" || action == "update-retry" {
            let target = state.target.read().await.clone();
            let data_dir = state
                .config_path
                .parent()
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("."));
            let config = state.config.read().await.clone();
            let origins = release_origins(&config, target.as_ref());
            if origins.is_empty() {
                return error(
                    StatusCode::BAD_GATEWAY,
                    "请在连接设置中配置远程更新服务地址",
                );
            }
            let version_hint = value
                .get("value")
                .and_then(|v| v.get("version"))
                .and_then(|v| v.as_str())
                .map(str::to_owned);
            let size_hint = value
                .get("value")
                .and_then(|v| v.get("size"))
                .and_then(|v| v.as_u64());
            let initial = match crate::updater::start_background_download(
                state.app.clone(),
                origins,
                data_dir,
                update_channel,
                version_hint,
                size_hint,
            ) {
                Ok(progress) => progress,
                Err(msg) => return error(StatusCode::BAD_REQUEST, &msg),
            };
            if action == "update-start" {
                let app = state.app.clone();
                let opened =
                    tokio::task::spawn_blocking(move || crate::desktop::open_updater_window(&app))
                        .await
                        .map_err(|_| "无法打开独立更新窗口".to_owned())
                        .and_then(|res| res);
                if let Err(msg) = opened {
                    crate::updater::cancel_download(&state.app);
                    return error(StatusCode::INTERNAL_SERVER_ERROR, &msg);
                }
            }
            return axum::Json(serde_json::json!({ "ok": true, "progress": initial }))
                .into_response();
        }
        if action == "update-progress" {
            return axum::Json(crate::updater::progress_snapshot(&state.app)).into_response();
        }
        if action == "update-cancel" {
            crate::updater::cancel_download(&state.app);
            let mode = value
                .get("value")
                .and_then(|v| v.get("mode"))
                .and_then(|v| v.as_str())
                .unwrap_or("return");
            if mode == "exit" {
                let handle = state.app.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(80)).await;
                    handle.exit(0);
                });
                return axum::Json(serde_json::json!({ "ok": true })).into_response();
            }
            let app = state.app.clone();
            return match tokio::task::spawn_blocking(move || {
                crate::desktop::restore_main_window(&app)
            })
            .await
            {
                Ok(Ok(())) => axum::Json(serde_json::json!({ "ok": true })).into_response(),
                Ok(Err(msg)) => error(StatusCode::INTERNAL_SERVER_ERROR, &msg),
                Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "无法恢复主窗口"),
            };
        }
        if action == "update-install" {
            let app = state.app.clone();
            return match tokio::task::spawn_blocking(move || {
                crate::updater::install(&app, &update_channel)
            })
            .await
            {
                Ok(Ok(val)) => axum::Json(val).into_response(),
                Ok(Err(msg)) => error(StatusCode::BAD_REQUEST, &msg),
                Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "安装更新任务未完成"),
            };
        }
        let app = state.app.clone();
        let action = action.to_owned();
        let payload = value
            .get("value")
            .cloned()
            .unwrap_or(serde_json::Value::Null);
        return match tokio::task::spawn_blocking(move || {
            crate::desktop::action(&app, &action, payload)
        })
        .await
        {
            Ok(Ok(value)) => axum::Json(value).into_response(),
            Ok(Err(message)) => error(StatusCode::BAD_REQUEST, &message),
            Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "桌面操作未完成"),
        };
    }
    if path == "/_desktop/connect" || path == "/_desktop/config" {
        let _guard = state.connecting.lock().await;
        let bytes = match axum::body::to_bytes(request.into_body(), 8192).await {
            Ok(bytes) => bytes,
            Err(_) => return error(StatusCode::BAD_REQUEST, "连接配置过大"),
        };
        let raw_val = serde_json::from_slice::<serde_json::Value>(&bytes).ok();
        let mut config: Config = match serde_json::from_slice(&bytes) {
            Ok(config) => config,
            Err(_) => return error(StatusCode::BAD_REQUEST, "连接配置格式无效"),
        };
        if path == "/_desktop/config"
            || raw_val
                .as_ref()
                .and_then(|v| v.as_object())
                .is_some_and(|obj| {
                    obj.get("setup_completed").and_then(|v| v.as_bool()) == Some(true)
                })
        {
            config.setup_completed = true;
        }
        if !config.setup_completed {
            return error(StatusCode::CONFLICT, "请先选择服务模式并完成首次启动引导");
        }
        if !matches!(config.service_profile.as_str(), "official" | "self_hosted") {
            return error(StatusCode::BAD_REQUEST, "请选择有效的服务模式");
        }
        if config.service_profile == "self_hosted"
            && !matches!(config.mode.as_str(), "local" | "auto" | "lan" | "wan")
        {
            return error(StatusCode::BAD_REQUEST, "请选择连接方式");
        }
        normalize_config(&mut config);
        if config.service_profile == "official" {
            let auth = state.official_auth.snapshot().await;
            if auth["authenticated"] != true || auth["activeWorkspaceId"].as_str().unwrap_or("").is_empty() {
                return error(StatusCode::UNAUTHORIZED, "请先在浏览器登录官方云端并选择工作空间");
            }
        }
        // 私有自托管模式保存前校验全部非空地址，探测不携带任何登录凭据。
        if config.service_profile == "self_hosted" {
            for value in [&config.lan, &config.wan] {
                if !value.trim().is_empty() {
                    if let Err(message) = checked_origin(value) {
                        return error(StatusCode::BAD_REQUEST, message);
                    }
                }
            }
        }
        // 远程工作台始终作为主目标，所有协作、文档、权限、审批、AI 与历史账本留在远程。
        if config.service_profile == "official" {
            let _ = state
                .relay
                .discover_and_select(&state.client, OFFICIAL_ENDPOINT, &state.data_dir)
                .await;
        } else {
            state.relay.clear_active().await;
        }
        let candidates = resolve_remote_candidates(&config);
        let mut selected = None;
        for value in &candidates {
            let Ok(origin) = checked_origin(value) else {
                continue;
            };
            let (probe_client, probe_relay_port) = state.http_client_for(&origin).await;
            let health_raw = format!("{origin}/healthz");
            let (health_url, health_host) = probe_relay_port
                .and_then(|port| crate::relay::rewrite_url_for_relay(&health_raw, port))
                .map(|(u, h)| (u, Some(h)))
                .unwrap_or((health_raw, None));
            let mut health_req = probe_client
                .get(&health_url)
                .timeout(Duration::from_millis(3000));
            if let Some(ref h) = health_host {
                health_req = health_req.header(header::HOST, h);
            }
            let health = health_req.send().await;
            if let Ok(response) = health {
                if response.status().is_success() {
                    if let Ok(value) = response.json::<serde_json::Value>().await {
                        if value.get("status").and_then(|value| value.as_str()) == Some("ok") {
                            let page_raw = format!("{origin}/");
                            let (page_url, page_host) = probe_relay_port
                                .and_then(|port| {
                                    crate::relay::rewrite_url_for_relay(&page_raw, port)
                                })
                                .map(|(u, h)| (u, Some(h)))
                                .unwrap_or((page_raw, None));
                            let mut page_req = probe_client
                                .get(&page_url)
                                .timeout(Duration::from_millis(3000));
                            if let Some(ref h) = page_host {
                                page_req = page_req.header(header::HOST, h);
                            }
                            let page = page_req.send().await;
                            if let Ok(page) = page {
                                if page.status().is_success() {
                                    if let Ok(text) = page.text().await {
                                        if text.contains("云舵")
                                            || text.contains("OpsDeck")
                                            || text.contains("autoship")
                                        {
                                            selected = Some(origin);
                                            break;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        let Some(origin) = selected else {
            let msg = if config.service_profile == "official" {
                "暂时无法连接官方云端服务，请检查网络后重试，或切换为私有自托管部署"
            } else {
                "内外网均未连接成功，请检查网络、VPN 或服务器状态"
            };
            return error(StatusCode::BAD_GATEWAY, msg);
        };
        // 按需启动/复用或停止本机 Sidecar 加速引擎；官方云端模式强制启用本机直连加速。
        let effective_accel = effective_local_accelerate(&config);
        let next_local_upstream = if effective_accel {
            let mut engine_guard = state.local_engine.lock().await;
            let need_start = match engine_guard.as_mut() {
                Some(engine) => !engine.is_alive(),
                None => true,
            };
            if need_start {
                if let Some(mut old) = engine_guard.take() {
                    let _ = tokio::task::spawn_blocking(move || old.stop()).await;
                }
                let app_handle = state.app.clone();
                let data_dir = state.data_dir.clone();
                let started = match tokio::task::spawn_blocking(move || {
                    crate::local_engine::LocalEngine::start(&app_handle, &data_dir)
                })
                .await
                {
                    Ok(Ok(engine)) => engine,
                    Ok(Err(message)) => return error(StatusCode::BAD_GATEWAY, &message),
                    Err(_) => return error(StatusCode::INTERNAL_SERVER_ERROR, "启动本机引擎失败"),
                };
                *engine_guard = Some(started);
            }
            let engine = engine_guard.as_ref().expect("本机引擎已就绪");
            Some(LocalUpstream {
                origin: engine.origin().to_owned(),
                token: engine.token().to_owned(),
            })
        } else {
            None
        };
        let encoded = match serde_json::to_vec_pretty(&config) {
            Ok(bytes) => bytes,
            Err(_) => return error(StatusCode::INTERNAL_SERVER_ERROR, "无法编码连接配置"),
        };
        let temporary = state.config_path.with_extension("tmp");
        if std::fs::write(&temporary, encoded)
            .and_then(|_| std::fs::rename(&temporary, &state.config_path))
            .is_err()
        {
            return error(StatusCode::INTERNAL_SERVER_ERROR, "无法保存连接配置");
        }
        let local_accelerate_active = next_local_upstream.is_some();
        *state.config.write().await = config;
        let previous = state.target.read().await.clone();
        let origin_changed = previous.as_ref().is_some_and(|t| t.origin != origin);
        let generation = if origin_changed || previous.is_none() {
            *state.changes.borrow() + 1
        } else {
            previous.as_ref().map(|t| t.generation).unwrap_or(1)
        };
        let target = Target {
            origin: origin.clone(),
            generation,
            local_token: None,
        };
        let sources = release_origins(&*state.config.read().await, Some(&target));
        *state.target.write().await = Some(target);
        let push_local = next_local_upstream.clone();
        *state.local_upstream.write().await = next_local_upstream;
        if let Some(local) = push_local {
            let sync_state = state.clone();
            tauri::async_runtime::spawn(async move {
                let _license_operation = sync_state.license_operation.lock().await;
                let _ = sync_state
                    .license
                    .push_to_local_engine(&sync_state.client, &local.origin, &local.token)
                    .await;
            });
        }
        if !local_accelerate_active {
            // 关闭本机直连加速后及时停掉本机引擎，释放内存与端口资源。
            if let Some(mut old_engine) = state.local_engine.lock().await.take() {
                let _ = tokio::task::spawn_blocking(move || old_engine.stop()).await;
            }
            state.active_local_tasks.write().await.clear();
        }
        crate::plugins::set_target_origins(&state.app, sources.clone());
        crate::themes::set_origins(&state.app, sources);
        if origin_changed || previous.is_none() {
            state.changes.send_replace(generation);
        }
        let active_relay = if state.config.read().await.service_profile == "official" {
            state.relay.active_summary().await
        } else {
            None
        };
        let mut response = axum::Json(serde_json::json!({
            "origin": origin,
            "localMode": false,
            "localAccelerate": local_accelerate_active,
            "effectiveLocalAccelerate": effective_accel,
            "setupCompleted": true,
            "serviceProfile": state.config.read().await.service_profile,
            "officialEndpoint": OFFICIAL_ENDPOINT,
            "activeRelay": active_relay
        }))
        .into_response();
        // 仅当远程工作台地址发生变化时清除旧业务会话；开关本机直连加速保持远程登录态。
        if origin_changed {
            for name in ["autoship_session", "autoship_remember"] {
                response.headers_mut().append(
                    header::SET_COOKIE,
                    if name == "autoship_session" {
                        HeaderValue::from_static(
                            "autoship_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0",
                        )
                    } else {
                        HeaderValue::from_static(
                            "autoship_remember=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0",
                        )
                    },
                );
            }
        }
        return response;
    }
    if path.starts_with("/_desktop/window/updater/") {
        let Some(window) = state.app.get_webview_window("updater") else {
            return error(StatusCode::SERVICE_UNAVAILABLE, "更新窗口尚未就绪");
        };
        let result = match path.as_str() {
            "/_desktop/window/updater/minimize" => window.minimize(),
            "/_desktop/window/updater/drag" => window.start_dragging(),
            _ => return error(StatusCode::NOT_FOUND, "更新窗口操作不存在"),
        };
        return match result {
            Ok(()) => axum::Json(serde_json::json!({ "ok": true })).into_response(),
            Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "更新窗口操作未完成"),
        };
    }
    if path == "/_desktop/window/market/open" {
        let bytes = match axum::body::to_bytes(request.into_body(), 4096).await {
            Ok(b) => b,
            Err(_) => return error(StatusCode::BAD_REQUEST, "打开市场参数过大"),
        };
        let tab = if bytes.is_empty() {
            None
        } else {
            let parsed: serde_json::Value = match serde_json::from_slice(&bytes) {
                Ok(v) => v,
                Err(_) => return error(StatusCode::BAD_REQUEST, "打开市场参数格式无效"),
            };
            match parsed.get("tab").and_then(|v| v.as_str()) {
                Some("plugins") => Some("plugins".to_owned()),
                Some("themes") => Some("themes".to_owned()),
                Some("") | None => None,
                _ => return error(StatusCode::BAD_REQUEST, "市场页签参数无效"),
            }
        };
        let app = state.app.clone();
        return match tokio::task::spawn_blocking(move || {
            crate::desktop::open_plugin_market_tab(&app, tab.as_deref())
        })
        .await
        {
            Ok(Ok(())) => axum::Json(serde_json::json!({ "ok": true })).into_response(),
            Ok(Err(message)) => error(StatusCode::BAD_REQUEST, &message),
            Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "无法打开插件市场"),
        };
    }
    if path == "/_desktop/window/market/title" {
        let bytes = match axum::body::to_bytes(request.into_body(), 1024).await {
            Ok(b) => b,
            Err(_) => return error(StatusCode::BAD_REQUEST, "窗口标题参数过大"),
        };
        let parsed: serde_json::Value = match serde_json::from_slice(&bytes) {
            Ok(v) => v,
            Err(_) => return error(StatusCode::BAD_REQUEST, "窗口标题参数格式无效"),
        };
        let title = match parsed.get("tab").and_then(|v| v.as_str()) {
            Some("themes") => "云舵 · 外观市场",
            Some("plugins") => "云舵 · 插件市场",
            _ => return error(StatusCode::BAD_REQUEST, "市场页签参数无效"),
        };
        let Some(window) = state.app.get_webview_window("plugin-market") else {
            return error(StatusCode::SERVICE_UNAVAILABLE, "窗口尚未就绪");
        };
        return match window.set_title(title) {
            Ok(()) => axum::Json(serde_json::json!({ "ok": true })).into_response(),
            Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "窗口标题未更新"),
        };
    }
    let market_window = path.starts_with("/_desktop/window/market/");
    let label = if market_window {
        "plugin-market"
    } else {
        "main"
    };
    let Some(window) = state.app.get_webview_window(label) else {
        return error(StatusCode::SERVICE_UNAVAILABLE, "窗口尚未就绪");
    };
    let window_path = if market_window {
        path.replace("/window/market/", "/window/")
    } else {
        path.clone()
    };
    let result = match window_path.as_str() {
        "/_desktop/window/minimize" => window.minimize(),
        "/_desktop/window/maximize" => {
            if window.is_maximized().unwrap_or(false) {
                window.unmaximize()
            } else {
                window.maximize()
            }
        }
        "/_desktop/window/drag" => window.start_dragging(),
        "/_desktop/window/close" if market_window => window.close(),
        "/_desktop/window/close" => crate::desktop::close_to_tray(&state.app),
        _ => return error(StatusCode::NOT_FOUND, "桌面操作不存在"),
    };
    match result {
        Ok(()) => axum::Json(serde_json::json!({ "ok": true })).into_response(),
        Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "窗口操作未完成"),
    }
}

async fn asset(_state: &Shared, request: Request<Body>) -> Response {
    // 保留桌面会话和业务接口同源，仅在调试时从 Vite 获取页面与模块。
    #[cfg(debug_assertions)]
    if let Some(dev_url) = &_state.app.config().build.dev_url {
        let suffix = request.uri().path_and_query().map_or("/", |value| value.as_str());
        let address = format!("{}{suffix}", dev_url.as_str().trim_end_matches('/'));
        let response = match _state.client
            .request(request.method().clone(), address)
            .timeout(Duration::from_secs(30))
            .send()
            .await
        {
            Ok(response) => response,
            Err(_) => return error(StatusCode::BAD_GATEWAY, "无法连接 Vite 开发服务，请重新运行 npm run desktop"),
        };
        let status = response.status();
        let mut headers = HeaderMap::new();
        if let Some(content_type) = response.headers().get(header::CONTENT_TYPE) {
            headers.insert(header::CONTENT_TYPE, content_type.clone());
        }
        return (status, headers, Body::from_stream(response.bytes_stream())).into_response();
    }
    let path = request.uri().path();
    let head = request.method() == "HEAD";
    let name = if path == "/" {
        "index.html"
    } else {
        path.trim_start_matches('/')
    };
    let Some(file) = ASSETS.get_file(name) else {
        return error(StatusCode::NOT_FOUND, "页面资源不存在");
    };
    let mime = mime_guess::from_path(name)
        .first_or_octet_stream()
        .to_string();
    (
        [(header::CONTENT_TYPE, mime)],
        if head {
            Body::empty()
        } else {
            Body::from(file.contents())
        },
    )
        .into_response()
}

fn business_cookie(headers: &HeaderMap) -> Option<String> {
    let values: Vec<_> = headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .map(str::trim)
        .filter(|part| {
            part.starts_with("autoship_session=") || part.starts_with("autoship_remember=")
        })
        .collect();
    if values.is_empty() {
        None
    } else {
        Some(values.join("; "))
    }
}

fn clean_headers(headers: &HeaderMap) -> HeaderMap {
    let mut result = headers.clone();
    if let Some(connection) = headers
        .get(header::CONNECTION)
        .and_then(|value| value.to_str().ok())
    {
        for name in connection.split(',').map(str::trim) {
            result.remove(name);
        }
    }
    for name in [
        "host",
        "cookie",
        "connection",
        "upgrade",
        "keep-alive",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailer",
        "transfer-encoding",
        "forwarded",
        "x-forwarded-for",
        "x-forwarded-host",
        "x-forwarded-proto",
        LOCAL_TOKEN_HEADER,
    ] {
        result.remove(name);
    }
    result
}

fn is_loopback_origin(origin: &str) -> bool {
    let Ok(url) = Url::parse(origin) else {
        return false;
    };
    if url.scheme() != "http" {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    host.eq_ignore_ascii_case("localhost")
        || host
            .trim_matches(|c| c == '[' || c == ']')
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

/// 仅当目标为当前本机回环引擎且持有本机令牌时注入 `X-AutoShip-Local-Token`，转发给远程主机时一律移除。
fn apply_upstream_local_token(headers: &mut HeaderMap, target: &Target) {
    headers.remove(LOCAL_TOKEN_HEADER);
    if let Some(token) = &target.local_token {
        if is_loopback_origin(&target.origin) {
            if let Ok(value) = HeaderValue::from_str(token) {
                headers.insert(header::HeaderName::from_static(LOCAL_TOKEN_HEADER), value);
            }
        }
    }
}

fn extract_task_id_from_path(path: &str) -> Option<&str> {
    let rest = path.strip_prefix("/api/tasks/")?;
    let id = rest.split('/').next().unwrap_or("");
    if id.is_empty() || id == "report-local" {
        None
    } else {
        Some(id)
    }
}

fn extract_task_ids_from_json(value: &serde_json::Value) -> Vec<String> {
    let mut ids = Vec::new();
    let mut push_id = |item: &serde_json::Value| {
        if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
            if !id.is_empty() && !ids.iter().any(|existing| existing == id) {
                ids.push(id.to_owned());
            }
        }
    };
    if let Some(arr) = value.as_array() {
        for item in arr {
            push_id(item);
        }
    } else if let Some(obj) = value.as_object() {
        if let Some(tasks) = obj.get("tasks").and_then(|v| v.as_array()) {
            for item in tasks {
                push_id(item);
            }
        } else if obj.get("serverId").is_some() && obj.get("status").is_some() {
            push_id(value);
        }
    }
    ids
}

async fn report_single_local_task(
    state: &Arc<Shared>,
    task_id: &str,
) -> Result<Option<String>, ()> {
    let Some(local) = state.local_upstream.read().await.clone() else {
        return Err(());
    };
    if !is_loopback_origin(&local.origin) {
        return Err(());
    }
    let Some(remote) = state.target.read().await.clone() else {
        return Err(());
    };
    let cookie = state
        .session
        .read()
        .await
        .as_ref()
        .filter(|(g, _)| *g == remote.generation)
        .map(|(_, s)| s.clone())
        .filter(|s| !s.is_empty());

    // 从本机引擎拉取最新任务详情与步骤日志（携带本机令牌）
    let detail_resp = state
        .client
        .get(format!("{}/api/tasks/{task_id}", local.origin))
        .header(LOCAL_TOKEN_HEADER, &local.token)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|_| ())?;
    if !detail_resp.status().is_success() {
        return Err(());
    }
    let task_json: serde_json::Value = detail_resp.json().await.map_err(|_| ())?;
    let status = task_json
        .get("status")
        .and_then(|v| v.as_str())
        .map(str::to_owned);

    // 轻量回传至远程工作台统一归档（携带远程会话 Cookie，绝不携带本机令牌）
    let mut report_headers = HeaderMap::new();
    if state.config.read().await.service_profile == "official" {
        report_headers.extend(state.official_auth.headers().await);
        if !report_headers.contains_key(header::AUTHORIZATION) { return Err(()); }
    } else {
        let cookie = cookie.ok_or(())?;
        if let Ok(v) = HeaderValue::from_str(&cookie) { report_headers.insert(header::COOKIE, v); }
    }
    report_headers.insert(
        header::HeaderName::from_static("x-autoship-request"),
        HeaderValue::from_static("1"),
    );
    apply_upstream_local_token(&mut report_headers, &remote);

    let report_resp = state
        .client
        .post(format!("{}/api/tasks/report-local", remote.origin))
        .headers(report_headers)
        .json(&serde_json::json!({ "task": task_json }))
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|_| ())?;
    if !report_resp.status().is_success() {
        return Err(());
    }
    Ok(status)
}

fn spawn_local_task_reporter(state: Arc<Shared>, task_id: String) {
    tauri::async_runtime::spawn(async move {
        for _ in 0..600 {
            if state.local_upstream.read().await.is_none() {
                break;
            }
            match report_single_local_task(&state, &task_id).await {
                Ok(Some(status)) => {
                    if is_terminal_task_status(&status) {
                        state.pending_report_tasks.lock().await.remove(&task_id);
                        state.active_local_tasks.write().await.remove(&task_id);
                        return;
                    }
                    if status == "scheduled" {
                        // 离线定时任务首次归档后退出高频轮询，后续由 sync-remote 再次回传。
                        state.pending_report_tasks.lock().await.remove(&task_id);
                        return;
                    }
                }
                Ok(None) => {}
                Err(()) => {
                    // 远程暂不可达或未就绪，保留在待补传集合中等待重试。
                    state
                        .pending_report_tasks
                        .lock()
                        .await
                        .insert(task_id.clone());
                }
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    });
}

async fn flush_pending_local_reports(state: Arc<Shared>) {
    let pending: Vec<String> = state
        .pending_report_tasks
        .lock()
        .await
        .iter()
        .cloned()
        .collect();
    if pending.is_empty() {
        return;
    }
    for task_id in pending {
        if let Ok(Some(status)) = report_single_local_task(&state, &task_id).await {
            if is_terminal_task_status(&status) || status == "scheduled" {
                state.pending_report_tasks.lock().await.remove(&task_id);
                if is_terminal_task_status(&status) {
                    state.active_local_tasks.write().await.remove(&task_id);
                }
            }
        }
    }
}

async fn proxy(
    state: Arc<Shared>,
    ws: Option<WebSocketUpgrade>,
    request: Request<Body>,
) -> Response {
    let Some(remote_target) = state.target.read().await.clone() else {
        return error(StatusCode::SERVICE_UNAVAILABLE, "请先连接服务");
    };
    let path = request.uri().path().to_owned();
    let method_str = request.method().as_str().to_owned();
    let suffix = request
        .uri()
        .path_and_query()
        .map(|value| value.as_str().to_owned())
        .unwrap_or_else(|| "/".to_owned());

    let local_upstream = state.local_upstream.read().await.clone();
    let local_accelerate =
        effective_local_accelerate(&*state.config.read().await) && local_upstream.is_some();
    let mut route = decide_route(&method_str, &path, local_accelerate);

    if route == RouteTarget::LocalTaskPrefer {
        let is_active = if let Some(id) = extract_task_id_from_path(&path) {
            state.active_local_tasks.read().await.contains(id)
        } else {
            false
        };
        route = if is_active {
            RouteTarget::Local
        } else {
            RouteTarget::Remote
        };
    }

    let session = business_cookie(request.headers());
    if let Some(cookie) = &session {
        *state.session.write().await = Some((remote_target.generation, cookie.clone()));
    }

    // 对于 POST /api/releases，若请求包含 database 联动变更，则走远程工作台以保持数据库配置与备份一致。
    if route == RouteTarget::Local && path == "/api/releases" && method_str == "POST" {
        let (parts, body) = request.into_parts();
        let buffered_body = match axum::body::to_bytes(body, 8 * 1024 * 1024).await {
            Ok(bytes) => {
                let json = match parse_strict_json(&bytes) {
                    Ok(val) => val,
                    Err(msg) => return error(StatusCode::BAD_REQUEST, msg),
                };
                if get_ci(&json, "database").is_some_and(|v| !v.is_null()) {
                    route = RouteTarget::Remote;
                }
                bytes
            }
            Err(_) => return error(StatusCode::BAD_REQUEST, "发布请求体过大"),
        };
        let reconstructed = Request::from_parts(parts, Body::empty());
        return proxy_inner(
            state,
            ws,
            reconstructed,
            Some(buffered_body),
            remote_target,
            local_upstream,
            route == RouteTarget::Local,
            session,
            path,
            method_str,
            suffix,
        )
        .await;
    }

    proxy_inner(
        state,
        ws,
        request,
        None,
        remote_target,
        local_upstream,
        route == RouteTarget::Local,
        session,
        path,
        method_str,
        suffix,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn proxy_inner(
    state: Arc<Shared>,
    ws: Option<WebSocketUpgrade>,
    mut request: Request<Body>,
    mut buffered_body: Option<axum::body::Bytes>,
    remote_target: Target,
    local_upstream: Option<LocalUpstream>,
    use_local: bool,
    session: Option<String>,
    path: String,
    method_str: String,
    suffix: String,
) -> Response {
    let upstream_target = if use_local {
        let Some(local) = local_upstream else {
            return error(StatusCode::BAD_GATEWAY, "本机加速引擎尚未就绪，请重试");
        };
        Target {
            origin: local.origin,
            generation: remote_target.generation,
            local_token: Some(local.token),
        }
    } else {
        Target {
            origin: remote_target.origin.clone(),
            generation: remote_target.generation,
            local_token: None,
        }
    };

    let address = format!("{}{suffix}", upstream_target.origin);
    let mut headers = clean_headers(request.headers());
    let mut access_headers = headers.clone();
    let mut access_checks = Vec::new();
    let official_profile = state.config.read().await.service_profile == "official";
    let mut used_official_token: Option<String> = None;
    if official_profile {
        headers.remove(header::AUTHORIZATION);
        headers.remove(header::COOKIE);
        headers.remove("x-opsdeck-workspace");
        let (official_headers, token) = state.official_auth.headers_and_token().await;
        used_official_token = token;
        if !official_headers.contains_key(header::AUTHORIZATION) {
            return error(StatusCode::UNAUTHORIZED, "请先在浏览器登录官方云端");
        }
        access_headers.remove(header::AUTHORIZATION);
        access_headers.remove(header::COOKIE);
        access_headers.remove("x-opsdeck-workspace");
        access_headers.extend(official_headers.clone());
        if !use_local { headers.extend(official_headers); }
        else if let Some(workspace) = official_headers.get("x-opsdeck-workspace") {
            headers.insert("x-opsdeck-workspace", workspace.clone());
        }
    }
    if !official_profile {
        if let Some(session) = &session {
            let value = match session.parse::<HeaderValue>() {
                Ok(value) => value,
                Err(_) => return error(StatusCode::BAD_REQUEST, "会话 Cookie 格式无效"),
            };
            access_headers.insert(header::COOKIE, value.clone());
            if !use_local { headers.insert(header::COOKIE, value); }
        }
    }
    if use_local {
        if !access_headers.contains_key("x-opsdeck-workspace") {
            if let Ok(url) = Url::parse(&format!("http://localhost{suffix}")) {
                if let Some((_, workspace)) =
                    url.query_pairs().find(|(key, _)| key == "workspaceId")
                {
                    if let Ok(value) = HeaderValue::from_str(&workspace) {
                        access_headers.insert("x-opsdeck-workspace", value);
                    }
                }
            }
        }
        let needs_body = method_str == "POST"
            && (path == "/api/releases"
                || path == "/api/local-sync/servers"
                || path.ends_with("/files"));
        let body = if needs_body {
            if buffered_body.is_none() {
                let (parts, body) = request.into_parts();
                let bytes = match axum::body::to_bytes(body, 16 * 1024 * 1024).await {
                    Ok(bytes) => bytes,
                    Err(_) => return error(StatusCode::BAD_REQUEST, "本机操作请求无效或过大"),
                };
                request = Request::from_parts(parts, Body::empty());
                buffered_body = Some(bytes);
            }
            match parse_strict_json(buffered_body.as_ref().unwrap()) {
                Ok(value) => value,
                Err(msg) => return error(StatusCode::BAD_REQUEST, msg),
            }
        } else {
            serde_json::Value::Null
        };
        let task = if let Some(id) = extract_task_id_from_path(&path) {
            let response = state
                .client
                .get(format!("{}/api/tasks/{id}", upstream_target.origin))
                .header(
                    LOCAL_TOKEN_HEADER,
                    upstream_target.local_token.as_deref().unwrap_or(""),
                )
                .timeout(Duration::from_secs(10))
                .send()
                .await;
            match response {
                Ok(response) if response.status().is_success() => {
                    match response.json::<serde_json::Value>().await {
                        Ok(task) => task,
                        Err(_) => return error(StatusCode::BAD_GATEWAY, "本机任务响应无效"),
                    }
                }
                _ => return error(StatusCode::NOT_FOUND, "本机任务不存在或暂不可用"),
            }
        } else {
            serde_json::Value::Null
        };
        access_checks = match local_access_checks(&method_str, &path, &body, &task) {
            Ok(checks) => checks,
            Err(message) => return error(StatusCode::FORBIDDEN, message),
        };
        if let Err(response) =
            verify_local_access(&state, &remote_target, &access_headers, &access_checks).await
        {
            return response;
        }
    }
    if headers.contains_key(header::ORIGIN) {
        let value = match upstream_target.origin.parse() {
            Ok(value) => value,
            Err(_) => return error(StatusCode::BAD_GATEWAY, "上游 Origin 格式无效"),
        };
        headers.insert(header::ORIGIN, value);
    }
    headers.insert(
        header::HeaderName::from_static("x-opsdeck-client"),
        HeaderValue::from_static("desktop"),
    );
    headers.insert(
        header::HeaderName::from_static("x-opsdeck-version"),
        HeaderValue::from_static(env!("CARGO_PKG_VERSION")),
    );
    apply_upstream_local_token(&mut headers, &upstream_target);
    if let Some(ws) = ws {
        let address = address.replacen("http", "ws", 1);
        let mut upstream = match address.into_client_request() {
            Ok(request) => request,
            Err(_) => return error(StatusCode::BAD_REQUEST, "终端地址无效"),
        };
        for name in [
            header::AUTHORIZATION,
            header::HeaderName::from_static("x-opsdeck-workspace"),
            header::HeaderName::from_static("x-opsdeck-client"),
            header::HeaderName::from_static("x-opsdeck-version"),
            header::COOKIE,
            header::ORIGIN,
            header::SEC_WEBSOCKET_PROTOCOL,
            header::HeaderName::from_static(LOCAL_TOKEN_HEADER),
        ] {
            if let Some(value) = headers.get(&name) {
                upstream.headers_mut().insert(name, value.clone());
            }
        }
        let relay_addr = if !use_local
            && upstream_target.origin.trim_end_matches('/')
                == OFFICIAL_ENDPOINT.trim_end_matches('/')
        {
            state.relay.active_addr().await
        } else {
            None
        };
        let remote = match tokio::time::timeout(Duration::from_secs(10), async {
            if let Some(addr) = relay_addr {
                let tcp = tokio::net::TcpStream::connect(addr)
                    .await
                    .map_err(|e| tokio_tungstenite::tungstenite::Error::Io(e))?;
                tokio_tungstenite::client_async_tls_with_config(upstream, tcp, None, None).await
            } else {
                tokio_tungstenite::connect_async(upstream).await
            }
        })
        .await
        {
            Ok(Ok((remote, _))) => remote,
            _ => {
                if relay_addr.is_some() {
                    state.relay.clear_active().await;
                }
                return error(
                    StatusCode::BAD_GATEWAY,
                    "终端连接失败，请检查登录状态和服务连接",
                );
            }
        };
        let mut changes = state.changes.subscribe();
        if *changes.borrow() != remote_target.generation {
            return error(StatusCode::CONFLICT, "连接已改变，请重试");
        }
        return ws.on_upgrade(move |mut local| async move {
            let mut remote = remote;
            let mut permission_tick = tokio::time::interval(Duration::from_secs(15));
            permission_tick.tick().await;
            loop {
                tokio::select! {
                    _ = permission_tick.tick(), if use_local => {
                        if verify_local_access(&state, &remote_target, &access_headers, &access_checks).await.is_err() { break; }
                    },
                    _ = changes.changed() => break,
                    item = local.recv() => match item {
                        Some(Ok(Message::Text(text))) => { if remote.send(RemoteMessage::Text(text.to_string().into())).await.is_err() { break; } },
                        Some(Ok(Message::Binary(bytes))) => { if remote.send(RemoteMessage::Binary(bytes)).await.is_err() { break; } },
                        Some(Ok(Message::Ping(bytes))) => { let _ = remote.send(RemoteMessage::Ping(bytes)).await; },
                        Some(Ok(Message::Pong(bytes))) => { let _ = remote.send(RemoteMessage::Pong(bytes)).await; },
                        _ => break,
                    },
                    item = remote.next() => match item {
                        Some(Ok(RemoteMessage::Text(text))) => { if local.send(Message::Text(text.to_string().into())).await.is_err() { break; } },
                        Some(Ok(RemoteMessage::Binary(bytes))) => { if local.send(Message::Binary(bytes)).await.is_err() { break; } },
                        Some(Ok(RemoteMessage::Ping(bytes))) => { let _ = local.send(Message::Ping(bytes)).await; },
                        Some(Ok(RemoteMessage::Pong(bytes))) => { let _ = local.send(Message::Pong(bytes)).await; },
                        _ => break,
                    }
                }
            }
            let _ = local.send(Message::Close(None)).await;
            let _ = remote.close(None).await;
        }).into_response();
    }
    let (parts, body) = request.into_parts();
    let req_body = match buffered_body {
        Some(bytes) => reqwest::Body::from(bytes),
        None => reqwest::Body::wrap_stream(body.into_data_stream()),
    };
    let (http_client, relay_port) = state.http_client_for(&upstream_target.origin).await;
    let via_relay = relay_port.is_some();
    let final_address = if let Some(port) = relay_port {
        if let Some((rewritten, host_hdr)) = crate::relay::rewrite_url_for_relay(&address, port) {
            if let Ok(hv) = HeaderValue::from_str(&host_hdr) {
                headers.insert(header::HOST, hv);
            }
            rewritten
        } else {
            address
        }
    } else {
        address
    };
    let response = http_client
        .request(parts.method, final_address)
        .headers(headers)
        .body(req_body)
        .send()
        .await;
    if *state.changes.borrow() != remote_target.generation {
        return error(StatusCode::CONFLICT, "连接已改变，请重新操作");
    }
    let response = match response {
        Ok(response) => response,
        Err(_) => {
            if via_relay {
                // 中继异常时立即清除失效节点，下次请求自动回退官方直连并可重新择优。
                state.relay.clear_active().await;
            }
            return error(StatusCode::BAD_GATEWAY, "服务连接中断，请检查网络后重试");
        }
    };
    if !use_local {
        let mut guard = state.session.write().await;
        let mut cookies = guard
            .as_ref()
            .filter(|(g, _)| *g == remote_target.generation)
            .map(|(_, s)| {
                s.split(';')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        for item in response.headers().get_all(header::SET_COOKIE) {
            if let Ok(item) = item.to_str() {
                if let Some(pair) = item.split(';').next() {
                    let name = pair.split('=').next().unwrap_or("");
                    if matches!(name, "autoship_session" | "autoship_remember") {
                        cookies.retain(|s| !s.starts_with(&format!("{name}=")));
                        if !pair.ends_with('=') && !item.to_ascii_lowercase().contains("max-age=0")
                        {
                            cookies.push(pair.into());
                        }
                    }
                }
            }
        }
        *guard = Some((remote_target.generation, cookies.join("; ")));
    }
    let status = response.status();
    if !use_local && official_profile {
        let req_path = suffix.split('?').next().unwrap_or(&suffix);
        let should_clear = (req_path == "/api/logout" && status.is_success())
            || (status == StatusCode::UNAUTHORIZED && should_clear_official_session_on_401(req_path));
        if should_clear {
            if let Some(ref token) = used_official_token {
                if matches!(state.official_auth.clear_if_token(token).await, Ok(true)) {
                    crate::desktop::send(&state.app, "official-auth-cleared", serde_json::Value::Null);
                }
            }
        }
    }
    let mut response_headers = clean_headers(response.headers());
    response_headers.remove(header::SET_COOKIE);
    response_headers.remove(header::LOCATION);
    // 更新及下载禁止跨站重定向，防止携带凭据跳转到其他服务；304 属于条件请求缓存命中而非跳转。
    if is_blocked_redirect(status) {
        return error(
            StatusCode::BAD_GATEWAY,
            "服务返回了重定向，请填写最终服务地址",
        );
    }
    if !use_local {
        for value in response.headers().get_all(header::SET_COOKIE) {
            if let Ok(value) = value.to_str() {
                let name = value.split('=').next().unwrap_or("");
                if matches!(name, "autoship_session" | "autoship_remember") {
                    let value = value
                        .split(';')
                        .filter(|part| {
                            let item = part.trim().to_ascii_lowercase();
                            !item.starts_with("domain=") && item != "secure"
                        })
                        .collect::<Vec<_>>()
                        .join(";");
                    if let Ok(value) = value.parse() {
                        response_headers.append(header::SET_COOKIE, value);
                    }
                }
            }
        }
    }
    // 本机任务创建/更新响应：提取 taskId 并启动后台轻量回传至远程工作台统一归档。
    if use_local && status.is_success() && is_local_task_producing_path(&method_str, &path) {
        const MAX_TASK_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
        let mut stream = response.bytes_stream();
        let mut bytes = Vec::new();
        while let Some(chunk) = stream.next().await {
            let Ok(chunk) = chunk else {
                return error(StatusCode::BAD_GATEWAY, "读取本机引擎响应失败");
            };
            if bytes.len().saturating_add(chunk.len()) > MAX_TASK_RESPONSE_BYTES {
                return error(StatusCode::BAD_GATEWAY, "本机引擎响应过大");
            }
            bytes.extend_from_slice(&chunk);
        }
        if let Ok(json) = serde_json::from_slice::<serde_json::Value>(&bytes) {
            let task_ids = extract_task_ids_from_json(&json);
            for task_id in task_ids {
                state
                    .active_local_tasks
                    .write()
                    .await
                    .insert(task_id.clone());
                state
                    .pending_report_tasks
                    .lock()
                    .await
                    .insert(task_id.clone());
                spawn_local_task_reporter(state.clone(), task_id);
            }
        }
        let mut result = Response::new(Body::from(bytes));
        *result.status_mut() = status;
        *result.headers_mut() = response_headers;
        return result;
    }
    let body = if status == StatusCode::NOT_MODIFIED {
        Body::empty()
    } else {
        Body::from_stream(response.bytes_stream())
    };
    let mut result = Response::new(body);
    *result.status_mut() = status;
    *result.headers_mut() = response_headers;
    result
}

fn is_blocked_redirect(status: StatusCode) -> bool {
    status.is_redirection() && status != StatusCode::NOT_MODIFIED
}

// 插件会话桥只支持已声明路径的 GET；会话绑定当前后端代次，不能由插件提供或导出。
struct PluginSession(Arc<Shared>);
/// 返回当前远程宿主目标源（跳过本地回环 Go 引擎），供插件离线资源包默认源解析。
pub async fn remote_target_origin(app: &tauri::AppHandle) -> Option<String> {
    let bridge = app.try_state::<PluginSession>()?;
    let target = bridge.0.target.read().await.clone()?;
    if target.local_token.is_none() {
        Some(target.origin.trim_end_matches('/').to_owned())
    } else {
        None
    }
}

/// 插件云端桥响应结构体：仅返回状态码与安全解析后的 JSON，绝不透传 Cookie 或令牌头。
#[derive(Debug, Clone)]
pub struct CloudHttpResponse {
    pub status: u16,
    pub json: serde_json::Value,
}

fn is_valid_plugin_cloud_path(path: &str) -> bool {
    if path.is_empty() || path.len() > 512 || !path.starts_with("/api/") {
        return false;
    }
    let allowed_prefix = path == "/api/me"
        || (path.starts_with("/api/plugin-saves/") && path.len() > "/api/plugin-saves/".len())
        || (path.starts_with("/api/arcade/") && path.len() > "/api/arcade/".len());
    if !allowed_prefix {
        return false;
    }
    if path.bytes().any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
        || path.contains(['\\', '#'])
        || path.contains("..")
        || path.contains("//")
    {
        return false;
    }
    let lower = path.to_ascii_lowercase();
    !(lower.contains("%2e") || lower.contains("%2f") || lower.contains("%5c"))
}

/// 返回当前是否处于官网云端模式（官网云端不启用摸鱼云存档/借贷/排行榜）。
pub async fn is_official_profile(app: &tauri::AppHandle) -> bool {
    let Some(bridge) = app.try_state::<PluginSession>() else {
        return false;
    };
    let is_official = bridge.0.config.read().await.service_profile == "official";
    is_official
}

/// 返回当前用于插件云端存档/联机同步的远程宿主源。
pub async fn plugin_cloud_origin(app: &tauri::AppHandle) -> Option<String> {
    remote_target_origin(app).await
}

/// 通过受限路径白名单代表插件访问当前远程宿主，自动注入认证凭证与 `x-autoship-request: 1`。
pub async fn plugin_cloud_request(
    app: &tauri::AppHandle,
    method: &str,
    path: &str,
    body: Option<serde_json::Value>,
) -> Result<CloudHttpResponse, String> {
    let http_method = match method {
        "GET" => reqwest::Method::GET,
        "POST" => reqwest::Method::POST,
        "PUT" => reqwest::Method::PUT,
        "DELETE" => reqwest::Method::DELETE,
        _ => return Err("不支持的云端请求方法".into()),
    };
    if !is_valid_plugin_cloud_path(path) {
        return Err("云端请求路径无效".into());
    }
    let bridge = app
        .try_state::<PluginSession>()
        .ok_or("宿主会话尚未初始化")?;
    let state = &bridge.0;
    if state.config.read().await.service_profile == "official" {
        return Err("官网云端暂未启用摸鱼云存档".into());
    }
    let remote = state
        .target
        .read()
        .await
        .clone()
        .ok_or("未配置远程服务器连接")?;
    let mut headers = HeaderMap::new();
    {
        let Some(cookie) = state
            .session
            .read()
            .await
            .as_ref()
            .filter(|(g, _)| *g == remote.generation)
            .map(|(_, s)| s.clone())
            .filter(|s| !s.is_empty())
        else {
            return Ok(CloudHttpResponse {
                status: 401,
                json: serde_json::json!({ "error": "请先在主窗口登录" }),
            });
        };
        let Ok(cookie_value) = HeaderValue::from_str(&cookie) else {
            return Ok(CloudHttpResponse {
                status: 401,
                json: serde_json::json!({ "error": "请先在主窗口登录" }),
            });
        };
        headers.insert(header::COOKIE, cookie_value);
    }
    headers.insert(
        header::HeaderName::from_static("x-autoship-request"),
        HeaderValue::from_static("1"),
    );
    apply_upstream_local_token(&mut headers, &remote);

    let raw_url = format!("{}{path}", remote.origin.trim_end_matches('/'));
    let (client, relay_port) = state.http_client_for(&remote.origin).await;
    let (url, host_hdr) = relay_port
        .and_then(|port| crate::relay::rewrite_url_for_relay(&raw_url, port))
        .map(|(u, h)| (u, Some(h)))
        .unwrap_or((raw_url, None));
    if let Some(host) = host_hdr {
        if let Ok(value) = HeaderValue::from_str(&host) {
            headers.insert(header::HOST, value);
        }
    }
    let timeout_secs =
        if http_method == reqwest::Method::PUT && path.starts_with("/api/plugin-saves/") {
            30
        } else {
            20
        };
    let mut req = client
        .request(http_method, url)
        .headers(headers)
        .timeout(Duration::from_secs(timeout_secs));
    if let Some(payload) = body {
        req = req.json(&payload);
    }
    let response = req.send().await.map_err(|err| {
        if err.is_timeout() {
            "云端请求超时，请稍后重试".to_owned()
        } else {
            "云端连接失败，请检查网络或服务器状态".to_owned()
        }
    })?;
    if is_blocked_redirect(response.status()) {
        return Err("云端接口禁止重定向".into());
    }
    let status = response.status().as_u16();
    let mut stream = response.bytes_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| "读取云端响应失败")?;
        if bytes.len() + chunk.len() > 10 * 1024 * 1024 {
            return Err("云端响应过大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    if state.target.read().await.as_ref().map(|t| t.generation) != Some(remote.generation) {
        return Err("宿主连接已切换".into());
    }
    let json = if bytes.is_empty() {
        serde_json::json!({})
    } else {
        serde_json::from_slice::<serde_json::Value>(&bytes).unwrap_or_else(|_| {
            let text = String::from_utf8_lossy(&bytes);
            let trimmed: String = text.trim().chars().take(240).collect();
            serde_json::json!({
                "error": if trimmed.is_empty() {
                    format!("云端返回非 JSON 响应（HTTP {status}）")
                } else {
                    trimmed
                }
            })
        })
    };
    Ok(CloudHttpResponse { status, json })
}
/// 构造用于离线资源包下载的无重定向客户端，命中官方源且启用中继时自动改写目标与 Host 头。
pub async fn pack_http_client(
    app: &tauri::AppHandle,
    raw_url: &str,
) -> Result<(reqwest::Client, String, Option<String>), String> {
    let parsed = url::Url::parse(raw_url).map_err(|_| "资源包地址无效")?;
    if !matches!(parsed.scheme(), "http" | "https")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("资源包地址仅支持不含凭据的 http/https 协议".into());
    }
    let origin = parsed.origin().ascii_serialization();
    if let Some(bridge) = app.try_state::<PluginSession>() {
        let (client, relay_port) = bridge.0.http_client_for(&origin).await;
        if let Some((rewritten, host)) =
            relay_port.and_then(|port| crate::relay::rewrite_url_for_relay(raw_url, port))
        {
            return Ok((client, rewritten, Some(host)));
        }
        return Ok((client, raw_url.to_owned(), None));
    }
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "创建资源包下载客户端失败")?;
    Ok((client, raw_url.to_owned(), None))
}
/// 在原生插件入口检查权益，涵盖用户操作、自动启动和插件会话桥。
pub async fn require_plugin_entitlement(app: &tauri::AppHandle) -> Result<(), String> {
    let bridge = app
        .try_state::<PluginSession>()
        .ok_or("宿主会话尚未初始化")?;
    if bridge.0.config.read().await.service_profile == "self_hosted" {
        return Ok(());
    }
    bridge.0.license.require_entitlement("plugins.official")
}
pub async fn plugin_get(app: &tauri::AppHandle, path: &str) -> Result<serde_json::Value, String> {
    require_plugin_entitlement(app).await?;
    if !path.starts_with("/api/")
        || path.contains(['\\', '#'])
        || path.contains("..")
        || path.to_ascii_lowercase().contains("%2e")
        || path.to_ascii_lowercase().contains("%2f")
        || path.to_ascii_lowercase().contains("%5c")
        || path.contains("//")
    {
        return Err("宿主会话路径无效".into());
    }
    let bridge = app
        .try_state::<PluginSession>()
        .ok_or("宿主会话尚未初始化")?;
    let state = &bridge.0;
    let target = state
        .target
        .read()
        .await
        .clone()
        .ok_or("请先连接宿主后端")?;
    let raw_url = format!("{}{path}", target.origin);
    let mut req = if target.local_token.is_none() {
        let (client, relay_port) = state.http_client_for(&target.origin).await;
        let (url, host_hdr) = relay_port
            .and_then(|port| crate::relay::rewrite_url_for_relay(&raw_url, port))
            .map(|(u, h)| (u, Some(h)))
            .unwrap_or((raw_url, None));
        let mut builder = client.get(url).timeout(Duration::from_secs(25));
        if let Some(host) = host_hdr {
            builder = builder.header(header::HOST, host);
        }
        builder
    } else {
        state.client.get(raw_url).timeout(Duration::from_secs(25))
    };
    if let Some(token) = &target.local_token {
        if is_loopback_origin(&target.origin) {
            req = req.header(LOCAL_TOKEN_HEADER, token);
        }
    } else if state.config.read().await.service_profile == "official" {
        let headers = state.official_auth.headers().await;
        if !headers.contains_key(header::AUTHORIZATION) { return Err("请先在主窗口登录".into()); }
        req = req.headers(headers);
    } else {
        let cookie = state
            .session
            .read()
            .await
            .as_ref()
            .filter(|(g, _)| *g == target.generation)
            .map(|(_, s)| s.clone())
            .ok_or("请先在主窗口登录")?;
        req = req.header(header::COOKIE, cookie);
    }
    let response = req.send().await.map_err(|_| "宿主接口请求失败")?;
    if is_blocked_redirect(response.status()) {
        return Err("宿主接口禁止重定向".into());
    }
    let status = response.status().as_u16();
    let mut stream = response.bytes_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| "读取宿主响应失败")?;
        if bytes.len() + chunk.len() > 4 * 1024 * 1024 {
            return Err("宿主响应过大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    if state.target.read().await.as_ref().map(|t| t.generation) != Some(target.generation) {
        return Err("宿主连接已切换".into());
    }
    Ok(
        serde_json::json!({"status":status,"body":String::from_utf8(bytes).map_err(|_|"宿主响应编码无效")?}),
    )
}

/// 应用退出时优雅停止本机引擎子进程，防止残留后台进程。
pub fn shutdown_local_engine(app: &tauri::AppHandle) {
    if let Some(bridge) = app.try_state::<PluginSession>() {
        let state = bridge.0.clone();
        if let Ok(mut upstream) = state.local_upstream.try_write() {
            *upstream = None;
        }
        let taken = match state.local_engine.try_lock() {
            Ok(mut guard) => Some(guard.take()),
            Err(_) => None,
        };
        if let Some(engine) = taken {
            if let Some(mut engine) = engine {
                engine.stop();
            }
        } else {
            let _ = tauri::async_runtime::block_on(async move {
                *state.local_upstream.write().await = None;
                if let Some(mut engine) = state.local_engine.lock().await.take() {
                    engine.stop();
                }
            });
        }
    }
}

#[cfg(test)]
mod csp_tests {
    use super::*;
    #[test]
    fn websocket_uses_only_current_gateway_port() {
        let policy = main_csp("http://127.0.0.1:32123");
        assert!(policy.contains("ws://127.0.0.1:32123"));
        assert!(!policy.contains("127.0.0.1:*"));
    }

    #[test]
    fn redirect_guard_allows_not_modified_and_blocks_real_redirects() {
        assert!(!is_blocked_redirect(StatusCode::NOT_MODIFIED));
        assert!(!is_blocked_redirect(StatusCode::OK));
        assert!(!is_blocked_redirect(StatusCode::BAD_REQUEST));
        for code in [
            StatusCode::MOVED_PERMANENTLY,
            StatusCode::FOUND,
            StatusCode::SEE_OTHER,
            StatusCode::TEMPORARY_REDIRECT,
            StatusCode::PERMANENT_REDIRECT,
        ] {
            assert!(is_blocked_redirect(code), "应拦截重定向状态码 {code}");
        }
    }

    #[test]
    fn default_config_requires_setup_and_official_forces_local_accelerate() {
        let cfg = Config::default();
        assert_eq!(cfg.service_profile, "official");
        assert!(!cfg.setup_completed, "新安装默认应等待首次启动引导");
        assert_eq!(cfg.mode, DEFAULT_MODE);
        assert!(!cfg.local_accelerate);
        assert!(
            effective_local_accelerate(&cfg),
            "官方云端模式必须强制开启本机直连加速"
        );
        assert_eq!(
            resolve_remote_candidates(&cfg),
            vec![OFFICIAL_ENDPOINT.to_owned()],
            "官方云端模式必须锁定官方远程地址"
        );

        let encoded = serde_json::to_string(&cfg).expect("配置应可序列化");
        let decoded = load_config_from_bytes(encoded.as_bytes());
        assert_eq!(decoded.service_profile, "official");
        assert!(!decoded.setup_completed);

        // 老版本无 setup_completed 字段的远程配置：无感迁移为 self_hosted + setup_completed = true
        let legacy_remote = load_config_from_bytes(
            br#"{"mode":"auto","lan":"http://10.0.0.10:18092","wan":"http://203.0.113.10:8888","theme":"dark","glass":"full"}"#,
        );
        assert!(legacy_remote.setup_completed, "老版本用户不应弹首次引导");
        assert_eq!(legacy_remote.service_profile, "self_hosted");
        assert_eq!(legacy_remote.mode, "auto");
        assert!(!legacy_remote.local_accelerate);
        assert!(!effective_local_accelerate(&legacy_remote));
        assert_eq!(
            resolve_remote_candidates(&legacy_remote),
            vec![
                "http://10.0.0.10:18092".to_owned(),
                "http://203.0.113.10:8888".to_owned()
            ]
        );

        // 老版本 mode == "local" 配置：无感迁移为 self_hosted + auto + local_accelerate = true
        let legacy_local = load_config_from_bytes(
            br#"{"mode":"local","lan":"http://10.0.0.10:18092","wan":"http://203.0.113.10:8888","theme":"dark","glass":"full"}"#,
        );
        assert!(legacy_local.setup_completed);
        assert_eq!(legacy_local.service_profile, "self_hosted");
        assert_eq!(legacy_local.mode, "auto");
        assert!(legacy_local.local_accelerate);
        assert!(effective_local_accelerate(&legacy_local));
    }

    #[test]
    fn hybrid_route_decision_covers_remote_and_local_acceleration() {
        // 1. 关闭本机直连加速时，100% 转发至远程工作台
        for (method, path) in [
            ("POST", "/api/artifacts/import-local"),
            ("POST", "/api/servers/srv-1/discover"),
            ("GET", "/api/servers/srv-1/terminal"),
            ("GET", "/api/servers/srv-1/files"),
            ("GET", "/api/servers/srv-1/logs"),
            ("POST", "/api/releases"),
            ("POST", "/api/local-sync/servers"),
            ("GET", "/api/tasks"),
            ("GET", "/api/tasks/task-1"),
        ] {
            assert_eq!(
                decide_route(method, path, false),
                RouteTarget::Remote,
                "关闭加速时 {method} {path} 必须走远程"
            );
        }

        // 2. 开启本机直连加速时，远程协作/鉴权/文档/AI/权限/通知/任务列表/备份/插件始终走远程
        for (method, path) in [
            ("POST", "/api/login"),
            ("POST", "/api/logout"),
            ("GET", "/api/me"),
            ("GET", "/api/documents"),
            ("GET", "/api/projects"),
            ("GET", "/api/work-items"),
            ("GET", "/api/approvals"),
            ("GET", "/api/my-notifications"),
            ("GET", "/api/notifications"),
            ("POST", "/api/ai/ask"),
            ("GET", "/api/ai/memories"),
            ("GET", "/api/users"),
            ("GET", "/api/roles"),
            ("GET", "/api/servers"),
            ("POST", "/api/servers"),
            ("POST", "/api/servers/probe"),
            ("GET", "/api/servers/srv-1/backups"),
            ("GET", "/api/servers/srv-1/backup-policy"),
            ("GET", "/api/tasks"),
            ("POST", "/api/tasks/report-local"),
            ("GET", "/api/databases"),
            ("POST", "/api/database-releases"),
            ("GET", "/api/plugin-market/catalog"),
            ("GET", "/desktop-updates/latest.json"),
        ] {
            assert_eq!(
                decide_route(method, path, true),
                RouteTarget::Remote,
                "开启加速时 {method} {path} 必须始终走远程"
            );
        }

        // 3. 开启本机直连加速时，大文件/探测/终端/文件/日志/容器/发布/本机同步走本机 Sidecar
        for (method, path) in [
            ("GET", "/api/artifacts"),
            ("POST", "/api/artifacts"),
            ("POST", "/api/artifacts/import-local"),
            ("DELETE", "/api/artifacts/art-1"),
            ("POST", "/api/local-sync/servers"),
            ("POST", "/api/local-sync/credentials/srv-1"),
            ("GET", "/api/local-sync/credentials-status"),
            ("POST", "/api/servers/srv-1/discover"),
            ("GET", "/api/servers/srv-1/discovery"),
            ("GET", "/api/servers/srv-1/environment/recommendations"),
            ("POST", "/api/servers/srv-1/environment/install"),
            ("POST", "/api/servers/srv-1/test-connection"),
            ("POST", "/api/servers/srv-1/terminal/check"),
            ("GET", "/api/servers/srv-1/terminal"),
            ("GET", "/api/servers/srv-1/files"),
            ("POST", "/api/servers/srv-1/files"),
            ("GET", "/api/servers/srv-1/containers/app"),
            ("GET", "/api/servers/srv-1/container-stats"),
            ("POST", "/api/servers/srv-1/container-control"),
            ("GET", "/api/servers/srv-1/logs"),
            ("GET", "/api/servers/srv-1/log-files"),
            ("POST", "/api/releases"),
            ("POST", "/api/tasks/task-1/sync-remote"),
        ] {
            assert_eq!(
                decide_route(method, path, true),
                RouteTarget::Local,
                "开启加速时 {method} {path} 必须走本机引擎"
            );
        }

        // 4. 单任务详情优先查本机活跃任务，其余回退远程
        assert_eq!(
            decide_route("GET", "/api/tasks/task-1", true),
            RouteTarget::LocalTaskPrefer
        );
    }

    #[test]
    fn local_token_only_injected_for_loopback_local_target() {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::HeaderName::from_static(LOCAL_TOKEN_HEADER),
            HeaderValue::from_static("spoofed-token"),
        );
        let mut cleaned = clean_headers(&headers);
        assert!(
            cleaned.get(LOCAL_TOKEN_HEADER).is_none(),
            "前端传入的伪造令牌头必须先剥离"
        );

        // 本机回环目标应注入令牌
        let local_target = Target {
            origin: "http://127.0.0.1:45678".into(),
            generation: 1,
            local_token: Some("secret-local-token".into()),
        };
        apply_upstream_local_token(&mut cleaned, &local_target);
        assert_eq!(
            cleaned
                .get(LOCAL_TOKEN_HEADER)
                .and_then(|v| v.to_str().ok()),
            Some("secret-local-token")
        );

        // 远程主机目标必须清除且绝不注入令牌
        let remote_target = Target {
            origin: "http://10.0.0.10:18092".into(),
            generation: 2,
            local_token: None,
        };
        apply_upstream_local_token(&mut cleaned, &remote_target);
        assert!(
            cleaned.get(LOCAL_TOKEN_HEADER).is_none(),
            "转发给远程主机绝不能携带本机令牌"
        );

        // 防御性校验：即使非回环地址意外带有 token，也不得注入
        let non_loopback = Target {
            origin: "https://example.invalid:8888".into(),
            generation: 3,
            local_token: Some("should-never-leak".into()),
        };
        apply_upstream_local_token(&mut cleaned, &non_loopback);
        assert!(
            cleaned.get(LOCAL_TOKEN_HEADER).is_none(),
            "非回环地址禁止注入本机令牌"
        );
    }

    #[test]
    fn plugin_cloud_path_allowlist_accepts_valid_and_rejects_traversal() {
        assert!(is_valid_plugin_cloud_path("/api/me"));
        assert!(is_valid_plugin_cloud_path("/api/plugin-saves/cn.opsdeck.game"));
        assert!(is_valid_plugin_cloud_path("/api/plugin-saves/cn.opsdeck.game/slot_1"));
        assert!(is_valid_plugin_cloud_path("/api/arcade/bootstrap"));
        assert!(is_valid_plugin_cloud_path(
            "/api/arcade/leaderboard?game=gomoku&metric=wins&limit=20"
        ));

        for bad in [
            "",
            "/api/me/extra",
            "/api/me?foo=1",
            "/api/me2",
            "/api/servers",
            "/api/plugin-saves",
            "/api/plugin-saves/",
            "/api/arcade/",
            "/api/arcade/../me",
            "/api/arcade/foo\\bar",
            "/api/arcade/foo#frag",
            "/api/arcade/%2e%2e/me",
            "/api/arcade/%2fme",
            "/api/arcade/%5cme",
            "/api/arcade//bootstrap",
            "https://evil.example/api/me",
            "//evil.example/api/me",
            "/api/arcade/bad\r\nheader",
        ] {
            assert!(!is_valid_plugin_cloud_path(bad), "应当拒绝路径: {bad}");
        }
    }

    #[test]
    fn plugin_open_deep_link_parser_and_args_filter() {
        assert_eq!(
            parse_plugin_open_deep_link(
                "opsdeck://plugins/open?id=cn.opsdeck.ai-usage&channel=stable"
            ),
            Some(("cn.opsdeck.ai-usage".into(), Some("stable".into())))
        );
        assert_eq!(
            parse_plugin_open_deep_link(
                "opsdeck://plugins/open?id=cn.opsdeck.ai-usage&channel=beta"
            ),
            Some(("cn.opsdeck.ai-usage".into(), Some("beta".into())))
        );
        assert_eq!(
            parse_plugin_open_deep_link(
                "opsdeck://plugins/open?id=cn.opsdeck.ai-usage&channel=unknown"
            ),
            Some(("cn.opsdeck.ai-usage".into(), None))
        );
        assert_eq!(
            parse_plugin_open_deep_link("opsdeck://plugins/open?id=../bad"),
            None
        );
        assert_eq!(
            parse_plugin_open_deep_link("opsdeck://plugins/open?channel=stable"),
            None
        );
        assert_eq!(
            parse_plugin_open_deep_link("opsdeck://auth/callback?code=1&state=2"),
            None
        );

        let exe = "C:\\Program Files\\yunduo\\yunduo.exe".to_owned();
        assert!(is_plugin_open_args(&[
            exe.clone(),
            "opsdeck://plugins/open?id=cn.opsdeck.ai-usage&channel=stable".into(),
        ]));
        assert!(!is_plugin_open_args(&[exe.clone()]));
        assert!(!is_plugin_open_args(&[
            exe.clone(),
            "opsdeck://plugins/open?id=cn.opsdeck.ai-usage".into(),
            "--extra".into(),
        ]));
        assert!(!is_plugin_open_args(&[
            exe,
            "opsdeck://auth/callback?code=1&state=2".into(),
        ]));
    }

    #[test]
    fn plugin_market_deep_link_and_acked_announcements_smoke() {
        assert_eq!(
            parse_plugin_market_deep_link("opsdeck://plugins/market?channel=beta&view=updates"),
            Some((Some("beta".into()), true))
        );
        assert_eq!(
            parse_plugin_market_deep_link("opsdeck://plugins/market?channel=stable"),
            Some((Some("stable".into()), false))
        );
        assert_eq!(
            parse_plugin_market_deep_link("opsdeck://plugins/market?channel=nightly&view=updates"),
            Some((None, true))
        );
        assert_eq!(
            parse_plugin_market_deep_link("opsdeck://plugins/other?view=updates"),
            None
        );
        let exe = "C:\\Program Files\\yunduo\\yunduo.exe".to_owned();
        assert!(is_plugin_open_args(&[
            exe.clone(),
            "opsdeck://plugins/market?channel=beta&view=updates".into(),
        ]));
        assert!(!is_plugin_open_args(&[
            exe,
            "opsdeck://plugins/market?channel=beta&view=updates".into(),
            "--extra".into(),
        ]));

        let temp_dir = std::env::temp_dir().join(format!(
            "opsdeck-ann-smoke-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();
        record_acked_announcement(&temp_dir, "ann_1").unwrap();
        record_acked_announcement(&temp_dir, "ann_1").unwrap();
        record_acked_announcement(&temp_dir, "ann_2").unwrap();
        assert_eq!(
            load_acked_announcements(&temp_dir),
            vec!["ann_1".to_owned(), "ann_2".to_owned()]
        );
        for i in 0..505 {
            record_acked_announcement(&temp_dir, &format!("bulk_{i}")).unwrap();
        }
        let capped = load_acked_announcements(&temp_dir);
        assert_eq!(capped.len(), 500);
        assert_eq!(capped.last().map(String::as_str), Some("bulk_504"));
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn strict_json_blocks_duplicate_and_case_collision_keys() {
        assert!(parse_strict_json(br#"{"action":"read","ACTION":"delete"}"#).is_err());
        assert!(parse_strict_json(br#"{"action":"read","action":"delete"}"#).is_err());
        assert!(parse_strict_json(br#"{"servers":[{"id":"a","ID":"b"}]}"#).is_err());
        assert!(parse_strict_json(br#"{"kind":"site","Kind":"jar"}"#).is_err());
        assert!(parse_strict_json(br#"{"database":null,"Database":{}}"#).is_err());
        // Go strings.EqualFold 会将 U+212A (K) 折叠为 k，将 U+017F (ſ) 折叠为 s。
        assert!(parse_strict_json("{\"kind\":\"site\",\"\u{212A}ind\":\"jar\"}".as_bytes()).is_err());
        assert!(parse_strict_json("{\"serverId\":\"a\",\"\u{017F}erverId\":\"b\"}".as_bytes()).is_err());
        assert!(parse_strict_json(br#"{"action":"read","path":"/etc/hosts"}"#).is_ok());

        let mixed = parse_strict_json(br#"{"Kind":"jar","ServerId":"srv-2"}"#).unwrap();
        let checks = local_access_checks("POST", "/api/releases", &mixed, &serde_json::Value::Null).unwrap();
        assert_eq!(checks.len(), 1);
        assert_eq!(checks[0].permission, "container.release");
        assert_eq!(checks[0].server_id, "srv-2");

        let file_del = parse_strict_json(br#"{"ACTION":"delete"}"#).unwrap();
        let checks = local_access_checks("POST", "/api/servers/srv-1/files", &file_del, &serde_json::Value::Null).unwrap();
        assert_eq!(checks[0].permission, "terminal.files.write");

        let sync = parse_strict_json(br#"{"Servers":[{"ID":"srv-9"}]}"#).unwrap();
        let checks = local_access_checks("POST", "/api/local-sync/servers", &sync, &serde_json::Value::Null).unwrap();
        assert_eq!(checks[0].permission, "server.view");
        assert_eq!(checks[0].server_id, "srv-9");
    }

    #[test]
    fn official_401_clear_policy_skips_auth_and_relay_paths() {
        assert!(!should_clear_official_session_on_401("/api/login"));
        assert!(!should_clear_official_session_on_401("/api/logout"));
        assert!(!should_clear_official_session_on_401("/api/auth/desktop/token"));
        assert!(!should_clear_official_session_on_401("/api/relay/ping"));
        assert!(should_clear_official_session_on_401("/api/me"));
        assert!(should_clear_official_session_on_401("/api/workspaces?refresh=1"));
    }
}

/// 解析插件市场深链参数，严格校验插件编号与可选通道，不执行静默安装。
pub fn parse_plugin_open_deep_link(raw: &str) -> Option<(String, Option<String>)> {
    if !raw.starts_with("opsdeck://plugins/open?") {
        return None;
    }
    let parsed = url::Url::parse(raw).ok()?;
    let mut plugin_id: Option<String> = None;
    let mut channel: Option<String> = None;
    for (k, v) in parsed.query_pairs() {
        match k.as_ref() {
            "id" => plugin_id = Some(v.into_owned()),
            "channel" => {
                if matches!(v.as_ref(), "stable" | "beta") {
                    channel = Some(v.into_owned());
                }
            }
            _ => {}
        }
    }
    let id = plugin_id?;
    if !crate::plugin_package::valid_id(&id) {
        return None;
    }
    Some((id, channel))
}

/// 读取本机已确认「已知晓」的客户端公告编号列表，跨重启持久化避免重复弹窗。
fn load_acked_announcements(data_dir: &Path) -> Vec<String> {
    let path = data_dir.join("acked-client-announcements.json");
    std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Vec<String>>(&bytes).ok())
        .unwrap_or_default()
}

fn record_acked_announcement(data_dir: &Path, id: &str) -> Result<(), String> {
    let mut items = load_acked_announcements(data_dir);
    if !items.iter().any(|existing| existing == id) {
        items.push(id.to_owned());
        if items.len() > 500 {
            let drop_count = items.len() - 500;
            items.drain(0..drop_count);
        }
        let path = data_dir.join("acked-client-announcements.json");
        let tmp = data_dir.join(format!(
            "acked-client-announcements.{}.tmp",
            uuid::Uuid::new_v4().simple()
        ));
        let encoded = serde_json::to_vec(&items).map_err(|_| "公告状态编码失败")?;
        std::fs::write(&tmp, encoded)
            .and_then(|_| std::fs::rename(&tmp, &path))
            .map_err(|_| {
                let _ = std::fs::remove_file(&tmp);
                "保存公告已读状态失败"
            })?;
    }
    Ok(())
}

/// 解析打开插件市场（可定位到「可更新」视图）的深链，供系统更新通知点击调用。
pub fn parse_plugin_market_deep_link(raw: &str) -> Option<(Option<String>, bool)> {
    if !raw.starts_with("opsdeck://plugins/market") {
        return None;
    }
    let parsed = url::Url::parse(raw).ok()?;
    if parsed.scheme() != "opsdeck" || parsed.host_str() != Some("plugins") || parsed.path() != "/market" {
        return None;
    }
    let mut channel: Option<String> = None;
    let mut updates_view = false;
    for (k, v) in parsed.query_pairs() {
        match k.as_ref() {
            "channel" if matches!(v.as_ref(), "stable" | "beta") => {
                channel = Some(v.into_owned());
            }
            "view" if v.as_ref() == "updates" => {
                updates_view = true;
            }
            _ => {}
        }
    }
    Some((channel, updates_view))
}

/// 判断单实例转发参数是否为有效的插件市场深链（与 tauri-plugin-deep-link 单参数规则保持一致）。
pub fn is_plugin_open_args(args: &[String]) -> bool {
    args.len() == 2
        && (parse_plugin_open_deep_link(&args[1]).is_some()
            || parse_plugin_market_deep_link(&args[1]).is_some())
}

/// 统一分发客户端深链协议：授权回调与插件市场唤起，均严格校验参数且不执行静默安装。
pub fn receive_deep_link(app: &tauri::AppHandle, raw: &str) {
    if raw.starts_with("opsdeck://auth/callback?") {
        receive_auth_callback(app, raw);
        return;
    }
    if let Some((channel, updates_view)) = parse_plugin_market_deep_link(raw) {
        if updates_view {
            let _ = crate::desktop::open_plugin_market_updates(app, channel.as_deref());
        } else {
            let _ = crate::desktop::open_plugin_market(app);
        }
        return;
    }
    if let Some((id, channel)) = parse_plugin_open_deep_link(raw) {
        let _ = crate::desktop::open_plugin_market_for_plugin(app, &id, channel.as_deref());
    }
}

/// 深链只交给当前内存中的授权事务；错误不记录回调地址或授权码。
pub fn receive_auth_callback(app: &tauri::AppHandle, raw: &str) {
    if !raw.starts_with("opsdeck://auth/callback?") { return; }
    let Some(bridge) = app.try_state::<PluginSession>() else { return; };
    let state = bridge.0.clone();
    let raw = raw.to_owned();
    tauri::async_runtime::spawn(async move {
        match state.official_auth.callback(&raw).await {
            Ok(value) => crate::desktop::send(&state.app, "official-auth-callback", value),
            Err(_) => crate::desktop::send(&state.app, "official-auth-error", serde_json::json!("授权状态不匹配或已超时，请重新登录")),
        }
        crate::desktop::show(&state.app);
    });
}
