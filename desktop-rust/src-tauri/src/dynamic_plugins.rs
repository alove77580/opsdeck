// 作者：Lethe；创建日期：2026-12-11。
// 签名静态插件运行时；每个窗口使用独立回环端口和能力令牌，不共享主体接口权限。
use crate::plugin_package::{self as package, Catalog, Manifest, Release};
use axum::{
    body::Body,
    extract::State,
    http::{header, Request, StatusCode},
    response::{IntoResponse, Response},
    Router,
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use tokio::sync::Mutex;

#[derive(Clone, Serialize, Deserialize)]
struct Installed {
    release: Release,
    enabled: bool,
    #[serde(default)]
    background: bool,
    #[serde(default)]
    epoch: u64,
    #[serde(default)]
    worker_epoch: u64,
}
#[derive(Default, Serialize, Deserialize)]
struct Registry {
    installed: BTreeMap<String, Installed>,
}
#[derive(Clone, Serialize)]
struct ActiveOperation {
    id: String,
    phase: String,
    downloaded: usize,
    total: usize,
}
struct RuntimeState {
    registry: Registry,
    catalog: Option<Catalog>,
    origin: Option<String>,
    origins: Vec<String>,
    error: String,
    channel: String,
    generation: u64,
    cards: BTreeMap<String, Value>,
    synced_lan: BTreeMap<String, (bool, bool)>,
    active_op: Option<ActiveOperation>,
}
#[derive(Clone)]
pub struct DynamicPlugins {
    app: tauri::AppHandle,
    root: PathBuf,
    state: Arc<Mutex<RuntimeState>>,
    // 市场变更锁：仅保护安装/卸载/启停/后台开关/切换通道，避免与插件运行时存储 IO 互相抢锁。
    operation: Arc<Mutex<()>>,
    // 运行时数据 IO 锁：保护存储、凭据、代理与网络白名单读写（锁序固定为 operation -> io_lock -> state）。
    io_lock: Arc<Mutex<()>>,
    // 原生局域网后台上下文同步锁：串行化 set_plugin_context 调用，严禁在持有 state 或 io_lock 时获取；
    // 只在释放 state/io_lock 后获取，锁内仅短时读取 state 后立即释放再异步通知 LanArcade。
    lan_sync_lock: Arc<Mutex<()>>,
    // 目录刷新锁：串行化 catalog 拉取，避免并发刷新覆盖或触发连接切换报错。
    refresh_lock: Arc<Mutex<()>>,
    client: reqwest::Client,
    // 插件 http.request 专用无重定向客户端，防止无代理时跟随 3xx 绕过 http_origins 白名单。
    http_client: reqwest::Client,
    packs: crate::plugin_packs::PackManager,
}
pub fn init(app: &tauri::AppHandle, data: PathBuf) {
    let root = data.join("plugins-v2");
    let _ = fs::create_dir_all(&root);
    let registry = fs::read(root.join("registry.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<Registry>(&b).ok())
        .unwrap_or_default();
    // 启动阶段在状态对外暴露前回收历史旧版本与异常残留 .tmp 目录，避免与市场变更竞态。
    let _ = prune_all_plugin_versions(&root, &registry);
    let channel = fs::read_to_string(root.join("channel"))
        .ok()
        .filter(|c| c == "stable" || c == "beta")
        .unwrap_or("stable".into());
    let runtime = DynamicPlugins {
        app: app.clone(),
        root,
        state: Arc::new(Mutex::new(RuntimeState {
            registry,
            catalog: None,
            origin: None,
            origins: Vec::new(),
            error: String::new(),
            channel,
            generation: 0,
            cards: BTreeMap::new(),
            synced_lan: BTreeMap::new(),
            active_op: None,
        })),
        operation: Arc::new(Mutex::new(())),
        io_lock: Arc::new(Mutex::new(())),
        lan_sync_lock: Arc::new(Mutex::new(())),
        refresh_lock: Arc::new(Mutex::new(())),
        client: crate::distribution::client(),
        http_client: new_plugin_http_client()
            .expect("failed to build plugin no-redirect http client"),
        packs: crate::plugin_packs::PackManager::new(),
    };
    let background_runtime = runtime.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(20)).await;
        let mut interval = tokio::time::interval(Duration::from_secs(30 * 60));
        loop {
            interval.tick().await;
            let has_origins = !background_runtime.state.lock().await.origins.is_empty();
            if has_origins && background_runtime.refresh_lock.try_lock().is_ok() {
                let _ = background_runtime.refresh().await;
            }
        }
    });
    app.manage(runtime.clone());
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(10));
        loop {
            interval.tick().await;
            let (webview_ids, lan_ids) = {
                let s = runtime.state.lock().await;
                let mut webview_ids = Vec::new();
                let mut lan_ids = std::collections::BTreeSet::<String>::new();
                for (id, synced) in &s.synced_lan {
                    let desired = s.registry.installed.get(id).and_then(|p| {
                        if p.release.manifest.lan_native_background {
                            Some((p.enabled, p.enabled && p.background))
                        } else {
                            None
                        }
                    });
                    if desired != Some(*synced) {
                        lan_ids.insert(id.clone());
                    }
                }
                for (id, p) in &s.registry.installed {
                    if p.release.manifest.lan_native_background {
                        if p.enabled {
                            let desired = (p.enabled, p.enabled && p.background);
                            if s.synced_lan.get(id).copied() != Some(desired) {
                                lan_ids.insert(id.clone());
                            }
                        }
                    } else if p.enabled && p.background && p.release.manifest.background.is_some() {
                        webview_ids.push(id.clone());
                    }
                }
                (webview_ids, lan_ids)
            };
            // 原生局域网后台在 lan_sync_lock 内重读最新 registry 后再决定启用或关闭，
            // 避免旧快照覆盖用户刚关闭的开关，也避免状态未变化时每 10s 重复调用。
            for id in lan_ids {
                runtime.sync_lan_plugin_state_inner(&id, true).await;
            }
            // 后台常驻保活不占用市场 operation 锁，避免每隔 10 秒让插件市场界面误报 busy。
            for id in webview_ids {
                let _ = runtime.open(&id, "__background").await;
            }
        }
    });
}
pub fn set_origins(app: &tauri::AppHandle, origins: Vec<String>) {
    if let Some(runtime) = app.try_state::<DynamicPlugins>() {
        let runtime = runtime.inner().clone();
        tauri::async_runtime::spawn(async move {
            {
                let mut s = runtime.state.lock().await;
                s.origins = origins;
                s.origin = None;
                s.catalog = None;
                s.generation += 1;
            }
            let _ = runtime.refresh().await;
        });
    }
}

/// 当启用/停用/切换外观主题包时，向所有已打开的独立插件窗口同步或移除自定义插件样式。
pub fn sync_theme_css(app: &tauri::AppHandle) {
    let Some(runtime) = app.try_state::<DynamicPlugins>() else {
        return;
    };
    let runtime = runtime.inner().clone();
    tauri::async_runtime::spawn(async move {
        let targets: Vec<(String, String)> = {
            let s = runtime.state.lock().await;
            let windows = runtime.app.webview_windows();
            let mut out = Vec::new();
            for id in s.registry.installed.keys() {
                let prefix = plugin_window_prefix(id);
                let bg_label = plugin_window_label(id, "__background");
                for label in windows.keys() {
                    if label.starts_with(&prefix) && *label != bg_label {
                        out.push((id.clone(), label.clone()));
                    }
                }
            }
            out
        };
        for (id, label) in targets {
            if let Some(win) = runtime.app.get_webview_window(&label) {
                let css = crate::themes::active_plugin_css(&runtime.app, &id);
                let _ = win.eval(&crate::theme_tokens::plugin_css_sync_script(css.as_deref()));
            }
        }
    });
}
fn json_write(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    let raw = serde_json::to_vec_pretty(value).map_err(|_| "插件状态编码失败")?;
    fs::write(&tmp, raw)
        .and_then(|_| fs::rename(&tmp, path))
        .map_err(|_| "插件状态保存失败".to_owned())
}
// 防止用户目录中的软链接、Windows 联接或路径替换跨出插件自己的目录。
fn no_links(root: &Path, path: &Path) -> Result<(), String> {
    let relative = path.strip_prefix(root).map_err(|_| "插件目录越界")?;
    let mut current = root.to_path_buf();
    for part in std::iter::once(None).chain(relative.components().map(Some)) {
        if let Some(part) = part {
            current.push(part);
        }
        if let Ok(meta) = fs::symlink_metadata(&current) {
            if meta.file_type().is_symlink() {
                return Err("插件目录包含链接".into());
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    return Err("插件目录包含重解析点".into());
                }
            }
        }
    }
    Ok(())
}
/// 清理指定插件目录下除 `keep_version` 外的旧版本目录与崩溃残留 `.tmp` 目录。
/// 仅在 `keep_version` 目录及其关键文件均真实存在且未含链接时执行；单项失败仅记录日志，不阻断主流程。
fn prune_plugin_versions(root: &Path, id: &str, keep_version: &str) -> usize {
    if !package::valid_id(id) || package::version(keep_version).is_err() {
        return 0;
    }
    let parent = root.join(id);
    let keep_dir = parent.join(keep_version);
    let keep_pkg = keep_dir.join("package.opsp");
    let keep_rel = keep_dir.join("release.json");
    if no_links(root, &keep_pkg).is_err() || no_links(root, &keep_rel).is_err() {
        return 0;
    }
    let is_regular_file = |path: &Path| {
        fs::symlink_metadata(path)
            .map(|m| m.file_type().is_file())
            .unwrap_or(false)
    };
    let keep_ok = fs::symlink_metadata(&keep_dir)
        .map(|m| m.file_type().is_dir())
        .unwrap_or(false)
        && is_regular_file(&keep_pkg)
        && is_regular_file(&keep_rel);
    if !keep_ok {
        return 0;
    }
    let entries = match fs::read_dir(&parent) {
        Ok(entries) => entries,
        Err(err) => {
            eprintln!("[dynamic_plugins] 读取插件目录失败 ({id}): {err}");
            return 0;
        }
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name();
        if name == keep_version {
            continue;
        }
        let path = entry.path();
        if no_links(root, &path).is_err() {
            eprintln!(
                "[dynamic_plugins] 跳过异常插件目录 ({id}/{}): 包含链接或越界",
                name.to_string_lossy()
            );
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.file_type().is_dir() {
            continue;
        }
        match fs::remove_dir_all(&path) {
            Ok(()) => removed += 1,
            Err(err) => eprintln!(
                "[dynamic_plugins] 清理插件旧版本目录失败 ({id}/{}): {err}",
                name.to_string_lossy()
            ),
        }
    }
    removed
}

/// 启动时按已成功解析的注册表回收所有已登记插件的历史旧版本与残留临时目录；
/// 未登记目录与 `data/` 数据目录一律不触碰。
fn prune_all_plugin_versions(root: &Path, registry: &Registry) -> usize {
    let mut removed = 0;
    for (id, installed) in &registry.installed {
        if installed.release.manifest.id != *id {
            continue;
        }
        removed += prune_plugin_versions(root, id, &installed.release.manifest.version);
    }
    removed
}

/// 原子写入新版本文件并更新 `registry.json`；写入注册表失败时回滚本次新建目录，保留旧版本可用。
fn commit_release_to_disk<F>(
    root: &Path,
    registry: &Registry,
    release: Release,
    raw: &[u8],
    signed: &[u8],
    verify_existing: F,
) -> Result<BTreeMap<String, Installed>, String>
where
    F: FnOnce(&Release) -> Result<BTreeMap<String, Vec<u8>>, String>,
{
    let id = release.manifest.id.clone();
    let parent = root.join(&id);
    let destination = parent.join(&release.manifest.version);
    no_links(root, &destination)?;
    fs::create_dir_all(&parent).map_err(|_| "创建插件目录失败")?;
    let mut created_destination = false;
    if destination.exists() {
        verify_existing(&release)?;
    } else {
        let staging = parent.join(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
        fs::create_dir(&staging).map_err(|_| "创建插件暂存目录失败")?;
        let result = fs::write(staging.join("package.opsp"), raw)
            .and_then(|_| fs::write(staging.join("release.json"), signed))
            .and_then(|_| fs::rename(&staging, &destination));
        if result.is_err() {
            let _ = fs::remove_dir_all(staging);
            return Err("安装插件文件失败，旧版本保持可用".into());
        }
        created_destination = true;
    }
    let mut next = registry.installed.clone();
    let enabled = next.get(&id).map(|p| p.enabled).unwrap_or(false);
    let background = next
        .get(&id)
        .map(|p| p.background)
        .unwrap_or(release.manifest.background.is_some() || release.manifest.lan_native_background);
    let epoch = next.get(&id).map(|p| p.epoch.saturating_add(1)).unwrap_or(1);
    let worker_epoch = next
        .get(&id)
        .map(|p| p.worker_epoch.saturating_add(1))
        .unwrap_or(1);
    next.insert(
        id,
        Installed {
            release,
            enabled,
            background,
            epoch,
            worker_epoch,
        },
    );
    if let Err(err) = json_write(
        &root.join("registry.json"),
        &Registry {
            installed: next.clone(),
        },
    ) {
        if created_destination && no_links(root, &destination).is_ok() {
            let _ = fs::remove_dir_all(&destination);
        }
        return Err(err);
    }
    Ok(next)
}

/// 单射编码插件 ID，确保不同插件的窗口标签前缀永不碰撞（如 foo 与 foo-bar）。
fn encode_plugin_window_id(id: &str) -> String {
    let mut out = String::with_capacity(id.len());
    for ch in id.chars() {
        match ch {
            '_' => out.push_str("_u"),
            '.' => out.push_str("_d"),
            '-' => out.push_str("_h"),
            other => out.push(other),
        }
    }
    out
}

fn plugin_window_prefix(id: &str) -> String {
    format!("dynamic-{}-", encode_plugin_window_id(id))
}

fn plugin_window_label(id: &str, window_id: &str) -> String {
    format!("{}{}", plugin_window_prefix(id), window_id)
}

fn proxy_secret_file(data_dir: &Path) -> PathBuf {
    data_dir.join("http-proxy.enc")
}

fn legacy_proxy_file(data_dir: &Path) -> PathBuf {
    data_dir.join("http-proxy.json")
}

fn save_proxy_config(
    root: &Path,
    data_dir: &Path,
    cfg: Option<&PluginProxyConfig>,
) -> Result<(), String> {
    let enc_file = proxy_secret_file(data_dir);
    let legacy_file = legacy_proxy_file(data_dir);
    no_links(root, &enc_file)?;
    no_links(root, &legacy_file)?;
    no_links(root, &root.join("vault.key"))?;
    if let Some(cfg) = cfg {
        let raw = serde_json::to_string(cfg).map_err(|_| "编码代理配置失败")?;
        crate::plugin_host::secret(root, &enc_file, "set", &json!({ "data": raw }))?;
        if legacy_file.exists() {
            let _ = fs::remove_file(&legacy_file);
        }
    } else {
        let _ = crate::plugin_host::secret(root, &enc_file, "remove", &Value::Null);
        if legacy_file.exists() {
            let _ = fs::remove_file(&legacy_file);
        }
    }
    Ok(())
}

fn load_proxy_config(root: &Path, data_dir: &Path) -> Result<Option<PluginProxyConfig>, String> {
    let enc_file = proxy_secret_file(data_dir);
    let legacy_file = legacy_proxy_file(data_dir);
    no_links(root, &enc_file)?;
    no_links(root, &legacy_file)?;
    no_links(root, &root.join("vault.key"))?;
    if enc_file.exists() {
        let val = crate::plugin_host::secret(root, &enc_file, "get", &Value::Null)?;
        return Ok(val
            .as_str()
            .and_then(|s| serde_json::from_str::<PluginProxyConfig>(s).ok()));
    }
    if legacy_file.exists() {
        if let Some(cfg) = fs::read(&legacy_file)
            .ok()
            .and_then(|b| serde_json::from_slice::<PluginProxyConfig>(&b).ok())
        {
            let _ = save_proxy_config(root, data_dir, Some(&cfg));
            return Ok(Some(cfg));
        }
    }
    Ok(None)
}

/// 插件可配置的出站代理设置（仅写入插件自身隔离数据目录，用于 HTTP/HTTPS/SOCKS5/SOCKS5H 协议请求）。
#[derive(Clone, Debug, Serialize, Deserialize)]
struct PluginProxyConfig {
    protocol: String,
    host: String,
    port: u16,
    #[serde(default)]
    username: String,
    #[serde(default)]
    password: String,
}

fn parse_proxy_config(value: &Value) -> Result<Option<PluginProxyConfig>, String> {
    let protocol = value["protocol"]
        .as_str()
        .unwrap_or("direct")
        .trim()
        .to_ascii_lowercase();
    if protocol.is_empty() || protocol == "direct" {
        return Ok(None);
    }
    if !["http", "https", "socks5", "socks5h"].contains(&protocol.as_str()) {
        return Err("代理协议仅支持 direct、http、https、socks5 或 socks5h".into());
    }
    let host = value["host"].as_str().unwrap_or("").trim().to_owned();
    if host.is_empty()
        || host.len() > 253
        || host
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || "/?#@\\".contains(c))
    {
        return Err("代理主机地址无效".into());
    }
    let port_num = value["port"].as_u64().ok_or("代理端口无效")?;
    if port_num == 0 || port_num > 65535 {
        return Err("代理端口必须在 1-65535 之间".into());
    }
    let username = value["username"].as_str().unwrap_or("").trim().to_owned();
    let password = value["password"].as_str().unwrap_or("").to_owned();
    if username.len() > 256 || password.len() > 512 {
        return Err("代理认证信息过长".into());
    }
    Ok(Some(PluginProxyConfig {
        protocol,
        host,
        port: port_num as u16,
        username,
        password,
    }))
}

fn new_plugin_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "创建插件网络客户端失败".into())
}

fn build_plugin_http_client(
    default_client: &reqwest::Client,
    proxy: Option<&PluginProxyConfig>,
) -> Result<reqwest::Client, String> {
    let Some(cfg) = proxy else {
        return Ok(default_client.clone());
    };
    let host = if cfg.host.contains(':') && !cfg.host.starts_with('[') {
        format!("[{}]", cfg.host)
    } else {
        cfg.host.clone()
    };
    let proxy_url = format!("{}://{}:{}", cfg.protocol, host, cfg.port);
    let mut proxy_builder =
        reqwest::Proxy::all(&proxy_url).map_err(|_| "代理地址格式无效，请检查协议、主机与端口")?;
    if !cfg.username.is_empty() {
        proxy_builder = proxy_builder.basic_auth(&cfg.username, &cfg.password);
    }
    reqwest::Client::builder()
        .proxy(proxy_builder)
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "创建代理客户端失败，请检查代理配置".into())
}

async fn download_bytes(
    client: &reqwest::Client,
    url: &str,
    limit: usize,
) -> Result<Vec<u8>, String> {
    crate::distribution::read_with_timeout(client, url, limit, Duration::from_secs(10))
        .await
        .map_err(|e| {
            if e == "NOT_FOUND" {
                e
            } else {
                "插件市场连接失败".into()
            }
        })
}

async fn fetch_catalog(
    client: &reqwest::Client,
    origins: Vec<String>,
    channel: &str,
) -> Result<(String, Vec<u8>, Catalog), String> {
    if origins.is_empty() {
        return Err("请在连接设置中配置远程插件市场地址".into());
    }
    let name = if channel == "beta" {
        "catalog-v2-beta.json"
    } else {
        "catalog-v2.json"
    };
    let mut failure = "插件市场连接失败".to_owned();
    for origin in origins {
        match download_bytes(
            client,
            &format!("{origin}/plugin-market/{name}"),
            4 * 1024 * 1024,
        )
        .await
        {
            Ok(raw) => {
                // 每个候选源都必须通过签名和通道校验，安装时固定使用所选清单的来源。
                match package::catalog(&raw, channel) {
                    Ok(catalog) => return Ok((origin, raw, catalog)),
                    Err(message) => failure = message,
                }
            }
            Err(message) if message == "NOT_FOUND" => {
                failure = if channel == "beta" {
                    "测试版通道暂未发布插件，可切换回稳定版查看".into()
                } else {
                    "插件市场暂未发布独立插件".into()
                };
            }
            Err(message) => failure = message,
        }
    }
    Err(failure)
}

impl DynamicPlugins {
    pub async fn snapshot(&self) -> Value {
        let s = self.state.lock().await;
        let mut releases = BTreeMap::new();
        let mut catalog_ids = std::collections::BTreeSet::new();
        for (id, p) in &s.registry.installed {
            releases.insert(id.clone(), p.release.clone());
        }
        if let Some(c) = &s.catalog {
            for r in &c.plugins {
                catalog_ids.insert(r.manifest.id.clone());
                releases.insert(r.manifest.id.clone(), r.clone());
            }
        }
        let mut items = Vec::new();
        for (id, r) in releases {
            let inst = s.registry.installed.get(&id);
            let enabled = inst.is_some_and(|p| p.enabled);
            let lan_running = enabled
                && inst.is_some_and(|p| p.background && p.release.manifest.lan_native_background);
            let running = (enabled
                && self
                    .app
                    .webview_windows()
                    .keys()
                    .any(|l| l.starts_with(&plugin_window_prefix(&id))))
                || lan_running;
            let install_dir = inst.map(|_| self.root.join(&id).to_string_lossy().into_owned());
            items.push(json!({"id":id,"manifest":r.manifest,"installedManifest":inst.map(|p| &p.release.manifest),"installedVersion":inst.map(|p| &p.release.manifest.version),"installDir":install_dir,"installed":inst.is_some(),"inCatalog":catalog_ids.contains(&id),"enabled":enabled,"background":inst.is_some_and(|p|p.background),"backgroundRecommended":r.manifest.background.is_some() || r.manifest.lan_native_background,"running":running,"compatible":r.manifest.compatible(env!("CARGO_PKG_VERSION")),"revoked":r.revoked,"updateAvailable":inst.is_some_and(|p| package::version(&r.manifest.version).ok()>package::version(&p.release.manifest.version).ok()),"error":""}));
        }
        let mut cards: Vec<Value> = s.cards.values().cloned().collect();
        let channel = s.channel.clone();
        let market_error = s.error.clone();
        let busy = s.active_op.is_some();
        let operation = s.active_op.clone();
        drop(s);
        if let Some(lan) = self.app.try_state::<crate::lan_arcade::LanArcade>() {
            if let Some(card) = lan.tray_summary().await {
                let card_id = card.get("id").and_then(Value::as_str).unwrap_or("");
                let exists = !card_id.is_empty()
                    && cards
                        .iter()
                        .any(|c| c.get("id").and_then(Value::as_str) == Some(card_id));
                if !exists {
                    cards.push(card);
                }
            }
        }
        json!({"plugins":items,"channel":channel,"marketError":market_error,"busy":busy,"cards":cards,"apiVersion":2,"nodeAvailable":true,"operation":operation})
    }
    fn emit_progress(&self, op: &Option<ActiveOperation>) {
        if let Some(win) = self.app.get_webview_window("plugin-market") {
            let payload = serde_json::to_string(op).unwrap_or_else(|_| "null".into());
            let _ = win.eval(&format!(
                "window.dispatchEvent(new CustomEvent('yunduo:plugins-progress', {{ detail: {} }}))",
                payload
            ));
        }
    }
    async fn set_active_op(&self, op: Option<ActiveOperation>) {
        self.state.lock().await.active_op = op.clone();
        self.emit_progress(&op);
    }
    async fn download(
        &self,
        url: &str,
        limit: usize,
        expected: Option<&Release>,
        progress: Option<(&str, &str)>,
    ) -> Result<Vec<u8>, String> {
        let parsed = url::Url::parse(url).map_err(|_| "插件地址无效")?;
        let candidates = crate::distribution::urls(
            &self.client,
            &parsed.origin().ascii_serialization(),
            parsed.path(),
        )
        .await;
        let mut failure = "插件下载失败".to_owned();
        for address in candidates {
            let state = self.state.clone();
            let app = self.app.clone();
            let op_id = progress.map(|(id, _)| id.to_owned());
            let op_phase = progress.map(|(_, phase)| phase.to_owned());
            let last_emit = std::sync::Mutex::new((std::time::Instant::now() - Duration::from_secs(1), 0usize));
            let result = async {
                let raw = crate::distribution::read_with_progress(
                    &self.client,
                    &address,
                    limit,
                    Duration::from_secs(10),
                    Duration::from_secs(12),
                    |downloaded, total| {
                        if let (Some(id), Some(phase)) = (&op_id, &op_phase) {
                            let should_emit = {
                                let mut prev = last_emit.lock().unwrap_or_else(|e| e.into_inner());
                                let elapsed = prev.0.elapsed() >= Duration::from_millis(120);
                                let completed = total > 0 && downloaded >= total;
                                let delta_pct = total > 0 && downloaded.saturating_sub(prev.1).saturating_mul(20) >= total;
                                if downloaded == 0 || completed || elapsed || delta_pct {
                                    *prev = (std::time::Instant::now(), downloaded);
                                    true
                                } else {
                                    false
                                }
                            };
                            if should_emit {
                                let op = ActiveOperation {
                                    id: id.clone(),
                                    phase: phase.clone(),
                                    downloaded,
                                    total,
                                };
                                if let Ok(mut s) = state.try_lock() {
                                    s.active_op = Some(op.clone());
                                }
                                if let Some(win) = app.get_webview_window("plugin-market") {
                                    let payload = serde_json::to_string(&op).unwrap_or_else(|_| "null".into());
                                    let _ = win.eval(&format!(
                                        "window.dispatchEvent(new CustomEvent('yunduo:plugins-progress', {{ detail: {} }}))",
                                        payload
                                    ));
                                }
                            }
                        }
                    },
                )
                .await?;
                if let Some(release) = expected {
                    if parsed.path().ends_with(".opsp") {
                        package::unpack(&raw, release)?;
                    } else {
                        let trusted: Release = serde_json::from_value(package::verify(&raw)?)
                            .map_err(|_| "插件发布清单无效")?;
                        if serde_json::to_value(trusted).ok() != serde_json::to_value(release).ok()
                        {
                            return Err("插件发布清单与目录不一致".into());
                        }
                    }
                } else {
                    package::verify(&raw)?;
                }
                Ok::<_, String>(raw)
            }
            .await;
            match result {
                Ok(raw) => return Ok(raw),
                Err(message) => failure = message,
            }
        }
        Err(failure)
    }
    /// 优先直接读取后端内存缓存的签名 release.json，避免再经 resolve 与代理绕行 GitHub。
    async fn download_release_manifest(
        &self,
        origin: &str,
        release_url: &str,
        expected: Option<&Release>,
    ) -> Result<Vec<u8>, String> {
        let direct_url = format!("{origin}/plugin-market/{release_url}");
        if let Ok(raw) = crate::distribution::read_with_timeout(
            &self.client,
            &direct_url,
            4 * 1024 * 1024,
            Duration::from_secs(8),
        )
        .await
        {
            if let Ok(val) = package::verify(&raw) {
                if let Ok(trusted) = serde_json::from_value::<Release>(val) {
                    let matches = expected
                        .map(|r| serde_json::to_value(&trusted).ok() == serde_json::to_value(r).ok())
                        .unwrap_or(true);
                    if matches {
                        return Ok(raw);
                    }
                }
            }
        }
        self.download(&direct_url, 4 * 1024 * 1024, expected, None)
            .await
    }
    pub async fn refresh(&self) -> Result<(), String> {
        let _refresh_guard = self.refresh_lock.lock().await;
        let (origins, channel, generation) = {
            let s = self.state.lock().await;
            (s.origins.clone(), s.channel.clone(), s.generation)
        };
        let result: Result<(), String> = async {
            let (origin, raw, catalog) = fetch_catalog(&self.client, origins, &channel).await?;
            // 每个后端与通道分别记住最高签名版本，阻止回放旧清单。
            let checkpoint = self.root.join(format!(
                "catalog-{}-{}.json",
                package::hash(origin.as_bytes()),
                channel
            ));
            if let Ok(old) = fs::read(&checkpoint) {
                if let Ok(previous) = package::catalog(&old, &channel) {
                    if catalog.revision < previous.revision
                        || catalog.revision == previous.revision
                            && package::verify(&raw)? != package::verify(&old)?
                    {
                        return Err("插件目录回退或同版本内容冲突".into());
                    }
                }
            }
            let mut s = self.state.lock().await;
            if generation != s.generation {
                return Err("插件市场连接已切换，请重试".into());
            }
            no_links(&self.root, &checkpoint)?;
            let tmp = checkpoint.with_extension("tmp");
            fs::write(&tmp, raw)
                .and_then(|_| fs::rename(tmp, checkpoint))
                .map_err(|_| "保存市场快照失败")?;
            let updates_to_notify: Vec<(String, String, String)> = catalog
                .plugins
                .iter()
                .filter_map(|r| {
                    if r.revoked || !r.manifest.compatible(env!("CARGO_PKG_VERSION")) {
                        return None;
                    }
                    let inst = s.registry.installed.get(&r.manifest.id)?;
                    let newer = package::version(&r.manifest.version).ok()?
                        > package::version(&inst.release.manifest.version).ok()?;
                    if newer {
                        Some((
                            r.manifest.id.clone(),
                            r.manifest.name.clone(),
                            r.manifest.version.clone(),
                        ))
                    } else {
                        None
                    }
                })
                .collect();
            s.catalog = Some(catalog);
            s.origin = Some(origin);
            s.error.clear();
            drop(s);
            if !updates_to_notify.is_empty() {
                crate::desktop::notify_plugin_updates(&self.app, &channel, &updates_to_notify);
            }
            Ok(())
        }
        .await;
        if let Err(e) = &result {
            let mut s = self.state.lock().await;
            if generation == s.generation {
                s.error = e.clone();
                // 保留已验证的目录，网络失败不能撤销已经获知的强制更新门禁。
            }
        }
        drop(_refresh_guard);
        self.changed();
        result
    }
    fn changed(&self) {
        if let Some(tray) = self.app.get_webview_window("tray") {
            let _ = tray.eval("window.dispatchEvent(new Event('yunduo:tray-refresh'))");
        }
        if let Some(win) = self.app.get_webview_window("main") {
            let _ = win.eval("window.dispatchEvent(new Event('yunduo:plugins-changed'))");
        }
        if let Some(win) = self.app.get_webview_window("plugin-market") {
            let _ = win.eval("window.dispatchEvent(new Event('yunduo:plugins-changed'))");
        }
    }
    pub fn notify_tray_changed(&self) {
        self.changed();
    }
    pub fn close_window(&self, id: &str, window_id: &str) {
        let label = plugin_window_label(id, window_id);
        if let Some(win) = self.app.get_webview_window(&label) {
            let _ = win.close();
        }
    }
    async fn sync_lan_plugin_state(&self, id: &str) {
        self.sync_lan_plugin_state_inner(id, false).await;
    }
    async fn sync_lan_plugin_state_inner(&self, id: &str, only_if_changed: bool) {
        // 严禁在持有 state 或 io_lock 时调用本方法；此处仅短时读取 state 后立即释放。
        let _lan_sync = self.lan_sync_lock.lock().await;
        let desired = {
            let s = self.state.lock().await;
            let was_synced = s.synced_lan.contains_key(id);
            match s.registry.installed.get(id) {
                Some(p) if p.release.manifest.lan_native_background => {
                    let state = (p.enabled, p.enabled && p.background);
                    if !only_if_changed || s.synced_lan.get(id).copied() != Some(state) {
                        Some(state)
                    } else {
                        None
                    }
                }
                _ if was_synced => Some((false, false)),
                _ => None,
            }
        };
        let Some((enabled, bg_enabled)) = desired else {
            return;
        };
        if let Some(lan) = self.app.try_state::<crate::lan_arcade::LanArcade>() {
            lan.set_plugin_context(id.to_owned(), enabled, bg_enabled)
                .await;
            let mut s = self.state.lock().await;
            let still_lan_native = s
                .registry
                .installed
                .get(id)
                .is_some_and(|p| p.release.manifest.lan_native_background);
            if still_lan_native || enabled || bg_enabled {
                s.synced_lan.insert(id.to_owned(), (enabled, bg_enabled));
            } else {
                s.synced_lan.remove(id);
            }
        }
    }
    fn close(&self, id: &str) {
        let prefix = plugin_window_prefix(id);
        for (label, win) in self.app.webview_windows() {
            if label.starts_with(&prefix) {
                let _ = win.close();
            }
        }
    }
    pub async fn action(&self, act: &str, id: &str, value: &Value) -> Result<(), String> {
        if matches!(
            act,
            "install" | "install-local" | "enable" | "open" | "background" | "update"
        ) {
            crate::gateway::require_plugin_entitlement(&self.app).await?;
        }
        if act == "refresh" {
            // 通道已持久化切换，刷新结果（含空通道提示）通过 snapshot().marketError 同步给前端。
            let _ = self.refresh().await;
            return Ok(());
        }
        if act == "channel" {
            let _op = self.operation.lock().await;
            let channel = value["channel"].as_str().unwrap_or("");
            if !["stable", "beta"].contains(&channel) {
                return Err("插件通道无效".into());
            }
            {
                let mut s = self.state.lock().await;
                fs::write(self.root.join("channel"), channel).map_err(|_| "保存插件通道失败")?;
                s.channel = channel.into();
                s.catalog = None;
                s.generation += 1;
            }
            // 通道已持久化切换，刷新结果（含空通道提示）通过 snapshot().marketError 同步给前端。
            let _ = self.refresh().await;
            return Ok(());
        }
        if act == "install-local" {
            let _op = self
                .operation
                .try_lock()
                .map_err(|_| "另一个插件操作正在执行")?;
            let result = self.install_local(value["path"].as_str().unwrap_or("").trim()).await;
            self.set_active_op(None).await;
            drop(_op);
            self.changed();
            return result;
        }
        if !package::valid_id(id) {
            return Err("插件编号无效".into());
        }
        // 打开已安装插件窗口与安装目录不依赖市场操作锁，下载或更新其他插件期间依然可以秒开。
        if act == "open" {
            return self.open(id, value["window"].as_str().unwrap_or("")).await;
        }
        if act == "command" {
            let cmd = value["command"].as_str().unwrap_or("");
            if !matches!(cmd, "open" | "open-window") {
                return Err("插件命令必须在独立插件中执行".into());
            }
            let wid = value["value"]["window"]
                .as_str()
                .or_else(|| value["window"].as_str())
                .unwrap_or("");
            return self.open(id, wid).await;
        }
        if act == "open-dir" {
            let installed = {
                let s = self.state.lock().await;
                s.registry.installed.contains_key(id)
            };
            if !installed {
                return Err("插件尚未安装".into());
            }
            let dir = self.root.join(id);
            no_links(&self.root, &dir)?;
            if !dir.exists() {
                return Err("插件目录不存在".into());
            }
            #[cfg(target_os = "windows")]
            let mut cmd = std::process::Command::new("explorer.exe");
            #[cfg(target_os = "macos")]
            let mut cmd = std::process::Command::new("open");
            #[cfg(target_os = "linux")]
            let mut cmd = std::process::Command::new("xdg-open");
            cmd.arg(&dir)
                .spawn()
                .map_err(|_| "无法打开插件安装目录".to_owned())?;
            return Ok(());
        }
        let _op = self
            .operation
            .try_lock()
            .map_err(|_| "另一个插件操作正在执行")?;
        let outcome = match act {
            "install" => {
                let res = self.install(id).await;
                if res.is_ok() {
                    self.sync_lan_plugin_state(id).await;
                }
                res
            }
            "enable" | "disable" | "uninstall" | "background" => {
                // 卸载清理数据需按 operation -> io_lock 顺序与插件存储 IO 互斥。
                let _io = if act == "uninstall" {
                    Some(self.io_lock.lock().await)
                } else {
                    None
                };
                let result: Result<bool, String> = async {
                    let mut s = self.state.lock().await;
                    let mut next = s.registry.installed.clone();
                    let p = next.get_mut(id).ok_or("插件尚未安装")?;
                    let is_lan_native = p.release.manifest.lan_native_background;
                    if act == "background" {
                        p.worker_epoch = p.worker_epoch.saturating_add(1);
                    } else {
                        p.epoch = p.epoch.saturating_add(1);
                        p.worker_epoch = p.worker_epoch.saturating_add(1);
                    }
                    if act == "enable" {
                        self.checked_files(&p.release)?;
                        p.enabled = true;
                    } else if act == "background" {
                        if p.release.manifest.background.is_none() && !is_lan_native {
                            return Err("插件未声明后台入口".into());
                        }
                        p.background = value["background"] == true;
                    } else {
                        p.enabled = false;
                    }
                    if act == "uninstall" {
                        next.remove(id);
                    }
                    json_write(
                        &self.root.join("registry.json"),
                        &Registry {
                            installed: next.clone(),
                        },
                    )?;
                    s.registry.installed = next;
                    let should_sync_lan = is_lan_native || s.synced_lan.contains_key(id);
                    if should_sync_lan && act == "uninstall" {
                        s.synced_lan.entry(id.to_owned()).or_insert((false, false));
                    }
                    if act == "background" {
                        if !is_lan_native {
                            if let Some(win) = self
                                .app
                                .get_webview_window(&plugin_window_label(id, "__background"))
                            {
                                let _ = win.close();
                            }
                        }
                    } else {
                        s.cards.remove(id);
                        self.close(id);
                    }
                    if act == "uninstall" {
                        self.packs.cancel_all_for_plugin(id).await;
                        let dir = self.root.join(id);
                        no_links(&self.root, &dir)?;
                        if dir.exists() {
                            fs::remove_dir_all(dir).map_err(|_| "卸载插件文件失败")?;
                        }
                        if value["clearData"] == true {
                            let data = self.data(id);
                            no_links(&self.root, &data)?;
                            if data.exists() {
                                fs::remove_dir_all(data).map_err(|_| "清理插件数据失败")?;
                            }
                            let legacy_root = self
                                .root
                                .parent()
                                .ok_or("旧插件目录无效")?
                                .join("plugin-data");
                            let legacy = legacy_root.join(id);
                            no_links(&legacy_root, &legacy)?;
                            if legacy.exists() {
                                fs::remove_dir_all(legacy).map_err(|_| "清理旧插件数据失败")?;
                            }
                        }
                    }
                    Ok(should_sync_lan)
                }
                .await;
                drop(_io);
                match result {
                    Ok(should_sync_lan) => {
                        if should_sync_lan {
                            self.sync_lan_plugin_state(id).await;
                        }
                        Ok(())
                    }
                    Err(err) => Err(err),
                }
            }
            _ => Err("静态插件不支持此操作".into()),
        };
        if act == "install" {
            self.set_active_op(None).await;
        }
        // 必须先释放 operation 锁再派发刷新事件，否则市场窗口重拉快照时仍会误看到 busy=true。
        drop(_op);
        self.changed();
        outcome
    }
    fn data(&self, id: &str) -> PathBuf {
        self.root.join("data").join(id)
    }
    fn checked_files(&self, release: &Release) -> Result<BTreeMap<String, Vec<u8>>, String> {
        release.manifest.validate()?;
        let file = self
            .root
            .join(&release.manifest.id)
            .join(&release.manifest.version)
            .join("package.opsp");
        no_links(&self.root, &file)?;
        let metadata = fs::metadata(&file).map_err(|_| "已安装插件包不存在")?;
        if metadata.len() > package::LIMIT as u64 {
            return Err("已安装插件包过大".into());
        }
        let raw = fs::read(file).map_err(|_| "无法读取已安装插件")?;
        // 注册表不授予信任；每次启动都用原始签名发布清单校验本地包。
        let signed = self
            .root
            .join(&release.manifest.id)
            .join(&release.manifest.version)
            .join("release.json");
        no_links(&self.root, &signed)?;
        let trusted = package::verify(&fs::read(signed).map_err(|_| "已安装插件签名缺失")?)?;
        let r: Release = serde_json::from_value(trusted).map_err(|_| "插件发布签名无效")?;
        if serde_json::to_value(&r).ok() != serde_json::to_value(release).ok() {
            return Err("插件注册表与签名不符".into());
        }
        package::unpack(&raw, &r)
    }
    async fn install(&self, id: &str) -> Result<(), String> {
        let mut retried_refresh = false;
        let has_cached = {
            let s = self.state.lock().await;
            s.origin.is_some()
                && s.catalog
                    .as_ref()
                    .is_some_and(|c| c.plugins.iter().any(|r| r.manifest.id == id))
        };
        if !has_cached {
            self.set_active_op(Some(ActiveOperation {
                id: id.into(),
                phase: "同步插件目录".into(),
                downloaded: 0,
                total: 0,
            }))
            .await;
            self.refresh().await?;
            retried_refresh = true;
        }
        loop {
            let (release, origin, generation) = {
                let s = self.state.lock().await;
                let r = s
                    .catalog
                    .as_ref()
                    .and_then(|c| c.plugins.iter().find(|r| r.manifest.id == id))
                    .ok_or("市场中没有此插件")?
                    .clone();
                if r.revoked || !r.manifest.compatible(env!("CARGO_PKG_VERSION")) {
                    return Err("插件已撤回或不兼容".into());
                }
                if let Some(old) = s.registry.installed.get(id) {
                    if package::version(&r.manifest.version)?
                        < package::version(&old.release.manifest.version)?
                        || r.manifest.version == old.release.manifest.version
                            && r.sha256 != old.release.sha256
                        || r.manifest.data_version != old.release.manifest.data_version
                    {
                        return Err("插件降级、同版本替换或数据版本变化被阻止".into());
                    }
                }
                (r, s.origin.clone().ok_or("未连接后端")?, s.generation)
            };
            self.set_active_op(Some(ActiveOperation {
                id: id.into(),
                phase: "下载插件包".into(),
                downloaded: 0,
                total: release.size,
            }))
            .await;
            let raw = match self
                .download(
                    &format!("{origin}/plugin-market/{}", release.url),
                    package::LIMIT,
                    Some(&release),
                    Some((id, "下载插件包")),
                )
                .await
            {
                Ok(bytes) => bytes,
                Err(e) if e == "NOT_FOUND" && !retried_refresh => {
                    // 缓存目录恰好遇到线上发布切换时自动补刷一次目录后重试。
                    self.set_active_op(Some(ActiveOperation {
                        id: id.into(),
                        phase: "刷新目录并重试".into(),
                        downloaded: 0,
                        total: 0,
                    }))
                    .await;
                    self.refresh().await?;
                    retried_refresh = true;
                    continue;
                }
                Err(e) => {
                    return Err(if e == "NOT_FOUND" {
                        "插件发布包不存在或已下架".into()
                    } else {
                        e
                    });
                }
            };
            self.set_active_op(Some(ActiveOperation {
                id: id.into(),
                phase: "校验签名与安装".into(),
                downloaded: raw.len(),
                total: raw.len(),
            }))
            .await;
            let _ = package::unpack(&raw, &release)?;
            let release_url = release.url.replace("package.opsp", "release.json");
            let signed = self
                .download_release_manifest(&origin, &release_url, Some(&release))
                .await
                .map_err(|e| {
                    if e == "NOT_FOUND" {
                        "插件签名清单不存在或已下架".into()
                    } else {
                        e
                    }
                })?;
            let trusted: Release =
                serde_json::from_value(package::verify(&signed)?).map_err(|_| "插件发布清单无效")?;
            if serde_json::to_value(&trusted).ok() != serde_json::to_value(&release).ok() {
                return Err("插件发布清单与市场不符".into());
            }
            let mut s = self.state.lock().await;
            if generation != s.generation {
                return Err("插件市场连接已切换，取消安装".into());
            }
            return self.commit_installed(&mut s, release, &raw, &signed);
        }
    }
    /// 从本地 `.opsp` 包导入安装：仍必须通过官方 Ed25519 签名 `release.json` 校验，拒绝未签名或被篡改的插件包。
    async fn install_local(&self, file_path: &str) -> Result<(), String> {
        if file_path.is_empty() {
            return Err("未选择插件安装包".into());
        }
        let path = PathBuf::from(file_path);
        if !path.is_absolute() {
            return Err("插件包路径必须是绝对路径".into());
        }
        let canonical = fs::canonicalize(&path).map_err(|_| "无法访问所选插件包")?;
        if canonical
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| !e.eq_ignore_ascii_case("opsp"))
            .unwrap_or(true)
        {
            return Err("仅支持导入 .opsp 格式的云舵插件包".into());
        }
        let meta = fs::metadata(&canonical).map_err(|_| "无法读取插件包信息")?;
        if !meta.is_file() || meta.len() < 22 || meta.len() > package::LIMIT as u64 {
            return Err("插件包文件大小异常".into());
        }
        let raw = fs::read(&canonical).map_err(|_| "读取本地插件包失败")?;
        let manifest = package::inspect_manifest(&raw)?;
        let local_hash = package::hash(&raw);
        let local_size = raw.len();

        // 优先查找同目录配套的签名 release.json，其次向已连接的签名市场后端拉取对应版本的官方签名清单。
        let mut signed_bytes: Option<Vec<u8>> = None;
        if let Some(parent) = canonical.parent() {
            let mut candidates = vec![parent.join("release.json")];
            if let Some(stem) = canonical.file_stem().and_then(|s| s.to_str()) {
                candidates.insert(0, parent.join(format!("{stem}.release.json")));
            }
            for cand in candidates {
                if let Ok(cm) = fs::metadata(&cand) {
                    if cm.is_file() && cm.len() <= 4 * 1024 * 1024 {
                        if let Ok(bytes) = fs::read(&cand) {
                            if let Ok(val) = package::verify(&bytes) {
                                if let Ok(r) = serde_json::from_value::<Release>(val) {
                                    if r.manifest.id == manifest.id
                                        && r.manifest.version == manifest.version
                                        && r.sha256 == local_hash
                                        && r.size == local_size
                                    {
                                        signed_bytes = Some(bytes);
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        if signed_bytes.is_none() {
            let (origin, generation) = {
                let s = self.state.lock().await;
                (s.origin.clone(), s.generation)
            };
            let origin = match origin {
                Some(o) => o,
                None => {
                    let _ = self.refresh().await;
                    let s = self.state.lock().await;
                    s.origin
                        .clone()
                        .ok_or("未连接到插件市场，且本地未找到配套签名 release.json，无法校验插件签名")?
                }
            };
            let release_rel = format!(
                "plugins/{}/versions/{}/release.json",
                manifest.id, manifest.version
            );
            let fetched = self
                .download_release_manifest(&origin, &release_rel, None)
                .await
                .map_err(|_| {
                    "未找到该插件版本的官方签名清单（release.json），无法校验插件来源与完整性".to_owned()
                })?;
            let current_gen = self.state.lock().await.generation;
            if generation != 0 && current_gen != generation {
                return Err("插件市场连接已切换，请重试本地导入".into());
            }
            signed_bytes = Some(fetched);
        }
        let signed = signed_bytes.ok_or("缺少官方签名清单")?;
        let trusted: Release =
            serde_json::from_value(package::verify(&signed)?).map_err(|_| "插件签名清单无效")?;
        if trusted.manifest.id != manifest.id
            || trusted.manifest.version != manifest.version
            || trusted.sha256 != local_hash
            || trusted.size != local_size
        {
            return Err("本地插件包与官方签名清单不符，可能已被修改，已拒绝安装".into());
        }
        if trusted.revoked || !trusted.manifest.compatible(env!("CARGO_PKG_VERSION")) {
            return Err("该插件版本已撤回或与当前客户端不兼容".into());
        }
        // 本地随包签名清单可能是撤回前的历史签名，若可信市场目录已明确撤回则必须拒绝安装。
        {
            let has_catalog = self.state.lock().await.catalog.is_some();
            if !has_catalog {
                let _ = self.refresh().await;
            }
            let s = self.state.lock().await;
            if let Some(cat) = s.catalog.as_ref() {
                if let Some(entry) = cat.plugins.iter().find(|r| r.manifest.id == trusted.manifest.id) {
                    let same_version = entry.manifest.version == trusted.manifest.version;
                    if entry.revoked && (same_version || entry.sha256 == trusted.sha256) {
                        return Err("该插件版本已被市场撤回，禁止安装".into());
                    }
                }
            }
        }
        let _ = package::unpack(&raw, &trusted)?;
        let mut s = self.state.lock().await;
        if let Some(old) = s.registry.installed.get(&trusted.manifest.id) {
            if package::version(&trusted.manifest.version)?
                < package::version(&old.release.manifest.version)?
                || trusted.manifest.version == old.release.manifest.version
                    && trusted.sha256 != old.release.sha256
                || trusted.manifest.data_version != old.release.manifest.data_version
            {
                return Err("插件降级、同版本替换或数据版本变化被阻止".into());
            }
        }
        let installed_id = trusted.manifest.id.clone();
        self.commit_installed(&mut s, trusted, &raw, &signed)?;
        drop(s);
        self.sync_lan_plugin_state(&installed_id).await;
        Ok(())
    }
    fn commit_installed(
        &self,
        s: &mut RuntimeState,
        release: Release,
        raw: &[u8],
        signed: &[u8],
    ) -> Result<(), String> {
        let id = release.manifest.id.clone();
        let version = release.manifest.version.clone();
        let next = commit_release_to_disk(
            &self.root,
            &s.registry,
            release,
            raw,
            signed,
            |r| self.checked_files(r),
        )?;
        self.close(&id);
        s.cards.remove(&id);
        s.registry.installed = next;
        // 仅在注册表原子提交且内存状态切换完成后清理旧版本，确保中途失败时旧版本仍可用。
        let _ = prune_plugin_versions(&self.root, &id, &version);
        Ok(())
    }
    pub async fn open(&self, id: &str, window_id: &str) -> Result<(), String> {
        self.open_inner(id, window_id).await
    }
    fn open_inner<'a>(
        &'a self,
        id: &'a str,
        window_id: &'a str,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>> {
        Box::pin(async move {
            crate::gateway::require_plugin_entitlement(&self.app).await?;
            let (release, epoch) = {
                let s = self.state.lock().await;
                let p = s
                    .registry
                    .installed
                    .get(id)
                    .filter(|p| p.enabled)
                    .ok_or("插件未安装或未启用")?;
                (
                    p.release.clone(),
                    if window_id == "__background" {
                        p.worker_epoch
                    } else {
                        p.epoch
                    },
                )
            };
            let manifest = release.manifest.clone();
            let background = window_id == "__background";
            if !background {
                let missing_catalog = self.state.lock().await.catalog.is_none();
                if missing_catalog {
                    let _ = tokio::time::timeout(Duration::from_secs(4), self.refresh()).await;
                }
                let (mandatory_err, channel) = {
                    let s = self.state.lock().await;
                    let err = check_mandatory_update_needed(
                        s.catalog.as_ref(),
                        &release,
                        env!("CARGO_PKG_VERSION"),
                    );
                    (err, s.channel.clone())
                };
                if let Some((_latest_ver, err_msg)) = mandatory_err {
                    let _ = crate::desktop::open_plugin_market_for_plugin(&self.app, id, Some(&channel));
                    return Err(err_msg);
                }
            }
            {
                let s = self.state.lock().await;
                let current = s.registry.installed.get(id).filter(|p| p.enabled).ok_or("插件未安装或未启用")?;
                let current_epoch = if background { current.worker_epoch } else { current.epoch };
                if current_epoch != epoch || current.release.sha256 != release.sha256 {
                    return Err("插件版本已变化，请重新打开".into());
                }
            }
            let window = if background {
                let s = self.state.lock().await;
                if !s.registry.installed.get(id).is_some_and(|p| p.background) {
                    return Err("插件后台已停用".into());
                }
                package::Window {
                    id: "__background".into(),
                    title: manifest.name.clone(),
                    page: manifest.background.clone().ok_or("插件没有后台入口")?,
                    width: 200.0,
                    height: 100.0,
                    floating: false,
                    popup: false,
                }
            } else {
                manifest
                    .contributes
                    .windows
                    .iter()
                    .find(|w| w.id == window_id || window_id.is_empty())
                    .ok_or("插件没有声明此窗口")?
                    .clone()
            };
            let window_id = window.id.as_str();
            let label = plugin_window_label(id, window_id);
            if let Some(win) = self.app.get_webview_window(&label) {
                if background {
                    return Ok(());
                }
                if window.floating {
                    crate::floating::control(&self.app, &label, "reveal", &Value::Null);
                }
                let _ = win.eval(&crate::gateway::appearance_sync_script());
                let css = crate::themes::active_plugin_css(&self.app, id);
                let _ = win.eval(&crate::theme_tokens::plugin_css_sync_script(css.as_deref()));
                let _ = win.unminimize();
                let _ = win.show();
                if !window.popup {
                    let _ = win.set_focus();
                }
                return Ok(());
            }
            let files = self.checked_files(&release)?;
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
                .await
                .map_err(|_| "插件本地服务启动失败")?;
            let origin = format!(
                "http://127.0.0.1:{}",
                listener
                    .local_addr()
                    .map_err(|_| "插件端口获取失败")?
                    .port()
            );
            let token = uuid::Uuid::new_v4().simple().to_string();
            let server = Arc::new(WindowServer {
                runtime: self.clone(),
                manifest: manifest.clone(),
                window: window_id.into(),
                origin: origin.clone(),
                token: token.clone(),
                epoch,
                files,
                verified_account: tokio::sync::RwLock::new(None),
            });
            let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<()>();
            tauri::async_runtime::spawn(async move {
                let _ = axum::serve(
                    listener,
                    Router::new()
                        .route("/lan-ws", axum::routing::get(lan_ws_handler))
                        .fallback(window_request)
                        .with_state(server),
                )
                .with_graceful_shutdown(async {
                    let _ = stop_rx.await;
                })
                .await;
            });
            let url = format!("{origin}/{}?window={}", window.page, window_id)
                .parse()
                .map_err(|_| "插件入口无效")?;
            let mut script = format!(
                "{}\n{}",
                include_str!("plugin_sdk.js").replace("__TOKEN__", &token),
                crate::gateway::appearance_sync_script()
            );
            // 默认无主题包时零额外注入开销；仅当启用主题包声明了当前插件样式时追加首帧注入。
            if let Some(css) = crate::themes::active_plugin_css(&self.app, id) {
                script.push('\n');
                script.push_str(&crate::theme_tokens::plugin_css_sync_script(Some(&css)));
            }
            let allowed = origin.clone();
            let mut builder =
                WebviewWindowBuilder::new(&self.app, &label, WebviewUrl::External(url))
                    .title(&window.title)
                    .inner_size(window.width, window.height)
                    .decorations(false)
                    .initialization_script(&script)
                    .on_navigation(move |u| u.origin().ascii_serialization() == allowed);
            if !window.popup {
                builder = builder.center();
            }
            if background {
                // 仅后台常驻轮询页禁用节流，普通插件窗口与悬浮窗保持默认节流以降低 GPU/CPU 占用。
                builder = builder
                    .background_throttling(
                        tauri::utils::config::BackgroundThrottlingPolicy::Disabled,
                    )
                    .visible(false)
                    .skip_taskbar(true)
                    .focused(false);
            } else if window.floating {
                builder = builder
                    .transparent(true)
                    .shadow(false)
                    .always_on_top(true)
                    .skip_taskbar(true)
                    .visible(false)
                    .resizable(false);
            } else if window.popup {
                builder = builder
                    .transparent(true)
                    .shadow(false)
                    .always_on_top(true)
                    .skip_taskbar(true)
                    .resizable(false)
                    .focused(false)
                    .visible(true);
                if let Some(monitor) = self
                    .app
                    .get_webview_window("main")
                    .and_then(|main| main.current_monitor().ok().flatten())
                    .or_else(|| self.app.primary_monitor().ok().flatten())
                {
                    let scale = monitor.scale_factor();
                    let scale = if scale.is_finite() && scale > 0.0 {
                        scale
                    } else {
                        1.0
                    };
                    let work = monitor.work_area();
                    let margin = 16.0 * scale;
                    let work_x = work.position.x as f64;
                    let work_y = work.position.y as f64;
                    let work_w = work.size.width as f64;
                    let work_h = work.size.height as f64;
                    let phys_x = (work_x + work_w - window.width * scale - margin).max(work_x);
                    let phys_y = (work_y + work_h - window.height * scale - margin).max(work_y);
                    builder = builder.position(phys_x / scale, phys_y / scale);
                }
            } else {
                builder = builder.min_inner_size(760.0, 520.0);
            }
            let result = builder.build();
            let win = result.map_err(|_| "创建独立插件窗口失败")?;
            // 建窗期间若插件已被停用、升级或卸载，立即关闭以避免旧代际窗口残留。
            let still_valid = {
                let s = self.state.lock().await;
                s.registry.installed.get(id).is_some_and(|p| {
                    p.enabled
                        && (!background || p.background)
                        && p.release.manifest.version == manifest.version
                        && (if background {
                            p.worker_epoch
                        } else {
                            p.epoch
                        }) == epoch
                })
            };
            if !still_valid {
                let _ = win.close();
                return Err("插件状态已变更，请重试".into());
            }
            if window.floating {
                crate::floating::attach(&win, self.data(id).join("floating-position.json"));
            }
            let mut stop = Some(stop_tx);
            let stop = Arc::new(std::sync::Mutex::new(stop.take()));
            let is_lan_native = manifest.lan_native_background;
            let plugin_id = id.to_owned();
            let win_id = window_id.to_owned();
            let runtime_for_event = self.clone();
            win.on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    if let Ok(mut stop) = stop.lock() {
                        if let Some(tx) = stop.take() {
                            let _ = tx.send(());
                        }
                    }
                    if is_lan_native {
                        let runtime_notify = runtime_for_event.clone();
                        let pid = plugin_id.clone();
                        let wid = win_id.clone();
                        tauri::async_runtime::spawn(async move {
                            if wid == "main" {
                                let prefix = plugin_window_prefix(&pid);
                                let bg_label = plugin_window_label(&pid, "__background");
                                let invite_label = plugin_window_label(&pid, "invite");
                                let main_label = plugin_window_label(&pid, "main");
                                for (lbl, other_win) in runtime_notify.app.webview_windows() {
                                    if lbl.starts_with(&prefix)
                                        && lbl != bg_label
                                        && lbl != invite_label
                                        && lbl != main_label
                                    {
                                        let _ = other_win.close();
                                    }
                                }
                            }
                            if let Some(lan) =
                                runtime_notify.app.try_state::<crate::lan_arcade::LanArcade>()
                            {
                                lan.on_plugin_window_destroyed(&pid, &wid);
                            }
                        });
                    }
                }
            });
            Ok(())
        })
    }
}
struct WindowServer {
    runtime: DynamicPlugins,
    manifest: Manifest,
    window: String,
    origin: String,
    token: String,
    epoch: u64,
    files: BTreeMap<String, Vec<u8>>,
    verified_account: tokio::sync::RwLock<Option<(String, String)>>,
}

fn valid_cloud_token(value: &str, max_len: usize) -> bool {
    !value.is_empty()
        && value.len() <= max_len
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

fn valid_cloud_slot(slot: &str) -> bool {
    valid_cloud_token(slot, 64)
}

fn valid_cloud_id(id: &str) -> bool {
    valid_cloud_token(id, 80)
}

fn valid_storage_key(key: &str) -> bool {
    valid_cloud_token(key, 80)
}

fn cloud_account_hash(origin: &str, user_id: &str) -> String {
    let normalized = format!("{}|{}", origin.trim_end_matches('/'), user_id);
    package::hash(normalized.as_bytes())[..24].to_owned()
}

fn merge_json_object(flags: Value, upstream: Value) -> Value {
    let mut out = match upstream {
        Value::Object(map) => map,
        Value::Null => serde_json::Map::new(),
        other => {
            let mut map = serde_json::Map::new();
            map.insert("data".into(), other);
            map
        }
    };
    if let Value::Object(flag_map) = flags {
        for (k, v) in flag_map {
            out.insert(k, v);
        }
    }
    Value::Object(out)
}

fn cloud_http_error(status: u16, json: &Value) -> String {
    let raw = json
        .get("error")
        .or_else(|| json.get("message"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if status == 401 {
        if raw.is_empty() {
            return "登录已过期，请重新登录（401）".into();
        }
        if raw.contains("401") {
            return raw.to_owned();
        }
        if raw.contains("登录") {
            return format!("{raw}（401）");
        }
        return format!("登录已过期，请重新登录（401）：{raw}");
    }
    if matches!(status, 403 | 409) {
        if raw.is_empty() {
            return format!("云端请求被拒绝（HTTP {status}）");
        }
        if raw.contains(&status.to_string()) {
            return raw.to_owned();
        }
        return format!("{raw}（{status}）");
    }
    if raw.is_empty() {
        format!("云端请求失败（HTTP {status}）")
    } else {
        raw.to_owned()
    }
}

fn resolve_arcade_route(
    action: &str,
    payload: &Value,
) -> Result<(&'static str, String, Option<Value>), String> {
    let body = if payload.is_null() {
        json!({})
    } else {
        payload.clone()
    };
    let require_id = |field: &str, label: &str| -> Result<String, String> {
        let id = body.get(field).and_then(Value::as_str).unwrap_or("");
        if !valid_cloud_id(id) {
            return Err(format!("{label}无效"));
        }
        Ok(id.to_owned())
    };
    match action {
        "bootstrap" => Ok(("GET", "/api/arcade/bootstrap".into(), None)),
        "init" => Ok(("POST", "/api/arcade/init".into(), Some(body))),
        "migrate" => Ok(("POST", "/api/arcade/migrate".into(), Some(body))),
        "checkin" => Ok(("POST", "/api/arcade/checkin".into(), Some(body))),
        "matchStart" => Ok(("POST", "/api/arcade/matches/start".into(), Some(body))),
        "matchSettle" => {
            let match_id = require_id("matchId", "对局 ID ")?;
            Ok((
                "POST",
                format!("/api/arcade/matches/{match_id}/settle"),
                Some(body),
            ))
        }
        "coopStage" => Ok(("POST", "/api/arcade/coop-stage".into(), Some(body))),
        "redeemHelper" => Ok(("POST", "/api/arcade/helpers/redeem".into(), Some(body))),
        "undo" => Ok(("POST", "/api/arcade/undo".into(), Some(body))),
        "loans" => Ok(("GET", "/api/arcade/loans".into(), None)),
        "directory" => Ok(("GET", "/api/arcade/directory".into(), None)),
        "requestLoan" => Ok(("POST", "/api/arcade/loans".into(), Some(body))),
        "decideLoan" => {
            let loan_id = require_id("loanId", "借款 ID ")?;
            Ok((
                "POST",
                format!("/api/arcade/loans/{loan_id}/decision"),
                Some(body),
            ))
        }
        "repayLoan" => {
            let loan_id = require_id("loanId", "借款 ID ")?;
            Ok((
                "POST",
                format!("/api/arcade/loans/{loan_id}/repay"),
                Some(body),
            ))
        }
        "extendLoan" => {
            let loan_id = require_id("loanId", "借款 ID ")?;
            Ok((
                "POST",
                format!("/api/arcade/loans/{loan_id}/extend"),
                Some(body),
            ))
        }
        "forgiveLoan" => {
            let loan_id = require_id("loanId", "借款 ID ")?;
            Ok((
                "POST",
                format!("/api/arcade/loans/{loan_id}/forgive"),
                Some(body),
            ))
        }
        "leaderboard" => {
            let mut serializer = url::form_urlencoded::Serializer::new(String::new());
            for key in ["game", "metric"] {
                if let Some(raw) = body.get(key).filter(|v| !v.is_null()) {
                    let token = raw.as_str().ok_or("排行榜筛选参数无效")?;
                    if !token.is_empty() {
                        if !valid_cloud_token(token, 40) {
                            return Err("排行榜筛选参数无效".into());
                        }
                        serializer.append_pair(key, token);
                    }
                }
            }
            if let Some(raw_limit) = body.get("limit").filter(|v| !v.is_null()) {
                let parsed = match raw_limit {
                    Value::Number(n) => n.as_u64().ok_or("排行榜数量参数无效")?,
                    Value::String(s) if !s.trim().is_empty() => s
                        .trim()
                        .parse::<u64>()
                        .map_err(|_| "排行榜数量参数无效")?,
                    Value::String(_) => 0,
                    _ => return Err("排行榜数量参数无效".into()),
                };
                if parsed > 0 {
                    serializer.append_pair("limit", &parsed.clamp(1, 200).to_string());
                }
            }
            let query = serializer.finish();
            let path = if query.is_empty() {
                "/api/arcade/leaderboard".into()
            } else {
                format!("/api/arcade/leaderboard?{query}")
            };
            Ok(("GET", path, None))
        }
        _ => Err("不支持的云端操作".into()),
    }
}

async fn current_cloud_account_hash(server: &WindowServer) -> Result<String, String> {
    let saved = server.verified_account.read().await.clone();
    let Some((origin, user_id)) = saved else {
        return Err("请先校验云端登录状态（401）".into());
    };
    let active_origin = crate::gateway::plugin_cloud_origin(&server.runtime.app).await;
    if active_origin.as_deref() != Some(origin.as_str()) {
        *server.verified_account.write().await = None;
        return Err("服务器连接已变更，请重新校验登录状态（401）".into());
    }
    Ok(cloud_account_hash(&origin, &user_id))
}

async fn optional_cloud_account_hash(server: &WindowServer) -> Option<String> {
    let (origin, user_id) = server.verified_account.read().await.clone()?;
    let active_origin = crate::gateway::plugin_cloud_origin(&server.runtime.app).await;
    if active_origin.as_deref() != Some(origin.as_str()) {
        *server.verified_account.write().await = None;
        return None;
    }
    Some(cloud_account_hash(&origin, &user_id))
}
fn failure(message: &str) -> Response {
    (
        StatusCode::BAD_REQUEST,
        axum::Json(json!({"error":message})),
    )
        .into_response()
}
async fn verify_server_epoch(server: &WindowServer) -> Result<(), String> {
    let s = server.runtime.state.lock().await;
    let p = s
        .registry
        .installed
        .get(&server.manifest.id)
        .filter(|p| p.enabled)
        .ok_or("插件已停用")?;
    if server.window == "__background" && !p.background {
        return Err("插件后台已停用".into());
    }
    if p.release.manifest.version != server.manifest.version
        || (if server.window == "__background" {
            p.worker_epoch
        } else {
            p.epoch
        }) != server.epoch
    {
        return Err("插件已更新，请重新打开".into());
    }
    Ok(())
}
async fn lan_ws_handler(
    State(server): State<Arc<WindowServer>>,
    headers: axum::http::HeaderMap,
    uri: axum::http::Uri,
    ws: axum::extract::ws::WebSocketUpgrade,
) -> Response {
    if headers.get(header::HOST).and_then(|h| h.to_str().ok())
        != server.origin.strip_prefix("http://")
    {
        return failure("插件主机校验失败");
    }
    if let Some(origin) = headers.get(header::ORIGIN) {
        if origin.to_str().ok() != Some(server.origin.as_str()) {
            return failure("插件来源校验失败");
        }
    }
    let token_ok = uri.query().is_some_and(|q| {
        let mut tokens = url::form_urlencoded::parse(q.as_bytes()).filter(|(k, _)| k == "token");
        tokens
            .next()
            .is_some_and(|(_, v)| v == server.token.as_str())
            && tokens.next().is_none()
    });
    if !token_ok {
        return failure("插件能力令牌无效");
    }
    if !server.manifest.permissions.iter().any(|p| p == "lan") {
        return failure("插件未声明此能力权限");
    }
    if let Err(err) = verify_server_epoch(&server).await {
        return failure(&err);
    }
    let Some(rx) = server
        .runtime
        .app
        .try_state::<crate::lan_arcade::LanArcade>()
        .map(|lan| lan.subscribe())
    else {
        return failure("局域网联机服务尚未初始化");
    };
    ws.on_upgrade(move |socket| lan_ws_session(server, rx, socket))
}
async fn lan_ws_session(
    server: Arc<WindowServer>,
    mut rx: tokio::sync::broadcast::Receiver<Value>,
    socket: axum::extract::ws::WebSocket,
) {
    use axum::extract::ws::Message;
    use futures_util::SinkExt;
    let (mut sender, mut receiver) = socket.split();
    loop {
        tokio::select! {
            event = rx.recv() => {
                if verify_server_epoch(&server).await.is_err() {
                    let _ = sender.send(Message::Close(None)).await;
                    break;
                }
                match event {
                    Ok(value) => {
                        let Ok(text) = serde_json::to_string(&value) else {
                            continue;
                        };
                        if sender.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        let snap = match server.runtime.app.try_state::<crate::lan_arcade::LanArcade>() {
                            Some(lan) => lan.snapshot().await,
                            None => break,
                        };
                        if let Ok(text) = serde_json::to_string(&json!({ "event": "state", "data": snap })) {
                            if sender.send(Message::Text(text.into())).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = receiver.next() => {
                match incoming {
                    Some(Ok(Message::Ping(data))) => {
                        if sender.send(Message::Pong(data)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Text(text)))
                        if text.trim() == "ping"
                            || serde_json::from_str::<Value>(text.as_str())
                                .is_ok_and(|v| v.get("type").and_then(Value::as_str) == Some("ping")) =>
                    {
                        if sender
                            .send(Message::Text(r#"{"event":"pong","data":{}}"#.into()))
                            .await
                            .is_err()
                        {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    _ => {}
                }
            }
        }
    }
}
async fn window_request(
    State(server): State<Arc<WindowServer>>,
    request: Request<Body>,
) -> Response {
    if request
        .headers()
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        != server.origin.strip_prefix("http://")
    {
        return failure("插件主机校验失败");
    }
    let path = request.uri().path().trim_start_matches('/');
    if path.starts_with("packs/") {
        if request.method() != axum::http::Method::GET {
            return (StatusCode::METHOD_NOT_ALLOWED, "请求方式不支持").into_response();
        }
        if server.window == "invite"
            || !server.manifest.permissions.iter().any(|p| p == "packs")
        {
            return (
                StatusCode::FORBIDDEN,
                axum::Json(json!({"error":"插件未声明 packs 权限"})),
            )
                .into_response();
        }
        if let Err(err) = verify_server_epoch(&server).await {
            return failure(&err);
        }
        let rest = path.strip_prefix("packs/").unwrap_or("");
        let (pack_id, rel_path) = match rest.split_once('/') {
            Some((pid, rel)) => (pid, rel),
            None => (rest, ""),
        };
        let range_header = request
            .headers()
            .get(header::RANGE)
            .and_then(|h| h.to_str().ok());
        return crate::plugin_packs::serve_pack_request(
            &server.runtime.root,
            &server.runtime.data(&server.manifest.id),
            pack_id,
            rel_path,
            range_header,
        )
        .await;
    }
    let mut response = if request.method() == "GET" {
        if package::safe_path(path).is_err() {
            return failure("插件资源路径无效");
        }
        let Some(bytes) = server.files.get(path) else {
            return (StatusCode::NOT_FOUND, "资源不存在").into_response();
        };
        let mime = mime_guess::from_path(path)
            .first_or_octet_stream()
            .to_string();
        ([(header::CONTENT_TYPE, mime)], bytes.clone()).into_response()
    } else if request.method() == "POST" && path == "host" {
        if request
            .headers()
            .get(header::ORIGIN)
            .and_then(|h| h.to_str().ok())
            != Some(&server.origin)
            || request
                .headers()
                .get("x-plugin-token")
                .and_then(|h| h.to_str().ok())
                != Some(&server.token)
        {
            return failure("插件能力令牌或来源无效");
        }
        let bytes = match axum::body::to_bytes(request.into_body(), 10 * 1024 * 1024).await {
            Ok(b) => b,
            Err(_) => return failure("插件请求过大"),
        };
        let value: Value = match serde_json::from_slice(&bytes) {
            Ok(v) => v,
            Err(_) => return failure("插件请求无效"),
        };
        match host_call(&server, &value).await {
            Ok(value) => axum::Json(json!({"value":value})).into_response(),
            Err(e) => failure(&e),
        }
    } else {
        return (StatusCode::METHOD_NOT_ALLOWED, "请求方式不支持").into_response();
    };
    let frame_src = if server.manifest.permissions.iter().any(|p| p == "packs") {
        "'self'"
    } else {
        "'none'"
    };
    let csp = if server.manifest.permissions.iter().any(|p| p == "lan") {
        let ws_origin = server.origin.replacen("http://", "ws://", 1);
        format!(
            "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' {ws_origin}; font-src 'self'; frame-src {frame_src}; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; object-src 'none'"
        )
    } else {
        format!(
            "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-src {frame_src}; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; object-src 'none'"
        )
    };
    if let Ok(val) = axum::http::HeaderValue::from_str(&csp) {
        response.headers_mut().insert(header::CONTENT_SECURITY_POLICY, val);
    }
    for (key,val) in [
        (header::X_CONTENT_TYPE_OPTIONS,"nosniff"),(header::REFERRER_POLICY,"no-referrer"),(header::CACHE_CONTROL,"no-store"),(header::X_FRAME_OPTIONS,"DENY")
    ] { response.headers_mut().insert(key,axum::http::HeaderValue::from_static(val)); }
    response
}
async fn host_call(server: &WindowServer, body: &Value) -> Result<Value, String> {
    let runtime = &server.runtime;
    let id = &server.manifest.id;
    // 旧窗口在升级或停用之后即失去能力，即使 WebView 关闭事件尚未处理。
    verify_server_epoch(server).await?;
    let method = body["method"].as_str().unwrap_or("");
    let value = &body["value"];
    if server.window == "invite"
        && !matches!(
            method,
            "lan.getInvite" | "lan.replyInvite" | "lan.getState" | "window.control" | "theme.set"
        )
    {
        return Err("邀请弹窗无权调用此宿主能力".into());
    }
    let permission = method.split('.').next().unwrap_or("");
    if method != "theme.set" {
        crate::gateway::require_plugin_entitlement(&runtime.app).await?;
        let required = if permission == "window" {
            "windows"
        } else {
            permission
        };
        if !server.manifest.permissions.iter().any(|p| p == required) {
            return Err("插件未声明此能力权限".into());
        }
    }
    match method {
        "storage.get"
        | "storage.set"
        | "storage.remove"
        | "storage.legacy"
        | "storage.removeLegacy" => {
            let key = value["key"].as_str().ok_or("缺少存储键")?;
            if !valid_storage_key(key) {
                return Err("存储键无效".into());
            }
            let _io = runtime.io_lock.lock().await;
            if method == "storage.legacy" || method == "storage.removeLegacy" {
                let root = runtime
                    .root
                    .parent()
                    .ok_or("旧数据目录无效")?
                    .join("plugin-data");
                let file = root.join(id).join(format!("{key}.json"));
                no_links(&root, &file)?;
                if method == "storage.removeLegacy" {
                    if file.exists() {
                        fs::remove_file(file).map_err(|_| "移除旧数据失败")?;
                    }
                    return Ok(Value::Null);
                }
                return match fs::read(file) {
                    Ok(raw) => serde_json::from_slice(&raw).map_err(|_| "旧数据格式损坏".into()),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Value::Null),
                    Err(_) => Err("读取旧数据失败".into()),
                };
            }
            let file = runtime.data(id).join(format!("{key}.json"));
            no_links(&runtime.root, &file)?;
            if method == "storage.get" {
                return match fs::read(file) {
                    Ok(raw) => serde_json::from_slice(&raw).map_err(|_| "插件存储数据损坏".into()),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Value::Null),
                    Err(_) => Err("读取插件存储失败".into()),
                };
            }
            if method == "storage.remove" {
                if file.exists() {
                    fs::remove_file(file).map_err(|_| "删除插件数据失败")?;
                }
            } else {
                fs::create_dir_all(file.parent().ok_or("插件存储路径缺少父目录")?)
                    .map_err(|_| "创建插件存储目录失败")?;
                json_write(&file, &value["data"])?;
            }
            Ok(json!({"ok":true}))
        }
        "window.open" => {
            runtime
                .open(id, value["window"].as_str().unwrap_or(""))
                .await?;
            Ok(Value::Null)
        }
        "theme.set" => {
            let theme = value["theme"].as_str().unwrap_or("");
            let saved = crate::gateway::set_theme_from_plugin(&runtime.app, theme).await?;
            Ok(json!({ "ok": true, "theme": saved }))
        }
        "window.control" => {
            let op = value["op"].as_str().unwrap_or("");
            let label = plugin_window_label(id, &server.window);
            if let Some(result) = crate::floating::control(&runtime.app, &label, op, value) {
                return Ok(result);
            }
            let win = runtime.app.get_webview_window(&label).ok_or("窗口已关闭")?;
            let op = op.to_owned();
            if !["drag", "minimize", "maximize", "close", "minimize-to-tray"].contains(&op.as_str()) {
                return Err("窗口操作不受支持".into());
            }
            runtime
                .app
                .run_on_main_thread(move || match op.as_str() {
                    "drag" => {
                        let _ = win.start_dragging();
                    }
                    "minimize" => {
                        let _ = win.minimize();
                    }
                    "maximize" => {
                        if win.is_maximized().unwrap_or(false) {
                            let _ = win.unmaximize();
                        } else {
                            let _ = win.maximize();
                        }
                    }
                    "close" | "minimize-to-tray" => {
                        let _ = win.close();
                    }
                    _ => {}
                })
                .map_err(|_| "窗口操作失败")?;
            Ok(json!({"ok":true}))
        }
        "secrets.get" | "secrets.set" | "secrets.remove" => {
            let key = value["key"].as_str().ok_or("缺少凭据键")?;
            if key.is_empty()
                || key.len() > 80
                || !key
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
            {
                return Err("凭据键无效".into());
            }
            let _io = runtime.io_lock.lock().await;
            let file = runtime.data(id).join(format!("secret-{key}.enc"));
            no_links(&runtime.root, &file)?;
            no_links(&runtime.root, &runtime.root.join("vault.key"))?;
            crate::plugin_host::secret(
                &runtime.root,
                &file,
                method.split('.').nth(1).unwrap_or(""),
                value,
            )
        }
        "tray.publish" => {
            let mut card = value.clone();
            if card.is_null() {
                runtime.state.lock().await.cards.remove(id);
            } else {
                if serde_json::to_vec(&card)
                    .map_err(|_| "托盘卡片编码失败")?
                    .len()
                    > 16384
                {
                    return Err("托盘卡片过大".into());
                }
                let obj = card.as_object_mut().ok_or("托盘卡片无效")?;
                obj.insert("id".into(), json!(id));
                obj.insert("command".into(), json!("open"));
                runtime.state.lock().await.cards.insert(id.clone(), card);
            }
            runtime.changed();
            Ok(Value::Null)
        }
        "notifications.show" => {
            use tauri_plugin_notification::NotificationExt;
            let prefs = crate::desktop::preferences(&runtime.app);
            if !prefs.notifications || crate::desktop::is_quiet_now(&prefs) {
                return Ok(Value::Null);
            }
            let title = value["title"].as_str().unwrap_or(&server.manifest.name);
            let text = value["body"].as_str().unwrap_or("");
            if title.len() > 240 || text.len() > 4000 {
                return Err("通知内容过长".into());
            }
            runtime
                .app
                .notification()
                .builder()
                .title(title)
                .body(text)
                .show()
                .map_err(|_| "系统通知发送失败")?;
            Ok(Value::Null)
        }
        "background.status" => {
            let s = runtime.state.lock().await;
            Ok(
                json!({"enabled":s.registry.installed.get(id).is_some_and(|p|p.background),"worker":server.window=="__background"}),
            )
        }
        "session.get" => {
            let path = value["path"].as_str().ok_or("缺少会话路径")?;
            let base = path.split('?').next().unwrap_or("");
            if !server.manifest.session_paths.iter().any(|p| {
                p.strip_suffix('*')
                    .map(|prefix| base.starts_with(prefix))
                    .unwrap_or(base == p)
            }) {
                return Err("宿主会话路径未授权".into());
            }
            crate::gateway::plugin_get(&runtime.app, path).await
        }
        "localSystem.exec" => crate::plugin_host::exec(value).await,
        m if m.starts_with("localSystem.") => {
            let op = m.trim_start_matches("localSystem.").to_owned();
            let value = value.clone();
            let data = runtime.data(id);
            tokio::task::spawn_blocking(move || crate::plugin_host::files(&op, &value, &data))
                .await
                .map_err(|_| "本机操作失败")?
        }
        "http.configure" => {
            if !server.manifest.configurable_http {
                return Err("插件未声明可配置网络来源".into());
            }
            let url = url::Url::parse(value["origin"].as_str().ok_or("缺少网络来源")?)
                .map_err(|_| "网络来源无效")?;
            if !["https", "http"].contains(&url.scheme())
                || !url.username().is_empty()
                || url.password().is_some()
            {
                return Err("网络来源无效".into());
            }
            let _io = runtime.io_lock.lock().await;
            let file = runtime.data(id).join("http-origins.json");
            no_links(&runtime.root, &file)?;
            fs::create_dir_all(file.parent().ok_or("插件存储路径缺少父目录")?)
                .map_err(|_| "创建网络配置目录失败")?;
            let origin = url.origin().ascii_serialization();
            let mut origins = fs::read(&file)
                .ok()
                .and_then(|b| serde_json::from_slice::<Vec<String>>(&b).ok())
                .unwrap_or_default();
            if !origins.contains(&origin) {
                if origins.len() >= 20 {
                    return Err("网络来源过多".into());
                }
                origins.push(origin);
                json_write(&file, &origins)?;
            }
            Ok(Value::Null)
        }
        "http.configureProxy" => {
            if !server.manifest.configurable_http {
                return Err("插件未声明可配置网络来源".into());
            }
            let parsed = parse_proxy_config(value)?;
            let _io = runtime.io_lock.lock().await;
            let data_dir = runtime.data(id);
            if let Some(cfg) = parsed.as_ref() {
                // 在保存前提前校验能否构造代理客户端。
                let _ = build_plugin_http_client(&runtime.http_client, Some(cfg))?;
            }
            save_proxy_config(&runtime.root, &data_dir, parsed.as_ref())?;
            Ok(Value::Null)
        }
        "http.request" => {
            let url = url::Url::parse(value["url"].as_str().ok_or("缺少请求地址")?)
                .map_err(|_| "请求地址无效")?;
            let (configured, proxy_cfg) = {
                let _io = runtime.io_lock.lock().await;
                let data_dir = runtime.data(id);
                let file = data_dir.join("http-origins.json");
                no_links(&runtime.root, &file)?;
                let configured = if server.manifest.configurable_http {
                    fs::read(file)
                        .ok()
                        .and_then(|b| serde_json::from_slice::<Vec<String>>(&b).ok())
                        .unwrap_or_default()
                } else {
                    Vec::new()
                };
                let proxy_cfg = if server.manifest.configurable_http {
                    load_proxy_config(&runtime.root, &data_dir)?
                } else {
                    None
                };
                (configured, proxy_cfg)
            };
            if !["https", "http"].contains(&url.scheme())
                || !url.username().is_empty()
                || url.password().is_some()
                || !server
                    .manifest
                    .http_origins
                    .iter()
                    .chain(configured.iter())
                    .any(|o| o == &url.origin().ascii_serialization())
            {
                return Err("网络来源未授权".into());
            }
            let client = build_plugin_http_client(&runtime.http_client, proxy_cfg.as_ref())?;
            let mut request = client.get(url);
            if let Some(headers) = value["headers"].as_object() {
                if headers.len() > 12 {
                    return Err("请求头过多".into());
                }
                for (name, v) in headers {
                    let lower = name.to_ascii_lowercase();
                    if ![
                        "accept",
                        "x-api-key",
                        "authorization",
                        "anthropic-beta",
                        "user-agent",
                        "chatgpt-account-id",
                        "originator",
                        "version",
                        "cache-control",
                        "pragma",
                    ]
                    .contains(&lower.as_str())
                    {
                        return Err("请求头未授权".into());
                    }
                    request = request.header(name, v.as_str().ok_or("请求头格式无效")?);
                }
            }
            let response = request.send().await.map_err(|err| {
                if proxy_cfg.is_some() {
                    if err.is_timeout() {
                        "经代理请求超时，请检查代理地址与连通性"
                    } else {
                        "经代理请求失败，请检查代理协议、主机与端口"
                    }
                } else if err.is_timeout() {
                    "网络请求超时，请检查目标服务或代理设置"
                } else {
                    "网络请求失败，请检查网络或代理设置"
                }
            })?;
            if response.status().is_redirection() {
                return Err("插件请求禁止重定向".into());
            }
            let status = response.status().as_u16();
            let mut stream = response.bytes_stream();
            let mut raw = Vec::new();
            while let Some(chunk) = stream.next().await {
                let chunk = chunk.map_err(|_| "网络响应中断")?;
                if raw.len() + chunk.len() > 2 * 1024 * 1024 {
                    return Err("网络响应过大".into());
                }
                raw.extend_from_slice(&chunk);
            }
            Ok(
                json!({"status":status,"body":String::from_utf8(raw).map_err(|_|"网络响应编码无效")?}),
            )
        }
        m if m.starts_with("cloud.") => handle_cloud_call(server, m, value).await,
        m if m.starts_with("packs.") => {
            let root = runtime.root.clone();
            let data_dir = runtime.data(id);
            no_links(&root, &data_dir)?;
            runtime
                .packs
                .handle_host_call(&runtime.app, &root, id, &data_dir, m, value)
                .await
        }
        m if m.starts_with("lan.") => {
            let lan = runtime
                .app
                .try_state::<crate::lan_arcade::LanArcade>()
                .ok_or("局域网联机服务尚未初始化")?;
            let result = lan
                .handle_host_call(m, value, server.window == "invite")
                .await?;
            if m == "lan.setBackgroundEnabled" {
                let enabled = value["enabled"].as_bool().unwrap_or(true);
                let mut changed = false;
                {
                    let mut s = runtime.state.lock().await;
                    let mut next = s.registry.installed.clone();
                    if let Some(p) = next.get_mut(id) {
                        if p.background != enabled {
                            p.background = enabled;
                            p.worker_epoch = p.worker_epoch.saturating_add(1);
                            if json_write(
                                &runtime.root.join("registry.json"),
                                &Registry {
                                    installed: next.clone(),
                                },
                            )
                            .is_ok()
                            {
                                s.registry.installed = next;
                                changed = true;
                            }
                        }
                    }
                }
                runtime.sync_lan_plugin_state(id).await;
                if changed {
                    runtime.changed();
                }
            }
            Ok(result)
        }
        _ => Err("宿主能力不存在".into()),
    }
}

async fn handle_cloud_call(
    server: &WindowServer,
    method: &str,
    value: &Value,
) -> Result<Value, String> {
    let runtime = &server.runtime;
    let id = &server.manifest.id;
    // 官网云端暂不启用摸鱼云存档、云豆账本与排行榜：直接返回不支持，让插件静默走本地模式。
    if crate::gateway::is_official_profile(&runtime.app).await {
        *server.verified_account.write().await = None;
        if method == "cloud.status" {
            return Ok(json!({
                "supported": false,
                "loggedIn": false,
                "officialProfile": true,
                "serverOrigin": Value::Null,
                "user": Value::Null,
                "reason": "官网云端暂未启用摸鱼云存档"
            }));
        }
        return Err("官网云端暂未启用摸鱼云存档".into());
    }
    match method {
        "cloud.status" => {
            let Some(server_origin) = crate::gateway::plugin_cloud_origin(&runtime.app).await else {
                *server.verified_account.write().await = None;
                return Ok(json!({
                    "supported": true,
                    "loggedIn": false,
                    "serverOrigin": Value::Null,
                    "user": Value::Null,
                    "reason": "未连接远程服务器"
                }));
            };
            let resp = match crate::gateway::plugin_cloud_request(&runtime.app, "GET", "/api/me", None)
                .await
            {
                Ok(resp) => resp,
                Err(reason) if reason == "未配置远程服务器连接" => {
                    *server.verified_account.write().await = None;
                    return Ok(json!({
                        "supported": true,
                        "loggedIn": false,
                        "serverOrigin": Value::Null,
                        "user": Value::Null,
                        "reason": reason
                    }));
                }
                Err(reason) => {
                    if reason == "宿主连接已切换" {
                        *server.verified_account.write().await = None;
                    }
                    return Ok(json!({
                        "supported": true,
                        "loggedIn": false,
                        "unreachable": true,
                        "serverOrigin": server_origin,
                        "user": Value::Null,
                        "reason": reason
                    }));
                }
            };
            if resp.status == 401 {
                *server.verified_account.write().await = None;
                let reason = resp
                    .json
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("请先在主窗口登录");
                return Ok(json!({
                    "supported": true,
                    "loggedIn": false,
                    "serverOrigin": server_origin,
                    "user": Value::Null,
                    "reason": reason
                }));
            }
            if resp.status != 200 {
                return Ok(json!({
                    "supported": true,
                    "loggedIn": false,
                    "unreachable": true,
                    "serverOrigin": server_origin,
                    "user": Value::Null,
                    "reason": cloud_http_error(resp.status, &resp.json)
                }));
            }
            let user_id = resp
                .json
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if user_id.is_empty() {
                *server.verified_account.write().await = None;
                return Ok(json!({
                    "supported": true,
                    "loggedIn": false,
                    "serverOrigin": server_origin,
                    "user": Value::Null,
                    "reason": "账号信息不完整"
                }));
            }
            let username = resp
                .json
                .get("username")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let name = resp
                .json
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let display_name = if !name.is_empty() { name } else { username };
            let avatar = resp
                .json
                .get("avatar")
                .and_then(Value::as_str)
                .unwrap_or("");
            *server.verified_account.write().await =
                Some((server_origin.clone(), user_id.to_owned()));
            Ok(json!({
                "supported": true,
                "loggedIn": true,
                "serverOrigin": server_origin,
                "user": {
                    "id": user_id,
                    "username": username,
                    "displayName": display_name,
                    "avatar": avatar
                }
            }))
        }
        "cloud.listSaves" => {
            let path = format!("/api/plugin-saves/{id}");
            let resp = crate::gateway::plugin_cloud_request(&runtime.app, "GET", &path, None).await?;
            if (200..300).contains(&resp.status) {
                Ok(resp.json)
            } else {
                if resp.status == 401 {
                    *server.verified_account.write().await = None;
                }
                Err(cloud_http_error(resp.status, &resp.json))
            }
        }
        "cloud.getSave" => {
            let slot = value["slot"].as_str().unwrap_or("");
            if !valid_cloud_slot(slot) {
                return Err("存档槽位无效".into());
            }
            let path = format!("/api/plugin-saves/{id}/{slot}");
            let resp = crate::gateway::plugin_cloud_request(&runtime.app, "GET", &path, None).await?;
            if resp.status == 200 {
                Ok(merge_json_object(json!({ "exists": true }), resp.json))
            } else if resp.status == 404 {
                Ok(json!({ "exists": false }))
            } else {
                if resp.status == 401 {
                    *server.verified_account.write().await = None;
                }
                Err(cloud_http_error(resp.status, &resp.json))
            }
        }
        "cloud.putSave" => {
            let slot = value["slot"].as_str().unwrap_or("");
            if !valid_cloud_slot(slot) {
                return Err("存档槽位无效".into());
            }
            let mut body = serde_json::Map::new();
            body.insert("data".into(), value["data"].clone());
            if let Some(rev) = value.get("expectedRevision").filter(|v| !v.is_null()) {
                body.insert("expectedRevision".into(), rev.clone());
            }
            if let Some(migrated) = value.get("migratedFromLocal").filter(|v| !v.is_null()) {
                body.insert("migratedFromLocal".into(), migrated.clone());
            }
            let path = format!("/api/plugin-saves/{id}/{slot}");
            let resp = crate::gateway::plugin_cloud_request(
                &runtime.app,
                "PUT",
                &path,
                Some(Value::Object(body)),
            )
            .await?;
            if (200..300).contains(&resp.status) {
                Ok(merge_json_object(json!({ "ok": true }), resp.json))
            } else if resp.status == 409 {
                Ok(merge_json_object(
                    json!({ "ok": false, "conflict": true }),
                    resp.json,
                ))
            } else {
                if resp.status == 401 {
                    *server.verified_account.write().await = None;
                }
                Err(cloud_http_error(resp.status, &resp.json))
            }
        }
        "cloud.deleteSave" => {
            let slot = value["slot"].as_str().unwrap_or("");
            if !valid_cloud_slot(slot) {
                return Err("存档槽位无效".into());
            }
            let path = format!("/api/plugin-saves/{id}/{slot}");
            let resp =
                crate::gateway::plugin_cloud_request(&runtime.app, "DELETE", &path, None).await?;
            if (200..300).contains(&resp.status) {
                Ok(resp.json)
            } else {
                if resp.status == 401 {
                    *server.verified_account.write().await = None;
                }
                Err(cloud_http_error(resp.status, &resp.json))
            }
        }
        "cloud.arcade" => {
            let action = value["action"].as_str().unwrap_or("");
            let (http_method, path, payload) = resolve_arcade_route(action, &value["payload"])?;
            let resp =
                crate::gateway::plugin_cloud_request(&runtime.app, http_method, &path, payload)
                    .await?;
            if (200..300).contains(&resp.status) {
                Ok(resp.json)
            } else if action == "migrate" && resp.status == 409 {
                Ok(merge_json_object(
                    json!({ "ok": false, "conflict": true }),
                    resp.json,
                ))
            } else {
                if resp.status == 401 {
                    *server.verified_account.write().await = None;
                }
                Err(cloud_http_error(resp.status, &resp.json))
            }
        }
        "cloud.cacheGet" | "cloud.cacheSet" | "cloud.cacheRemove" => {
            let key = value["key"].as_str().ok_or("缺少存储键")?;
            if !valid_storage_key(key) {
                return Err("存储键无效".into());
            }
            let account_hash = current_cloud_account_hash(server).await?;
            let _io = runtime.io_lock.lock().await;
            let file = runtime
                .data(id)
                .join("accounts")
                .join(&account_hash)
                .join(format!("{key}.json"));
            no_links(&runtime.root, &file)?;
            if method == "cloud.cacheGet" {
                return match fs::read(file) {
                    Ok(raw) => serde_json::from_slice(&raw).map_err(|_| "账号缓存数据损坏".into()),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Value::Null),
                    Err(_) => Err("读取账号缓存失败".into()),
                };
            }
            if method == "cloud.cacheRemove" {
                if file.exists() {
                    fs::remove_file(file).map_err(|_| "删除账号缓存失败")?;
                }
            } else {
                fs::create_dir_all(file.parent().ok_or("账号缓存路径缺少父目录")?)
                    .map_err(|_| "创建账号缓存目录失败")?;
                json_write(&file, &value["data"])?;
            }
            Ok(json!({ "ok": true }))
        }
        "cloud.legacyClaimStatus" => {
            let current_hash = optional_cloud_account_hash(server).await;
            let _io = runtime.io_lock.lock().await;
            let file = runtime.data(id).join("legacy-claimed.json");
            no_links(&runtime.root, &file)?;
            let raw = match fs::read(file) {
                Ok(raw) => raw,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    return Ok(json!({ "claimed": false, "claimedByCurrent": false }));
                }
                Err(_) => return Err("读取旧存档认领状态失败".into()),
            };
            let record: Value = serde_json::from_slice(&raw).map_err(|_| "旧存档认领记录损坏")?;
            let claimed_by_hash = record["claimedByHash"].as_str().unwrap_or("");
            let claimed_by_current = current_hash
                .as_deref()
                .is_some_and(|h| !claimed_by_hash.is_empty() && h == claimed_by_hash);
            Ok(json!({
                "claimed": true,
                "claimedByHash": claimed_by_hash,
                "claimedAt": record["claimedAt"],
                "claimedByCurrent": claimed_by_current
            }))
        }
        "cloud.claimLegacy" => {
            let account_hash = current_cloud_account_hash(server).await?;
            let _io = runtime.io_lock.lock().await;
            let dir = runtime.data(id);
            let file = dir.join("legacy-claimed.json");
            no_links(&runtime.root, &file)?;
            fs::create_dir_all(&dir).map_err(|_| "创建插件数据目录失败")?;
            let claimed_at = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let record = json!({
                "claimedByHash": account_hash,
                "claimedAt": claimed_at
            });
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&file)
            {
                Ok(mut f) => {
                    use std::io::Write;
                    let bytes =
                        serde_json::to_vec_pretty(&record).map_err(|_| "旧存档认领记录编码失败")?;
                    f.write_all(&bytes)
                        .and_then(|_| f.sync_all())
                        .map_err(|_| {
                            let _ = fs::remove_file(&file);
                            "保存旧存档认领状态失败".to_owned()
                        })?;
                    Ok(json!({
                        "ok": true,
                        "claimedByCurrent": true,
                        "claimedAt": claimed_at
                    }))
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    let raw = fs::read(&file).map_err(|_| "读取旧存档认领状态失败")?;
                    let existing: Value =
                        serde_json::from_slice(&raw).map_err(|_| "旧存档认领记录损坏")?;
                    let claimed_by_hash = existing["claimedByHash"].as_str().unwrap_or("");
                    Ok(json!({
                        "ok": false,
                        "alreadyClaimed": true,
                        "claimedByCurrent": claimed_by_hash == account_hash
                    }))
                }
                Err(_) => Err("保存旧存档认领状态失败".into()),
            }
        }
        _ => Err("不支持的云端能力".into()),
    }
}

fn check_mandatory_update_needed(
    catalog: Option<&Catalog>,
    installed: &Release,
    host_version: &str,
) -> Option<(String, String)> {
    let cat = catalog?;
    let entry = cat
        .plugins
        .iter()
        .find(|r| r.manifest.id == installed.manifest.id)?;
    if entry.revoked
        && (entry.manifest.version == installed.manifest.version
            || entry.sha256 == installed.sha256)
    {
        return Some((
            entry.manifest.version.clone(),
            format!(
                "插件「{}」当前版本已被撤回，请先更新到最新版本后再启动",
                installed.manifest.name
            ),
        ));
    }
    if !entry.revoked
        && entry.manifest.compatible(host_version)
        && matches!(
            (
                package::version(&entry.manifest.version),
                package::version(&installed.manifest.version)
            ),
            (Ok(latest), Ok(current)) if latest > current
        )
    {
        return Some((
            entry.manifest.version.clone(),
            format!(
                "插件「{}」发现新版本 v{}（当前 v{}），请先完成更新后再启动",
                installed.manifest.name, entry.manifest.version, installed.manifest.version
            ),
        ));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cloud_slot_and_id_validation() {
        assert!(valid_cloud_slot("main"));
        assert!(valid_cloud_slot("save_slot-01"));
        assert!(!valid_cloud_slot(""));
        assert!(!valid_cloud_slot("bad/slot"));
        assert!(!valid_cloud_slot("bad.slot"));
        assert!(!valid_cloud_slot("bad slot"));
        assert!(!valid_cloud_slot(&"a".repeat(65)));

        assert!(valid_cloud_id("match_123-abc"));
        assert!(valid_cloud_id(&"z".repeat(80)));
        assert!(!valid_cloud_id(""));
        assert!(!valid_cloud_id("../other"));
        assert!(!valid_cloud_id("a\\b"));
        assert!(!valid_cloud_id(&"z".repeat(81)));
    }

    #[test]
    fn cloud_account_hash_isolates_origin_and_user() {
        let a = cloud_account_hash("https://cloud.example/", "u1");
        let b = cloud_account_hash("https://cloud.example", "u1");
        let c = cloud_account_hash("https://cloud.example", "u2");
        let d = cloud_account_hash("https://other.example", "u1");
        assert_eq!(a.len(), 24);
        assert!(a.bytes().all(|ch| ch.is_ascii_hexdigit() && !ch.is_ascii_uppercase()));
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert_ne!(a, d);
    }

    #[test]
    fn cloud_arcade_route_allowlist_and_sanitization() {
        assert_eq!(
            resolve_arcade_route("bootstrap", &json!({})).unwrap().0,
            "GET"
        );
        assert_eq!(
            resolve_arcade_route("bootstrap", &json!({})).unwrap().1,
            "/api/arcade/bootstrap"
        );
        assert_eq!(
            resolve_arcade_route("matchSettle", &json!({ "matchId": "m-42_a" }))
                .unwrap()
                .1,
            "/api/arcade/matches/m-42_a/settle"
        );
        assert!(resolve_arcade_route("matchSettle", &json!({ "matchId": "../admin" })).is_err());
        assert_eq!(
            resolve_arcade_route("decideLoan", &json!({ "loanId": "ln_9" }))
                .unwrap()
                .1,
            "/api/arcade/loans/ln_9/decision"
        );
        assert!(resolve_arcade_route("forgiveLoan", &json!({})).is_err());
        assert_eq!(
            resolve_arcade_route(
                "leaderboard",
                &json!({ "game": "gomoku", "metric": "wins", "limit": 999 })
            )
            .unwrap()
            .1,
            "/api/arcade/leaderboard?game=gomoku&metric=wins&limit=200"
        );
        assert!(
            resolve_arcade_route("leaderboard", &json!({ "game": "gomoku&x=1" })).is_err()
        );
        assert!(
            resolve_arcade_route("leaderboard", &json!({ "limit": "not-a-number" })).is_err()
        );
        assert!(resolve_arcade_route("deleteEverything", &json!({})).is_err());
        assert!(resolve_arcade_route("../me", &json!({})).is_err());
    }

    #[test]
    fn cloud_merge_and_error_preserve_control_flags_and_401_hint() {
        let merged = merge_json_object(
            json!({ "ok": false, "conflict": true }),
            json!({ "ok": true, "conflict": false, "revision": 5 }),
        );
        assert_eq!(merged["ok"], false);
        assert_eq!(merged["conflict"], true);
        assert_eq!(merged["revision"], 5);
        assert!(cloud_http_error(401, &json!({})).contains("401"));
        assert!(cloud_http_error(401, &json!({ "error": "登录已过期" })).contains("401"));
    }

    #[test]
    fn parse_proxy_config_validates_protocols_and_clears_disabled() {
        assert!(parse_proxy_config(&json!({"protocol": "direct", "host": "bad host"})).unwrap().is_none());
        assert!(parse_proxy_config(&json!({"protocol": ""})).unwrap().is_none());
        let http = parse_proxy_config(&json!({"protocol": "http", "host": "127.0.0.1", "port": 7890}))
            .unwrap()
            .expect("合法 HTTP 代理应解析成功");
        assert_eq!(http.protocol, "http");
        assert_eq!(http.host, "127.0.0.1");
        assert_eq!(http.port, 7890);
        assert!(parse_proxy_config(&json!({"protocol": "socks5h", "host": "127.0.0.1", "port": 1080})).is_ok());
        assert!(parse_proxy_config(&json!({"protocol": "ftp", "host": "127.0.0.1", "port": 21})).is_err());
        assert!(parse_proxy_config(&json!({"protocol": "http", "host": "127.0.0.1"})).is_err());
        assert!(parse_proxy_config(&json!({"protocol": "http", "host": "127.0.0.1/path", "port": 7890})).is_err());
    }

    #[test]
    fn no_links_allows_regular_child_and_rejects_outside_root() {
        let base = std::env::temp_dir().join(format!("opsdeck-dyn-test-{}", uuid::Uuid::new_v4()));
        let child_dir = base.join("data");
        let file = child_dir.join("cfg.json");
        fs::create_dir_all(&child_dir).unwrap();
        fs::write(&file, b"{}").unwrap();
        assert!(no_links(&base, &file).is_ok());
        let outside = std::env::temp_dir().join(format!("opsdeck-dyn-out-{}", uuid::Uuid::new_v4()));
        assert!(no_links(&base, &outside).is_err());
        let _ = fs::remove_dir_all(&base);
    }

    fn make_test_release(id: &str, version: &str) -> Release {
        Release {
            manifest: Manifest {
                id: id.into(),
                name: "测试插件".into(),
                author: "Lethe".into(),
                version: version.into(),
                description: "测试用插件清单".into(),
                api_version: 2,
                data_version: 1,
                engines: package::Engines {
                    min: "0.1.0".into(),
                    max_exclusive: "99.0.0".into(),
                },
                platforms: vec!["windows".into()],
                architectures: vec!["x64".into()],
                permissions: vec!["windows".into()],
                contributes: package::Contributions {
                    windows: vec![package::Window {
                        id: "main".into(),
                        title: "主窗口".into(),
                        page: "index.html".into(),
                        width: 800.0,
                        height: 600.0,
                        floating: false,
                        popup: false,
                    }],
                    settings: None,
                },
                http_origins: Vec::new(),
                release_notes: String::new(),
                background: None,
                session_paths: Vec::new(),
                configurable_http: false,
                lan_native_background: false,
            },
            url: format!("plugins/{id}/versions/{version}/package.opsp"),
            sha256: "deadbeef".into(),
            size: 4,
            revoked: false,
        }
    }

    fn write_fake_version(root: &Path, id: &str, version: &str) -> PathBuf {
        let dir = root.join(id).join(version);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("package.opsp"), b"pkg!").unwrap();
        fs::write(dir.join("release.json"), b"{}").unwrap();
        dir
    }

    #[test]
    fn prune_plugin_versions_keeps_only_current_and_clears_tmp() {
        let root = std::env::temp_dir().join(format!("opsdeck-prune-test-{}", uuid::Uuid::new_v4()));
        let id = "cn.opsdeck.nginx-manager";
        let old1 = write_fake_version(&root, id, "2.1.1");
        let old2 = write_fake_version(&root, id, "2.1.6");
        let current = write_fake_version(&root, id, "2.1.8");
        let tmp_dir = root.join(id).join("deadbeef.tmp");
        fs::create_dir_all(&tmp_dir).unwrap();
        let data_file = root.join("data").join(id).join("state.json");
        fs::create_dir_all(data_file.parent().unwrap()).unwrap();
        fs::write(&data_file, b"{\"ok\":true}").unwrap();
        let note_file = root.join(id).join("note.txt");
        fs::write(&note_file, b"keep").unwrap();

        let removed = prune_plugin_versions(&root, id, "2.1.8");
        assert_eq!(removed, 3);
        assert!(!old1.exists());
        assert!(!old2.exists());
        assert!(!tmp_dir.exists());
        assert!(current.exists());
        assert!(data_file.exists());
        assert!(note_file.exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn prune_plugin_versions_guards_invalid_or_incomplete_keep_version() {
        let root = std::env::temp_dir().join(format!("opsdeck-prune-guard-{}", uuid::Uuid::new_v4()));
        let id = "cn.opsdeck.ai-usage";
        let old = write_fake_version(&root, id, "2.1.5");
        let incomplete = root.join(id).join("2.1.6");
        fs::create_dir_all(&incomplete).unwrap();
        fs::write(incomplete.join("package.opsp"), b"pkg!").unwrap();

        assert_eq!(prune_plugin_versions(&root, id, "2.1.9"), 0);
        assert_eq!(prune_plugin_versions(&root, id, "2.1.6"), 0);
        assert_eq!(prune_plugin_versions(&root, "data", "2.1.5"), 0);
        assert_eq!(prune_plugin_versions(&root, id, "../2.1.5"), 0);
        assert!(old.exists());
        assert!(incomplete.exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn prune_all_plugin_versions_skips_unregistered_and_data_dir() {
        let root = std::env::temp_dir().join(format!("opsdeck-prune-all-{}", uuid::Uuid::new_v4()));
        let id = "cn.opsdeck.ai-usage";
        let old = write_fake_version(&root, id, "2.1.3");
        let current = write_fake_version(&root, id, "2.1.6");
        let unregistered_id = "cn.opsdeck.config-diff";
        let unreg_old = write_fake_version(&root, unregistered_id, "2.1.0");
        let unreg_cur = write_fake_version(&root, unregistered_id, "2.1.7");
        let mismatch_id = "cn.opsdeck.log-insight";
        let mismatch_old = write_fake_version(&root, mismatch_id, "2.1.1");
        let mismatch_cur = write_fake_version(&root, mismatch_id, "2.1.7");
        let data_file = root.join("data").join(id).join("kv.json");
        fs::create_dir_all(data_file.parent().unwrap()).unwrap();
        fs::write(&data_file, b"{}").unwrap();

        let mut installed = BTreeMap::new();
        installed.insert(
            id.into(),
            Installed {
                release: make_test_release(id, "2.1.6"),
                enabled: true,
                background: false,
                epoch: 1,
                worker_epoch: 1,
            },
        );
        installed.insert(
            mismatch_id.into(),
            Installed {
                release: make_test_release("cn.opsdeck.other", "2.1.7"),
                enabled: true,
                background: false,
                epoch: 1,
                worker_epoch: 1,
            },
        );
        let removed = prune_all_plugin_versions(&root, &Registry { installed });
        assert_eq!(removed, 1);
        assert!(!old.exists());
        assert!(current.exists());
        assert!(unreg_old.exists());
        assert!(unreg_cur.exists());
        assert!(mismatch_old.exists());
        assert!(mismatch_cur.exists());
        assert!(data_file.exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn commit_release_to_disk_upgrades_and_rolls_back_on_registry_failure() {
        let root = std::env::temp_dir().join(format!("opsdeck-commit-test-{}", uuid::Uuid::new_v4()));
        let id = "cn.opsdeck.nginx-manager";
        let old_dir = write_fake_version(&root, id, "2.1.6");
        let stale_tmp = root.join(id).join("stale.tmp");
        fs::create_dir_all(&stale_tmp).unwrap();
        let data_file = root.join("data").join(id).join("config.json");
        fs::create_dir_all(data_file.parent().unwrap()).unwrap();
        fs::write(&data_file, b"{\"kept\":true}").unwrap();

        let mut initial = BTreeMap::new();
        initial.insert(
            id.into(),
            Installed {
                release: make_test_release(id, "2.1.6"),
                enabled: true,
                background: false,
                epoch: 2,
                worker_epoch: 3,
            },
        );
        let registry = Registry { installed: initial };

        // 将 registry.json 占位为目录以稳定触发原子覆盖失败，验证新目录被清理且旧版本保留。
        let registry_path = root.join("registry.json");
        fs::create_dir_all(&registry_path).unwrap();
        let failed = commit_release_to_disk(
            &root,
            &registry,
            make_test_release(id, "2.1.8"),
            b"newpkg",
            b"{}",
            |_| Ok(BTreeMap::new()),
        );
        assert!(failed.is_err());
        assert!(old_dir.exists());
        assert!(!root.join(id).join("2.1.8").exists());
        assert!(data_file.exists());

        // 恢复正常注册表路径后重试升级，应成功更新注册表并清理旧版本与 .tmp 目录。
        fs::remove_dir_all(&registry_path).unwrap();
        let next = commit_release_to_disk(
            &root,
            &registry,
            make_test_release(id, "2.1.8"),
            b"newpkg",
            b"{}",
            |_| Ok(BTreeMap::new()),
        )
        .unwrap();
        assert_eq!(next[id].release.manifest.version, "2.1.8");
        assert!(next[id].enabled);
        assert_eq!(next[id].epoch, 3);
        let saved: Registry = serde_json::from_slice(&fs::read(&registry_path).unwrap()).unwrap();
        assert_eq!(saved.installed[id].release.manifest.version, "2.1.8");
        let removed = prune_plugin_versions(&root, id, "2.1.8");
        assert_eq!(removed, 2);
        assert!(!old_dir.exists());
        assert!(!stale_tmp.exists());
        assert!(root.join(id).join("2.1.8").exists());
        assert!(data_file.exists());

        // 同版本已存在目录且写入注册表失败时，不得误删原本已校验通过的当前版本目录。
        fs::remove_file(&registry_path).unwrap();
        fs::create_dir_all(&registry_path).unwrap();
        let failed_same = commit_release_to_disk(
            &root,
            &Registry { installed: next },
            make_test_release(id, "2.1.8"),
            b"newpkg",
            b"{}",
            |_| Ok(BTreeMap::new()),
        );
        assert!(failed_same.is_err());
        assert!(root.join(id).join("2.1.8").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn plugin_http_client_does_not_follow_redirects() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 1024];
            let _ = socket.read(&mut buf).await;
            let _ = socket
                .write_all(
                    b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:9/escape\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                )
                .await;
        });

        let default_client = new_plugin_http_client().unwrap();
        let client = build_plugin_http_client(&default_client, None).unwrap();
        let resp = client.get(format!("http://{addr}/start")).send().await.unwrap();
        assert!(resp.status().is_redirection());
        assert_eq!(resp.status(), reqwest::StatusCode::FOUND);
        let _ = server.await;
    }

    #[test]
    fn plugin_window_prefix_does_not_collide_with_sibling_ids() {
        let p_foo = plugin_window_prefix("foo");
        let l_foo_main = plugin_window_label("foo", "main");
        let l_foo_bar = plugin_window_label("foo-bar", "main");
        let l_foo_dot = plugin_window_label("foo.bar", "main");
        assert!(l_foo_main.starts_with(&p_foo));
        assert!(!l_foo_bar.starts_with(&p_foo));
        assert!(!l_foo_dot.starts_with(&p_foo));
        assert_ne!(
            plugin_window_prefix("a_b"),
            plugin_window_prefix("a-b")
        );
    }

    #[test]
    fn mandatory_update_gate_checks_catalog_version_revocation_and_compatibility() {
        let id = "cn.opsdeck.lan-arcade";
        let make_compat_release = |ver: &str| {
            let mut r = make_test_release(id, ver);
            r.manifest.platforms = vec!["win32".into(), "darwin".into(), "linux".into()];
            r.manifest.architectures = vec!["x64".into(), "arm64".into()];
            r
        };
        let installed = make_compat_release("1.2.0");
        let make_catalog = |release: Release| Catalog {
            schema_version: 2,
            revision: 1,
            channel: "stable".into(),
            plugins: vec![release],
        };

        // 1. Compatible newer version blocks launch
        let newer = make_compat_release("1.3.0");
        let blocked = check_mandatory_update_needed(Some(&make_catalog(newer)), &installed, "0.2.47");
        assert!(blocked.is_some());
        let (ver, msg) = blocked.unwrap();
        assert_eq!(ver, "1.3.0");
        assert!(msg.contains("1.3.0") && msg.contains("1.2.0"));

        // 2. Equal or older version allows launch
        let equal = make_compat_release("1.2.0");
        assert!(check_mandatory_update_needed(Some(&make_catalog(equal)), &installed, "0.2.47").is_none());
        let older = make_compat_release("1.1.0");
        assert!(check_mandatory_update_needed(Some(&make_catalog(older)), &installed, "0.2.47").is_none());

        // 3. Revoked version blocks launch (matching version or matching sha256)
        let mut revoked_ver = make_compat_release("1.2.0");
        revoked_ver.revoked = true;
        revoked_ver.sha256 = "different".into();
        let rev_res = check_mandatory_update_needed(Some(&make_catalog(revoked_ver)), &installed, "0.2.47");
        assert!(rev_res.is_some());
        assert!(rev_res.unwrap().1.contains("撤回"));

        let mut revoked_sha = make_compat_release("1.9.0");
        revoked_sha.revoked = true;
        revoked_sha.sha256 = installed.sha256.clone();
        assert!(check_mandatory_update_needed(Some(&make_catalog(revoked_sha)), &installed, "0.2.47").is_some());

        // 4. Incompatible newer version allows launch
        let mut incompatible = make_compat_release("2.0.0");
        incompatible.manifest.engines.min = "9.0.0".into();
        assert!(check_mandatory_update_needed(Some(&make_catalog(incompatible)), &installed, "0.2.47").is_none());

        // 5. Missing catalog allows offline launch
        assert!(check_mandatory_update_needed(None, &installed, "0.2.47").is_none());
    }
}
