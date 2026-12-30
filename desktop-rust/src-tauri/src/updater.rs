use crate::sync_util::MutexRecover;
// 作者：Lethe；创建日期：2026-12-11。
// 云舵 Rust 桌面端自动更新引擎（Windows / macOS）：
// 复用统一 Ed25519 公钥校验稳定版与抢先版的独立签名清单，
// 独立校验 SHA-512 摘要后下载安装包，支持双平台一键覆盖升级并重启；
// macOS 在只读挂载或无应用目录写入权限时自动降级为打开 DMG 手动替换。

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use ring::{
    digest::{Context, SHA512},
    signature::{UnparsedPublicKey, ED25519},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{window::ProgressBarStatus, Manager};
use tokio::io::AsyncWriteExt;

const UPDATE_PUBLIC_KEY_PEM: &str = include_str!("../../../scripts/update-public.pem");

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseFile {
    pub url: String,
    pub size: u64,
    pub sha512: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseManifest {
    #[serde(default = "stable_channel")]
    pub channel: String,
    pub schema_version: u32,
    pub platform: String,
    pub arch: String,
    pub version: String,
    pub files: Vec<ReleaseFile>,
    #[serde(default)]
    pub downloads: Vec<ReleaseFile>,
    #[serde(default)]
    pub install_mode: String,
    #[serde(default)]
    pub published_at: String,
    #[serde(default)]
    pub release_notes: String,
    #[serde(default)]
    pub release_url: String,
    #[serde(default)]
    pub releases: Vec<Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub phase: String,
    pub channel: String,
    pub current_version: String,
    pub target_version: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub speed_bps: f64,
    pub eta_seconds: Option<u64>,
    pub percent: f64,
    pub source_index: usize,
    pub source_count: usize,
    pub install_mode: String,
    pub message: String,
    pub error: String,
}

impl Default for UpdateProgress {
    fn default() -> Self {
        Self {
            phase: "idle".into(),
            channel: stable_channel(),
            current_version: String::new(),
            target_version: String::new(),
            downloaded_bytes: 0,
            total_bytes: 0,
            speed_bps: 0.0,
            eta_seconds: None,
            percent: 0.0,
            source_index: 0,
            source_count: 0,
            install_mode: String::new(),
            message: String::new(),
            error: String::new(),
        }
    }
}

const DOWNLOAD_HEADER_TIMEOUT: Duration = Duration::from_secs(15);
const DOWNLOAD_CHUNK_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone, Debug, PartialEq, Eq)]
struct ActiveDownload {
    id: u64,
    channel: String,
    generation: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ExistingDownloadAction {
    Attach,
    Restart,
}

#[derive(Default)]
pub struct UpdaterState {
    pub ready_file: Mutex<Option<(u64, ReleaseManifest, PathBuf)>>,
    pub generation: AtomicU64,
    pub progress: Mutex<UpdateProgress>,
    active_download: Mutex<Option<ActiveDownload>>,
    pub next_download_id: AtomicU64,
    pub installing: AtomicBool,
}

fn acquire_download_slot(
    state: &UpdaterState,
    channel: &str,
    generation: u64,
    replace_stale: bool,
) -> Option<u64> {
    let mut active = state.active_download.recover_lock();
    if let Some(current) = active.as_ref() {
        if !replace_stale || (current.channel == channel && current.generation == generation) {
            return None;
        }
    }
    let id = state.next_download_id.fetch_add(1, Ordering::SeqCst) + 1;
    *active = Some(ActiveDownload {
        id,
        channel: channel.to_owned(),
        generation,
    });
    Some(id)
}

fn release_download_slot(state: &UpdaterState, slot_id: u64) {
    let mut active = state.active_download.recover_lock();
    if active.as_ref().is_some_and(|item| item.id == slot_id) {
        *active = None;
    }
}

fn clear_download_slot(state: &UpdaterState) {
    *state.active_download.recover_lock() = None;
}

#[cfg(test)]
fn is_download_active(state: &UpdaterState) -> bool {
    state.active_download.recover_lock().is_some()
}

fn decide_existing_download_action(
    snapshot: &UpdateProgress,
    channel: &str,
) -> ExistingDownloadAction {
    if snapshot.channel == channel
        && matches!(
            snapshot.phase.as_str(),
            "checking" | "downloading" | "verifying" | "ready"
        )
    {
        ExistingDownloadAction::Attach
    } else {
        ExistingDownloadAction::Restart
    }
}

/// 读取当前更新进度快照，供独立更新窗口初始化与状态同步使用。
pub fn progress_snapshot(app: &tauri::AppHandle) -> UpdateProgress {
    if let Some(state) = app.try_state::<UpdaterState>() {
        let mut snap = state.progress.recover_lock().clone();
        if snap.current_version.is_empty() {
            snap.current_version = app.package_info().version.to_string();
        }
        return snap;
    }
    UpdateProgress {
        current_version: app.package_info().version.to_string(),
        ..Default::default()
    }
}

fn emit_progress(app: &tauri::AppHandle, progress: UpdateProgress) {
    if let Some(state) = app.try_state::<UpdaterState>() {
        *state.progress.recover_lock() = progress.clone();
    }
    let (tb_status, tb_progress) = match progress.phase.as_str() {
        "checking" | "verifying" | "installing" => (ProgressBarStatus::Indeterminate, None),
        "downloading" => (
            ProgressBarStatus::Normal,
            Some(progress.percent.clamp(0.0, 100.0).round() as u64),
        ),
        "error" => (
            ProgressBarStatus::Error,
            Some(progress.percent.clamp(1.0, 100.0).round() as u64),
        ),
        _ => (ProgressBarStatus::None, None),
    };
    crate::desktop::set_updater_taskbar_progress(app, tb_status, tb_progress);
    if let Some(window) = app.get_webview_window("updater") {
        if let Ok(payload) = serde_json::to_string(&progress) {
            let _ = window.eval(format!(
                "window.dispatchEvent(new CustomEvent('yunduo:update-progress', {{ detail: {payload} }}))"
            ));
        }
    }
}

/// 取消当前正在进行的后台下载任务，并重置更新进度状态。
pub fn cancel_download(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<UpdaterState>() {
        state.generation.fetch_add(1, Ordering::SeqCst);
        clear_download_slot(&state);
    }
    emit_progress(
        app,
        UpdateProgress {
            phase: "idle".into(),
            channel: crate::desktop::preferences(app).update_channel,
            current_version: app.package_info().version.to_string(),
            ..Default::default()
        },
    );
}

struct DownloadActiveGuard {
    app: tauri::AppHandle,
    slot_id: u64,
}

impl Drop for DownloadActiveGuard {
    fn drop(&mut self) {
        if let Some(state) = self.app.try_state::<UpdaterState>() {
            release_download_slot(&state, self.slot_id);
        }
    }
}

/// 在独立于 HTTP 连接的后台任务中执行多源下载与校验，立即返回初始 `checking` 快照。
/// 无论由静默下载还是手动更新窗口发起，均复用同一套状态机与槽位保护。
#[allow(clippy::too_many_arguments)]
fn spawn_download_task(
    app: tauri::AppHandle,
    origins: Vec<String>,
    data_dir: PathBuf,
    channel: String,
    generation: u64,
    slot_id: u64,
    version_hint: Option<String>,
    size_hint: Option<u64>,
    result_tx: Option<tokio::sync::oneshot::Sender<Result<Value, String>>>,
) -> UpdateProgress {
    let current_version = app.package_info().version.to_string();
    let initial = UpdateProgress {
        phase: "checking".into(),
        channel: channel.clone(),
        current_version,
        target_version: version_hint.unwrap_or_default(),
        downloaded_bytes: 0,
        total_bytes: size_hint.unwrap_or(0),
        speed_bps: 0.0,
        eta_seconds: None,
        percent: 0.0,
        source_index: 0,
        source_count: origins.len(),
        install_mode: String::new(),
        message: "正在连接更新服务并校验版本清单…".into(),
        error: String::new(),
    };
    emit_progress(&app, initial.clone());

    let bg_app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _guard = DownloadActiveGuard {
            app: bg_app.clone(),
            slot_id,
        };
        let dummy_client = crate::distribution::client();
        let mut failure = "请在连接设置中配置远程更新服务地址".to_owned();
        for origin in origins {
            if let Err(cancelled) = ensure_selection(&bg_app, &channel, generation) {
                if let Some(tx) = result_tx {
                    let _ = tx.send(Err(cancelled));
                }
                return;
            }
            match download_inner(&bg_app, &dummy_client, &origin, &data_dir, &channel, generation)
                .await
            {
                Ok(val) => {
                    if let Some(tx) = result_tx {
                        let _ = tx.send(Ok(val));
                    }
                    return;
                }
                Err(message) => failure = message,
            }
        }
        // 仅在未被取消/未切换通道时写入错误态，避免取消或切通道后闪烁报错。
        if ensure_selection(&bg_app, &channel, generation).is_ok() {
            let mut failed = progress_snapshot(&bg_app);
            failed.phase = "error".into();
            failed.speed_bps = 0.0;
            failed.eta_seconds = None;
            failed.error = failure.clone();
            failed.message = failure.clone();
            emit_progress(&bg_app, failed);
        }
        if let Some(tx) = result_tx {
            let _ = tx.send(Err(failure));
        }
    });

    initial
}

/// 在后台异步执行安装包下载与校验，立即返回初始进度快照；防止并发重复下载，并无缝接管同通道活跃下载。
pub fn start_background_download(
    app: tauri::AppHandle,
    origins: Vec<String>,
    data_dir: PathBuf,
    channel: String,
    version_hint: Option<String>,
    size_hint: Option<u64>,
) -> Result<UpdateProgress, String> {
    manifest_name(&channel)?;
    if origins.is_empty() {
        return Err("请在连接设置中配置远程更新服务地址".into());
    }
    let state = app
        .try_state::<UpdaterState>()
        .ok_or_else(|| "更新模块未初始化".to_owned())?;
    let mut generation = selection(&app, &channel)?;
    let slot_id = match acquire_download_slot(&state, &channel, generation, true) {
        Some(id) => id,
        None => {
            let current_snap = progress_snapshot(&app);
            if decide_existing_download_action(&current_snap, &channel)
                == ExistingDownloadAction::Attach
            {
                return Ok(current_snap);
            }
            // 同通道槽位正处于 idle/error 的瞬时收尾窗口，推进代次并强制接管重启。
            generation = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
            ensure_selection(&app, &channel, generation)?;
            let Some(id) = acquire_download_slot(&state, &channel, generation, true) else {
                return Ok(progress_snapshot(&app));
            };
            id
        }
    };

    Ok(spawn_download_task(
        app,
        origins,
        data_dir,
        channel,
        generation,
        slot_id,
        version_hint,
        size_hint,
        None,
    ))
}

fn stable_channel() -> String {
    "stable".into()
}

fn platform_path() -> &'static str {
    if cfg!(target_os = "macos") {
        "mac/universal"
    } else {
        "windows/x64"
    }
}

/// 根据当前可执行文件路径解析 macOS `.app` 应用包根目录。
/// 拒绝符号链接、App Translocation 随机只读路径及 `/Volumes/` 镜像挂载路径。
fn resolve_macos_app_bundle(exe_path: &Path) -> Option<PathBuf> {
    let macos_dir = exe_path.parent()?;
    if macos_dir.file_name()?.to_str()? != "MacOS" {
        return None;
    }
    let contents_dir = macos_dir.parent()?;
    if contents_dir.file_name()?.to_str()? != "Contents" {
        return None;
    }
    let app_bundle = contents_dir.parent()?;
    let app_name = app_bundle.file_name()?.to_str()?;
    if !app_name.ends_with(".app") || app_name == ".app" {
        return None;
    }
    let normalized = app_bundle.to_string_lossy();
    if normalized.contains("/AppTranslocation/") || normalized.starts_with("/Volumes/") {
        return None;
    }
    Some(app_bundle.to_path_buf())
}

/// 通过创建并立即删除探针文件，实测目录是否对当前用户可写。
fn dir_is_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".opsdeck-write-probe-{}", uuid::Uuid::new_v4()));
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
    {
        Ok(file) => {
            drop(file);
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

/// 检查 macOS 应用包及其所在目录是否具备原地原子替换所需的写入权限。
#[allow(dead_code)]
fn can_auto_replace_macos_app(app_bundle: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(app_bundle) else {
        return false;
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return false;
    }
    let Some(parent) = app_bundle.parent() else {
        return false;
    };
    let contents = app_bundle.join("Contents");
    if !contents.is_dir() {
        return false;
    }
    dir_is_writable(parent) && dir_is_writable(&contents)
}

/// 返回当前运行中的 macOS `.app` 根目录（仅在确认可原地自动覆盖时返回 `Some`）。
fn macos_auto_update_target() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let exe = std::env::current_exe().ok()?;
        let app_bundle = resolve_macos_app_bundle(&exe)?;
        if can_auto_replace_macos_app(&app_bundle) {
            return Some(app_bundle);
        }
    }
    None
}

fn effective_install_mode(manifest: &ReleaseManifest) -> String {
    if cfg!(target_os = "macos") {
        if macos_auto_update_target().is_some() {
            "auto".into()
        } else {
            "manual".into()
        }
    } else {
        manifest.install_mode.clone()
    }
}

fn update_file(manifest: &ReleaseManifest) -> Result<&ReleaseFile, String> {
    if cfg!(target_os = "macos") {
        if macos_auto_update_target().is_some() {
            manifest
                .files
                .first()
                .ok_or_else(|| "更新清单缺少 Mac 应用压缩包".to_owned())
        } else {
            manifest
                .downloads
                .first()
                .ok_or_else(|| "当前应用目录无写入权限，且清单未提供手动安装包".to_owned())
        }
    } else {
        manifest
            .files
            .first()
            .ok_or_else(|| "更新清单缺少安装包描述".to_owned())
    }
}

fn channel_manifest(raw: &[u8], channel: &str) -> Result<ReleaseManifest, String> {
    let manifest = verify_manifest(raw)?;
    if manifest.channel != channel {
        return Err("更新清单通道不匹配".into());
    }
    Ok(manifest)
}

fn manifest_name(channel: &str) -> Result<&'static str, String> {
    match channel {
        "stable" => Ok("release.json"),
        "beta" => Ok("release-beta.json"),
        _ => Err("更新通道无效".into()),
    }
}

pub fn invalidate(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<UpdaterState>() {
        state.generation.fetch_add(1, Ordering::SeqCst);
        *state.ready_file.recover_lock() = None;
        clear_download_slot(&state);
    }
    emit_progress(
        app,
        UpdateProgress {
            phase: "idle".into(),
            channel: crate::desktop::preferences(app).update_channel,
            current_version: app.package_info().version.to_string(),
            ..Default::default()
        },
    );
}

fn selection(app: &tauri::AppHandle, channel: &str) -> Result<u64, String> {
    manifest_name(channel)?;
    let generation = app
        .state::<UpdaterState>()
        .generation
        .load(Ordering::SeqCst);
    ensure_selection(app, channel, generation)?;
    Ok(generation)
}

fn ensure_selection(app: &tauri::AppHandle, channel: &str, generation: u64) -> Result<(), String> {
    if crate::desktop::preferences(app).update_channel != channel
        || app
            .state::<UpdaterState>()
            .generation
            .load(Ordering::SeqCst)
            != generation
    {
        return Err("更新通道已切换，请重新检查更新".into());
    }
    Ok(())
}

pub fn init(app: &tauri::AppHandle) {
    app.manage(UpdaterState::default());
}

fn parse_ver(v: &str) -> Option<(u64, u64, u64)> {
    let mut parts = v.trim().split('.');
    let a = parts.next()?.parse().ok()?;
    let b = parts.next()?.parse().ok()?;
    let c = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((a, b, c))
}

fn compare_ver(a: &str, b: &str) -> Result<i32, String> {
    let pa = parse_ver(a).ok_or_else(|| "更新版本格式无效".to_owned())?;
    let pb = parse_ver(b).ok_or_else(|| "更新版本格式无效".to_owned())?;
    Ok(if pa < pb {
        -1
    } else if pa > pb {
        1
    } else {
        0
    })
}

pub fn verify_manifest(raw: &[u8]) -> Result<ReleaseManifest, String> {
    verify_manifest_for_platform(
        raw,
        cfg!(target_os = "macos"),
        macos_auto_update_target().is_some(),
    )
}

fn verify_manifest_for_platform(
    raw: &[u8],
    is_macos: bool,
    allow_macos_auto: bool,
) -> Result<ReleaseManifest, String> {
    let env: Value = serde_json::from_slice(raw).map_err(|_| "更新清单格式无效".to_owned())?;
    let payload_b64 = env
        .get("payload")
        .and_then(Value::as_str)
        .ok_or_else(|| "更新清单缺少签名载荷".to_owned())?;
    let sig_b64 = env
        .get("signature")
        .and_then(Value::as_str)
        .ok_or_else(|| "更新清单缺少签名".to_owned())?;
    if payload_b64.len() > 65536 {
        return Err("更新清单过大".into());
    }
    let payload_bytes = BASE64
        .decode(payload_b64)
        .map_err(|_| "更新载荷解码失败".to_owned())?;
    let sig_bytes = BASE64
        .decode(sig_b64)
        .map_err(|_| "更新签名解码失败".to_owned())?;
    let spki = BASE64
        .decode(
            UPDATE_PUBLIC_KEY_PEM
                .lines()
                .filter(|line| !line.starts_with("-----"))
                .collect::<String>(),
        )
        .map_err(|_| "更新公钥无效".to_owned())?;
    if spki.len() < 32 {
        return Err("更新公钥长度无效".into());
    }
    UnparsedPublicKey::new(&ED25519, &spki[spki.len() - 32..])
        .verify(&payload_bytes, &sig_bytes)
        .map_err(|_| "更新清单 Ed25519 签名验证失败".to_owned())?;

    let manifest: ReleaseManifest =
        serde_json::from_slice(&payload_bytes).map_err(|_| "更新清单内容无效".to_owned())?;
    if manifest.schema_version != 1
        || !["stable", "beta"].contains(&manifest.channel.as_str())
        || manifest.platform != if is_macos { "mac" } else { "windows" }
        || manifest.arch != if is_macos { "universal" } else { "x64" }
        || manifest.files.len() != 1
    {
        return Err("更新清单平台不匹配".into());
    }
    let _ = compare_ver(&manifest.version, "0.0.0")?;
    if is_macos {
        if !["", "manual", "auto"].contains(&manifest.install_mode.as_str()) {
            return Err("Mac 安装描述无效".into());
        }
        let zip = &manifest.files[0];
        if zip.url != format!("OpsDeck-{}-mac-universal.zip", manifest.version)
            || zip.size == 0
            || BASE64.decode(&zip.sha512).map_or(true, |b| b.len() != 64)
        {
            return Err("Mac 应用包描述无效".into());
        }
        if !manifest.downloads.is_empty() {
            if manifest.downloads.len() != 1 {
                return Err("Mac 安装包列表无效".into());
            }
            let dmg = &manifest.downloads[0];
            if dmg.url != format!("OpsDeck-{}-mac-universal.dmg", manifest.version)
                || dmg.size == 0
                || BASE64.decode(&dmg.sha512).map_or(true, |b| b.len() != 64)
            {
                return Err("更新安装包描述无效".into());
            }
        } else if !allow_macos_auto {
            return Err("Mac 安装描述无效".into());
        }
    } else {
        let file = &manifest.files[0];
        let expected_name_legacy = format!("OpsDeck-{}-win-x64.exe", manifest.version);
        let expected_name_yunduo = format!("YunDuo-{}-win-x64.exe", manifest.version);
        let sha_bytes = BASE64
            .decode(&file.sha512)
            .map_err(|_| "更新摘要编码无效".to_owned())?;
        let valid_name = file.url == expected_name_legacy || file.url == expected_name_yunduo;
        if !valid_name || file.size == 0 || sha_bytes.len() != 64 {
            return Err("更新安装包描述无效".into());
        }
    }
    Ok(manifest)
}

pub async fn check(
    app: &tauri::AppHandle,
    _client: &reqwest::Client,
    origin: &str,
    channel: &str,
) -> Result<Value, String> {
    let generation = selection(app, channel)?;
    let current = app.package_info().version.to_string();
    let client = crate::distribution::client();
    let url = format!(
        "{}/desktop-updates/{}/{}",
        origin.trim_end_matches('/'),
        platform_path(),
        manifest_name(channel)?
    );
    let resp = client
        .get(&url)
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .map_err(|_| "更新服务暂时不可用，请稍后重试".to_owned())?;
    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        ensure_selection(app, channel, generation)?;
        return Err("此来源当前所选通道尚未发布安装包".into());
    }
    if !resp.status().is_success() {
        return Err(format!("更新服务返回 HTTP {}", resp.status().as_u16()));
    }
    let bytes = crate::distribution::read_response(resp, 100000).await?;
    let manifest = channel_manifest(&bytes, channel)?;
    ensure_selection(app, channel, generation)?;
    let has_update = compare_ver(&manifest.version, &current)? > 0;
    let install_mode = effective_install_mode(&manifest);
    let is_manual = install_mode == "manual";
    let expected_file = update_file(&manifest)?;
    let ready = app
        .try_state::<UpdaterState>()
        .and_then(|s| s.ready_file.recover_lock().clone())
        .map(|(g, m, p)| {
            g == generation
                && m.channel == channel
                && m.version == manifest.version
                && update_file(&m).ok().map(|f| f.sha512.as_str())
                    == Some(expected_file.sha512.as_str())
                && p.is_file()
        })
        .unwrap_or(false);
    if has_update {
        if ready {
            crate::desktop::notify_update_downloaded(app, channel, &manifest.version, is_manual);
        } else {
            crate::desktop::notify_update_available(
                app,
                channel,
                &manifest.version,
                &current,
                is_manual,
            );
        }
    }
    let message = if is_manual && has_update && ready {
        format!(
            "新版 v{} 已下载并校验，请打开安装包手动安装",
            manifest.version
        )
    } else if !has_update {
        format!("当前已是最新版本（v{current}）")
    } else if ready {
        format!(
            "新版 v{} 已下载并校验完成，可立即重启更新",
            manifest.version
        )
    } else if is_manual {
        format!("发现新版本 v{}，可点击下载安装包手动替换", manifest.version)
    } else {
        format!("发现新版本 v{}，可点击下载并升级", manifest.version)
    };
    Ok(json!({
        "channel": channel,
        "current": current,
        "hasUpdate": has_update,
        "mandatory": has_update,
        "ready": ready,
        "version": manifest.version,
        "publishedAt": manifest.published_at,
        "notes": manifest.release_notes,
        "releaseUrl": manifest.release_url,
        "releases": manifest.releases,
        "size": expected_file.size,
        "installMode": install_mode,
        "message": message
    }))
}

/// 供静默下载 HTTP 接口调用：实际下载在独立后台任务中运行，
/// 即便主窗口被独立更新窗口销毁导致连接断开，下载仍会继续推进进度并落入终态。
pub async fn download_origins(
    app: tauri::AppHandle,
    origins: Vec<String>,
    data_dir: PathBuf,
    channel: String,
) -> Result<Value, String> {
    manifest_name(&channel)?;
    if origins.is_empty() {
        return Err("请在连接设置中配置远程更新服务地址".into());
    }
    let state = app
        .try_state::<UpdaterState>()
        .ok_or_else(|| "更新模块未初始化".to_owned())?;
    let generation = selection(&app, &channel)?;
    let Some(slot_id) = acquire_download_slot(&state, &channel, generation, true) else {
        return Err("已有更新下载任务正在进行中，请稍候".into());
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    spawn_download_task(
        app,
        origins,
        data_dir,
        channel,
        generation,
        slot_id,
        None,
        None,
        Some(tx),
    );
    rx.await.map_err(|_| "更新下载任务意外中断".to_owned())?
}

async fn download_inner(
    app: &tauri::AppHandle,
    _client: &reqwest::Client,
    origin: &str,
    data_dir: &Path,
    channel: &str,
    generation: u64,
) -> Result<Value, String> {
    ensure_selection(app, channel, generation)?;
    let current = app.package_info().version.to_string();
    let client = crate::distribution::client();
    let meta_url = format!(
        "{}/desktop-updates/{}/{}",
        origin.trim_end_matches('/'),
        platform_path(),
        manifest_name(channel)?
    );
    let meta_resp = client
        .get(&meta_url)
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .map_err(|_| "无法连接更新服务".to_owned())?;
    if !meta_resp.status().is_success() {
        return Err("更新清单读取失败".into());
    }
    let meta_bytes = crate::distribution::read_response(meta_resp, 100000).await?;
    let manifest = channel_manifest(&meta_bytes, channel)?;
    ensure_selection(app, channel, generation)?;
    if compare_ver(&manifest.version, &current)? <= 0 {
        emit_progress(
            app,
            UpdateProgress {
                phase: "idle".into(),
                channel: channel.to_owned(),
                current_version: current.clone(),
                target_version: manifest.version.clone(),
                message: "当前已是最新版本，无需下载".into(),
                ..Default::default()
            },
        );
        return Ok(json!({
            "channel": channel,
            "current": current,
            "hasUpdate": false,
            "ready": false,
            "message": "当前已是最新版本，无需下载"
        }));
    }

    let _ = data_dir;
    let install_mode = effective_install_mode(&manifest);
    let is_manual = install_mode == "manual";
    let file = update_file(&manifest)?;
    let updates_dir = crate::desktop::updates_dir(app).join(channel);
    fs::create_dir_all(&updates_dir).map_err(|_| "无法创建更新缓存目录".to_owned())?;
    let dest = updates_dir.join(&file.url);

    emit_progress(
        app,
        UpdateProgress {
            phase: "verifying".into(),
            channel: channel.to_owned(),
            current_version: current.clone(),
            target_version: manifest.version.clone(),
            downloaded_bytes: 0,
            total_bytes: file.size,
            speed_bps: 0.0,
            eta_seconds: None,
            percent: 0.0,
            source_index: 0,
            source_count: 0,
            install_mode: install_mode.clone(),
            message: "正在检查本地缓存安装包…".into(),
            error: String::new(),
        },
    );

    // 固定缓冲区校验已有安装包，不将整个文件载入内存。
    let cached_path = dest.clone();
    let cached_file = file.clone();
    let already_valid =
        tauri::async_runtime::spawn_blocking(move || verify_file(&cached_path, &cached_file))
            .await
            .unwrap_or(false);

    if !already_valid {
        emit_progress(
            app,
            UpdateProgress {
                phase: "checking".into(),
                channel: channel.to_owned(),
                current_version: current.clone(),
                target_version: manifest.version.clone(),
                downloaded_bytes: 0,
                total_bytes: file.size,
                speed_bps: 0.0,
                eta_seconds: None,
                percent: 0.0,
                source_index: 0,
                source_count: 0,
                install_mode: install_mode.clone(),
                message: "正在解析高速下载线路…".into(),
                error: String::new(),
            },
        );
        let logical_path = format!(
            "/desktop-updates/{}/versions/{}/{}",
            platform_path(),
            manifest.version,
            file.url
        );
        let candidates = crate::distribution::urls(&client, origin, &logical_path).await;
        let total_candidates = candidates.len();
        let mut failure = "安装包下载失败".to_owned();
        let mut success = false;
        for (idx, address) in candidates.iter().enumerate() {
            ensure_selection(app, channel, generation)?;
            emit_progress(
                app,
                UpdateProgress {
                    phase: "downloading".into(),
                    channel: channel.to_owned(),
                    current_version: current.clone(),
                    target_version: manifest.version.clone(),
                    downloaded_bytes: 0,
                    total_bytes: file.size,
                    speed_bps: 0.0,
                    eta_seconds: None,
                    percent: 0.0,
                    source_index: idx + 1,
                    source_count: total_candidates,
                    install_mode: install_mode.clone(),
                    message: if idx == 0 {
                        "正在连接高速下载线路…".into()
                    } else {
                        format!(
                            "当前线路不可用，正在自动切换备用线路（{}/{}）…",
                            idx + 1,
                            total_candidates
                        )
                    },
                    error: String::new(),
                },
            );
            match download_candidate(
                app,
                &client,
                address,
                &updates_dir,
                &dest,
                file,
                channel,
                generation,
                &current,
                &manifest.version,
                &install_mode,
                idx + 1,
                total_candidates,
            )
            .await
            {
                Ok(()) => {
                    success = true;
                    break;
                }
                Err(message) => failure = message,
            }
        }
        if !success {
            return Err(failure);
        }
    }

    ensure_selection(app, channel, generation)?;
    // 只清理当前通道更早版本的安装包缓存。
    if let Ok(entries) = fs::read_dir(&updates_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p != dest
                && p.is_file()
                && p.extension()
                    .is_some_and(|ext| ext == "exe" || ext == "dmg" || ext == "zip")
            {
                let _ = fs::remove_file(p);
            }
        }
    }

    if let Some(state) = app.try_state::<UpdaterState>() {
        *state.ready_file.recover_lock() = Some((generation, manifest.clone(), dest));
    }
    crate::desktop::log(
        app,
        &format!("已下载并校验新版安装包 v{}", manifest.version),
    );

    let ready_message = if is_manual {
        format!(
            "新版 v{} 已校验完成，请打开安装包并手动替换应用",
            manifest.version
        )
    } else {
        format!(
            "新版 v{} 已下载并校验完成，点击“立即重启更新”即可安装",
            manifest.version
        )
    };
    emit_progress(
        app,
        UpdateProgress {
            phase: "ready".into(),
            channel: channel.to_owned(),
            current_version: current.clone(),
            target_version: manifest.version.clone(),
            downloaded_bytes: file.size,
            total_bytes: file.size,
            speed_bps: 0.0,
            eta_seconds: Some(0),
            percent: 100.0,
            source_index: 0,
            source_count: 0,
            install_mode: install_mode.clone(),
            message: ready_message.clone(),
            error: String::new(),
        },
    );
    crate::desktop::notify_update_downloaded(app, channel, &manifest.version, is_manual);

    Ok(json!({
        "channel": channel,
        "current": current,
        "hasUpdate": true,
        "ready": true,
        "version": manifest.version,
        "publishedAt": manifest.published_at,
        "notes": manifest.release_notes,
        "releaseUrl": manifest.release_url,
        "releases": manifest.releases,
        "size": file.size,
        "installMode": install_mode,
        "message": ready_message
    }))
}

pub fn install(app: &tauri::AppHandle, channel: &str) -> Result<Value, String> {
    let Some(state) = app.try_state::<UpdaterState>() else {
        return Err("更新模块未初始化".into());
    };
    if state.installing.swap(true, Ordering::SeqCst) {
        return Err("安装更新正在进行，请勿重复操作".into());
    }
    let result = install_inner(app, channel);
    match &result {
        Err(message) => {
            state.installing.store(false, Ordering::SeqCst);
            let mut failed = progress_snapshot(app);
            failed.phase = "error".into();
            failed.error = message.clone();
            failed.message = message.clone();
            emit_progress(app, failed);
            crate::desktop::log(app, &format!("安装更新失败：{message}"));
        }
        Ok(value) if value.get("manual").and_then(Value::as_bool) == Some(true) => {
            state.installing.store(false, Ordering::SeqCst);
        }
        Ok(_) => {}
    }
    result
}

fn install_inner(app: &tauri::AppHandle, channel: &str) -> Result<Value, String> {
    let generation = selection(app, channel)?;
    let Some(state) = app.try_state::<UpdaterState>() else {
        return Err("更新模块未初始化".into());
    };
    let pair = state
        .ready_file
        .recover_lock()
        .clone()
        .ok_or_else(|| "尚未下载待安装的新版本".to_owned())?;
    let (ready_generation, manifest, path) = pair;
    if ready_generation != generation || manifest.channel != channel {
        return Err("待安装版本不属于当前通道，请重新下载".into());
    }
    let file = update_file(&manifest)?;
    if !verify_file(&path, file) {
        return Err("安装包二次校验失败，请重新下载".into());
    }
    ensure_selection(app, channel, generation)?;
    let install_mode = effective_install_mode(&manifest);
    let mut installing = progress_snapshot(app);
    installing.phase = "installing".into();
    installing.channel = channel.to_owned();
    installing.target_version = manifest.version.clone();
    installing.install_mode = install_mode;
    installing.percent = 100.0;
    installing.speed_bps = 0.0;
    installing.eta_seconds = Some(0);
    installing.message = "正在启动安装程序并重启客户端…".into();
    installing.error.clear();
    emit_progress(app, installing);
    #[cfg(target_os = "windows")]
    {
        let executable = std::env::current_exe().map_err(|_| "无法定位当前客户端安装目录")?;
        start_windows_update(&path, &executable, &manifest)?;
        let current = app.package_info().version.to_string();
        crate::desktop::record_pending_update_notice(
            app,
            &current,
            &manifest.version,
            &manifest.published_at,
            &manifest.release_notes,
            &manifest.release_url,
            &manifest.releases,
        );
        // 交接进程已就绪，旧客户端退出后才会启动安装器，避免进程树清理误杀安装器。
        crate::desktop::log(
            app,
            &format!("启动静默覆盖安装升级到 v{}", manifest.version),
        );
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(500)).await;
            handle.exit(0);
        });
        return Ok(
            json!({ "ok": true, "message": "正在关闭当前客户端并静默覆盖升级，完成后将自动启动新版…" }),
        );
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(target_app) = macos_auto_update_target() {
            if path.extension().and_then(|e| e.to_str()) == Some("zip") {
                return install_macos_app_bundle(app, &manifest, &path, &target_app);
            }
        }
        if path.extension().and_then(|e| e.to_str()) == Some("zip") {
            return Err("当前应用目录暂无写入权限，请重新检查更新并下载安装包手动替换".into());
        }
        Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|_| "无法打开 Mac 安装包")?;
        return Ok(
            json!({"ok":true,"manual":true,"message":"安装包已打开，请退出云舵后将新版拖入应用程序目录"}),
        );
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = path;
        Err("当前平台不支持自动静默安装".into())
    }
}

#[cfg(target_os = "windows")]
fn start_windows_update(
    installer: &Path,
    executable: &Path,
    manifest: &ReleaseManifest,
) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let install_directory = executable.parent().ok_or("当前客户端安装目录无效")?;
    let cache = installer.parent().ok_or("安装包缓存目录无效")?;
    let id = uuid::Uuid::new_v4().simple().to_string();
    let script = cache.join(format!("install-{id}.ps1"));
    let config = cache.join(format!("install-{id}.json"));
    let ready = cache.join(format!("install-{id}.ready"));
    let file = update_file(manifest)?;
    let body = json!({
        "processId": std::process::id(),
        "installerPath": installer,
        "installDirectory": install_directory,
        "executablePath": executable,
        "targetVersion": manifest.version,
        "size": file.size,
        "sha512": file.sha512,
        "readyPath": ready,
        "logPath": cache.join("windows-update.log")
    });
    let result = (|| {
        fs::write(&script, include_str!("windows-update.ps1"))
            .map_err(|_| "无法写入更新交接脚本")?;
        fs::write(
            &config,
            serde_json::to_vec(&body).map_err(|_| "无法编码更新配置")?,
        )
        .map_err(|_| "无法写入更新配置")?;
        let powershell = PathBuf::from(std::env::var_os("SystemRoot").ok_or("无法定位系统目录")?)
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let mut child = Command::new(powershell)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Hidden",
                "-File",
            ])
            .arg(&script)
            .arg("-ConfigPath")
            .arg(&config)
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|err| format!("无法启动更新交接进程：{err}"))?;
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(8) {
            if ready.is_file() {
                return Ok(());
            }
            if child
                .try_wait()
                .map_err(|_| "无法检查更新交接进程")?
                .is_some()
            {
                return Err("更新交接进程提前退出，请查看更新目录中的 windows-update.log".into());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = child.kill();
        let _ = child.wait();
        Err("更新交接进程未就绪，请重试".into())
    })();
    if result.is_err() {
        for path in [&script, &config, &ready] {
            let _ = fs::remove_file(path);
        }
    }
    result
}

/// 在解压暂存目录中查找唯一一个顶层 `.app` 应用包（忽略 `__MACOSX` 等系统辅助目录）。
fn find_single_app_bundle(staging_dir: &Path) -> Result<PathBuf, String> {
    let entries = fs::read_dir(staging_dir).map_err(|_| "无法读取解压后的更新包目录".to_owned())?;
    let mut apps = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if name_str == "__MACOSX" {
            continue;
        }
        if name_str.ends_with(".app") && name_str != ".app" {
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.is_dir() && !meta.file_type().is_symlink() {
                apps.push(path);
            }
        }
    }
    if apps.len() != 1 {
        return Err("更新压缩包内未找到唯一的 Mac 应用包".into());
    }
    Ok(apps.remove(0))
}

/// 校验解压后的 macOS `.app` 结构完整，防止损坏包覆盖现有可用程序。
fn validate_extracted_macos_app(app_bundle: &Path) -> Result<(), String> {
    for rel in ["Contents/MacOS/yunduo", "Contents/Resources/autoship-engine"] {
        let target = app_bundle.join(rel);
        let meta = fs::symlink_metadata(&target)
            .map_err(|_| format!("新版 Mac 应用包缺少核心文件：{}", rel))?;
        if !meta.is_file() || meta.file_type().is_symlink() {
            return Err(format!("新版 Mac 应用包核心文件无效：{}", rel));
        }
    }
    Ok(())
}

/// 临时目录清理守卫：解压校验或拉起替换脚本失败时自动清理，移交给后台脚本后调用 disarm 解除。
#[allow(dead_code)]
struct StagingDirGuard {
    path: Option<PathBuf>,
}

#[allow(dead_code)]
impl StagingDirGuard {
    fn new(path: PathBuf) -> Self {
        Self { path: Some(path) }
    }
    fn disarm(&mut self) {
        self.path = None;
    }
}

impl Drop for StagingDirGuard {
    fn drop(&mut self) {
        if let Some(dir) = self.path.take() {
            let _ = fs::remove_dir_all(dir);
        }
    }
}

/// macOS 后台原子替换脚本：所有路径通过位置参数传入，避免路径含空格或特殊字符引发注入。
#[cfg(target_os = "macos")]
const MACOS_REPLACE_SCRIPT: &str = r#"
trap '' HUP
pid="$1"
target="$2"
staged="$3"
staging="$4"
backup="${target}.opsdeck-backup-${pid}"

i=0
while [ "$i" -lt 200 ]; do
  if ! kill -0 "$pid" 2>/dev/null; then
    break
  fi
  sleep 0.1
  i=$((i + 1))
done
if kill -0 "$pid" 2>/dev/null; then
  rm -rf "$staging"
  exit 1
fi
sleep 0.3

rm -rf "$backup"
if mv "$target" "$backup"; then
  if mv "$staged" "$target"; then
    rm -rf "$backup" "$staging"
    open -n "$target" >/dev/null 2>&1 || open "$target" >/dev/null 2>&1
    exit 0
  else
    mv "$backup" "$target" >/dev/null 2>&1
    rm -rf "$staging"
    open -n "$target" >/dev/null 2>&1 || open "$target" >/dev/null 2>&1
    exit 1
  fi
else
  rm -rf "$staging"
  exit 1
fi
"#;

#[cfg(target_os = "macos")]
fn install_macos_app_bundle(
    app: &tauri::AppHandle,
    manifest: &ReleaseManifest,
    zip_path: &Path,
    target_app: &Path,
) -> Result<Value, String> {
    use std::process::Stdio;
    let parent = target_app
        .parent()
        .ok_or_else(|| "无法定位当前 Mac 应用所在目录".to_owned())?;
    let staging_dir = parent.join(format!(".opsdeck-update-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&staging_dir)
        .map_err(|_| "无法在应用程序目录创建临时更新目录".to_owned())?;
    let mut staging_guard = StagingDirGuard::new(staging_dir.clone());

    // 使用 macOS 系统自带 ditto 解压，完整保留权限、符号链接和资源分支。
    let extract_status = Command::new("/usr/bin/ditto")
        .args(["-x", "-k"])
        .arg(zip_path)
        .arg(&staging_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| "无法调用系统解压工具 ditto".to_owned())?;
    if !extract_status.success() {
        return Err("解压 Mac 更新压缩包失败，请重试".into());
    }

    let staged_app = find_single_app_bundle(&staging_dir)?;
    validate_extracted_macos_app(&staged_app)?;

    // 防御性清理可能存在的隔离属性，避免自动重启后触发不必要的二次拦截。
    let _ = Command::new("/usr/bin/xattr")
        .args(["-dr", "com.apple.quarantine"])
        .arg(&staged_app)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();

    let current = app.package_info().version.to_string();
    crate::desktop::record_pending_update_notice(
        app,
        &current,
        &manifest.version,
        &manifest.published_at,
        &manifest.release_notes,
        &manifest.release_url,
        &manifest.releases,
    );

    let pid = std::process::id().to_string();
    Command::new("/bin/sh")
        .arg("-c")
        .arg(MACOS_REPLACE_SCRIPT)
        .arg("opsdeck-macos-updater")
        .arg(&pid)
        .arg(target_app)
        .arg(&staged_app)
        .arg(&staging_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "无法启动 Mac 自动替换升级进程".to_owned())?;

    // 后台脚本已接管暂存目录的移动与清理，解除本地守卫。
    staging_guard.disarm();

    crate::desktop::log(
        app,
        &format!(
            "启动 macOS 自动覆盖升级到 v{}（目标：{}）",
            manifest.version,
            target_app.display()
        ),
    );
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        crate::gateway::shutdown_local_engine(&handle);
        handle.exit(0);
    });
    Ok(json!({
        "ok": true,
        "message": "正在关闭当前客户端并自动覆盖升级，完成后将自动启动新版…"
    }))
}

// 每条线路独立下载并验签摘要，失败清理暂存后才切换下一线路；下载过程按固定节流周期上报速率与进度。
#[allow(clippy::too_many_arguments)]
async fn download_candidate(
    app: &tauri::AppHandle,
    client: &reqwest::Client,
    address: &str,
    directory: &Path,
    destination: &Path,
    file: &ReleaseFile,
    channel: &str,
    generation: u64,
    current_version: &str,
    target_version: &str,
    install_mode: &str,
    source_index: usize,
    source_count: usize,
) -> Result<(), String> {
    let mut response = send_download_request(client, address, DOWNLOAD_HEADER_TIMEOUT).await?;
    if !response.status().is_success() || response.content_length().is_some_and(|n| n > file.size) {
        return Err("安装包不可用或大小异常".into());
    }
    let temp =
        TemporaryDownload(directory.join(format!("{}.{}.tmp", file.url, uuid::Uuid::new_v4())));
    let mut output = tokio::fs::File::create(&temp.0)
        .await
        .map_err(|_| "创建安装包暂存失败")?;
    let mut hash = Context::new(&SHA512);
    let mut size = 0_u64;
    let started_at = Instant::now();
    let mut last_tick = started_at;
    let mut last_bytes = 0_u64;
    let mut smooth_speed = 0.0_f64;

    while let Some(chunk) = read_download_chunk(&mut response, DOWNLOAD_CHUNK_TIMEOUT).await? {
        ensure_selection(app, channel, generation)?;
        size = size
            .checked_add(chunk.len() as u64)
            .ok_or("安装包大小溢出")?;
        if size > file.size {
            return Err("安装包超过签名声明大小".into());
        }
        hash.update(&chunk);
        output
            .write_all(&chunk)
            .await
            .map_err(|_| "保存安装包失败")?;

        let now = Instant::now();
        let elapsed = now.duration_since(last_tick);
        if elapsed >= Duration::from_millis(180) || size == file.size {
            let delta_bytes = size.saturating_sub(last_bytes) as f64;
            let secs = elapsed.as_secs_f64();
            if secs > 0.001 {
                let instant_speed = delta_bytes / secs;
                smooth_speed = if smooth_speed <= 0.0 {
                    instant_speed
                } else {
                    smooth_speed * 0.65 + instant_speed * 0.35
                };
            }
            last_tick = now;
            last_bytes = size;

            let percent = if file.size > 0 {
                (size as f64 / file.size as f64 * 100.0).min(100.0)
            } else {
                0.0
            };
            let eta_seconds = if smooth_speed > 1.0 && file.size > size {
                Some(((file.size - size) as f64 / smooth_speed).ceil() as u64)
            } else {
                None
            };
            emit_progress(
                app,
                UpdateProgress {
                    phase: "downloading".into(),
                    channel: channel.to_owned(),
                    current_version: current_version.to_owned(),
                    target_version: target_version.to_owned(),
                    downloaded_bytes: size,
                    total_bytes: file.size,
                    speed_bps: smooth_speed,
                    eta_seconds,
                    percent,
                    source_index,
                    source_count,
                    install_mode: install_mode.to_owned(),
                    message: "正在下载新版本安装包…".into(),
                    error: String::new(),
                },
            );
        }
    }

    emit_progress(
        app,
        UpdateProgress {
            phase: "verifying".into(),
            channel: channel.to_owned(),
            current_version: current_version.to_owned(),
            target_version: target_version.to_owned(),
            downloaded_bytes: size,
            total_bytes: file.size,
            speed_bps: 0.0,
            eta_seconds: None,
            percent: 100.0,
            source_index,
            source_count,
            install_mode: install_mode.to_owned(),
            message: "下载完成，正在校验文件完整性与 SHA-512 摘要…".into(),
            error: String::new(),
        },
    );

    if size != file.size || BASE64.encode(hash.finish().as_ref()) != file.sha512 {
        return Err("安装包摘要不符，已拒绝此线路".into());
    }
    output.flush().await.map_err(|_| "刷新安装包失败")?;
    output.sync_all().await.map_err(|_| "同步安装包失败")?;
    drop(output);
    ensure_selection(app, channel, generation)?;
    tokio::fs::rename(&temp.0, destination)
        .await
        .map_err(|_| "提交安装包失败")?;
    Ok(())
}

// 单独控制首包与分片超时，不设总时长硬上限：慢源能快速切换备用线路，慢网速大包也不会被误中断。
async fn send_download_request(
    client: &reqwest::Client,
    address: &str,
    header_timeout: Duration,
) -> Result<reqwest::Response, String> {
    tokio::time::timeout(header_timeout, client.get(address).send())
        .await
        .map_err(|_| "安装包下载连接超时".to_owned())?
        .map_err(|_| "安装包下载失败".to_owned())
}

async fn read_download_chunk(
    response: &mut reqwest::Response,
    chunk_timeout: Duration,
) -> Result<Option<Vec<u8>>, String> {
    let chunk = tokio::time::timeout(chunk_timeout, response.chunk())
        .await
        .map_err(|_| "安装包下载响应超时".to_owned())?
        .map_err(|_| "安装包下载中断".to_owned())?;
    Ok(chunk.map(|bytes| bytes.to_vec()))
}

// 临时下载即使取消或失败也清理；成功重命名后原路径已不存在。
struct TemporaryDownload(PathBuf);
impl Drop for TemporaryDownload {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
fn verify_file(path: &Path, expected: &ReleaseFile) -> bool {
    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    if file
        .metadata()
        .map(|meta| meta.len() != expected.size)
        .unwrap_or(true)
    {
        return false;
    }
    let mut buffer = [0_u8; 65536];
    let mut hash = Context::new(&SHA512);
    let mut size = 0_u64;
    loop {
        match file.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                size += count as u64;
                if size > expected.size {
                    return false;
                }
                hash.update(&buffer[..count]);
            }
            Err(_) => return false,
        }
    }
    size == expected.size && BASE64.encode(hash.finish().as_ref()) == expected.sha512
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_standard_macos_app_bundle_and_rejects_readonly_mounts() {
        let normal = Path::new("/Applications/云舵.app/Contents/MacOS/yunduo");
        assert_eq!(
            resolve_macos_app_bundle(normal),
            Some(PathBuf::from("/Applications/云舵.app"))
        );

        let user_app = Path::new("/Users/alice/Applications/OpsDeck.app/Contents/MacOS/yunduo");
        assert_eq!(
            resolve_macos_app_bundle(user_app),
            Some(PathBuf::from("/Users/alice/Applications/OpsDeck.app"))
        );

        let dmg_mount = Path::new("/Volumes/OpsDeck/云舵.app/Contents/MacOS/yunduo");
        assert_eq!(resolve_macos_app_bundle(dmg_mount), None);

        let translocated = Path::new(
            "/private/var/folders/xx/yy/T/AppTranslocation/12345/d/云舵.app/Contents/MacOS/yunduo",
        );
        assert_eq!(resolve_macos_app_bundle(translocated), None);

        let non_bundle = Path::new("/usr/local/bin/yunduo");
        assert_eq!(resolve_macos_app_bundle(non_bundle), None);
    }

    #[test]
    fn finds_and_validates_single_extracted_macos_app_bundle() {
        let base = std::env::temp_dir().join(format!("opsdeck-updater-test-{}", uuid::Uuid::new_v4()));
        let app = base.join("云舵.app");
        let macos = app.join("Contents").join("MacOS");
        let resources = app.join("Contents").join("Resources");
        fs::create_dir_all(&macos).unwrap();
        fs::create_dir_all(&resources).unwrap();
        fs::create_dir_all(base.join("__MACOSX")).unwrap();
        fs::write(macos.join("yunduo"), b"stub-bin").unwrap();
        fs::write(resources.join("autoship-engine"), b"stub-engine").unwrap();

        let found = find_single_app_bundle(&base).expect("应找到唯一 .app 目录");
        assert_eq!(found, app);
        validate_extracted_macos_app(&found).expect("完整 .app 结构应校验通过");
        assert!(can_auto_replace_macos_app(&found));

        // 缺少内嵌引擎时必须拒绝覆盖
        fs::remove_file(resources.join("autoship-engine")).unwrap();
        assert!(validate_extracted_macos_app(&found).is_err());

        // 出现多个 .app 时必须拒绝
        fs::create_dir_all(base.join("Other.app")).unwrap();
        assert!(find_single_app_bundle(&base).is_err());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn staging_dir_guard_cleans_up_unless_disarmed() {
        let dir1 = std::env::temp_dir().join(format!("opsdeck-guard-drop-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir1).unwrap();
        {
            let _guard = StagingDirGuard::new(dir1.clone());
        }
        assert!(!dir1.exists());

        let dir2 = std::env::temp_dir().join(format!("opsdeck-guard-disarm-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir2).unwrap();
        {
            let mut guard = StagingDirGuard::new(dir2.clone());
            guard.disarm();
        }
        assert!(dir2.exists());
        let _ = fs::remove_dir_all(&dir2);
    }

    #[test]
    fn download_slot_prevents_stale_guard_release() {
        let state = UpdaterState::default();
        let slot_a =
            acquire_download_slot(&state, "stable", 1, true).expect("任务 A 应抢占槽位");
        assert!(
            acquire_download_slot(&state, "stable", 1, true).is_none(),
            "同通道同代次并发任务必须被互斥拦截"
        );
        assert!(is_download_active(&state));

        // 模拟 cancel_download 后任务 B 立即重启抢占新槽位
        clear_download_slot(&state);
        let slot_b =
            acquire_download_slot(&state, "stable", 2, true).expect("取消后任务 B 应抢占新槽位");
        assert_ne!(slot_a, slot_b);

        // 任务 A 收尾释放时不能清掉任务 B 的槽位
        release_download_slot(&state, slot_a);
        assert!(is_download_active(&state));
        assert!(acquire_download_slot(&state, "stable", 2, true).is_none());

        // 只有任务 B 自己收尾才能释放槽位
        release_download_slot(&state, slot_b);
        assert!(!is_download_active(&state));
        assert!(acquire_download_slot(&state, "stable", 2, true).is_some());
    }

    #[test]
    fn download_slot_replaces_stale_channel_and_generation() {
        let state = UpdaterState::default();
        let old_slot =
            acquire_download_slot(&state, "stable", 1, true).expect("旧通道应占住槽位");

        // 同通道同代次仍互斥
        assert!(acquire_download_slot(&state, "stable", 1, true).is_none());

        // 不同通道或新代次可原子替换陈旧槽位，避免切通道后卡死在旧下载上
        let beta_slot =
            acquire_download_slot(&state, "beta", 1, true).expect("切换通道应原子替换旧槽位");
        assert_ne!(old_slot, beta_slot);

        let newer_gen_slot =
            acquire_download_slot(&state, "beta", 2, true).expect("新代次应原子替换旧槽位");
        assert_ne!(beta_slot, newer_gen_slot);

        // 旧任务收尾不会误释放新任务槽位
        release_download_slot(&state, old_slot);
        release_download_slot(&state, beta_slot);
        assert!(acquire_download_slot(&state, "beta", 2, true).is_none());

        release_download_slot(&state, newer_gen_slot);
        assert!(!is_download_active(&state));
    }

    #[test]
    fn existing_download_action_attaches_only_for_same_channel_non_terminal_progress() {
        for phase in ["checking", "downloading", "verifying", "ready"] {
            let snap = UpdateProgress {
                phase: phase.into(),
                channel: "stable".into(),
                ..Default::default()
            };
            assert_eq!(
                decide_existing_download_action(&snap, "stable"),
                ExistingDownloadAction::Attach,
                "同通道 {phase} 状态应无缝接管"
            );
            assert_eq!(
                decide_existing_download_action(&snap, "beta"),
                ExistingDownloadAction::Restart,
                "跨通道 {phase} 状态应重启下载"
            );
        }
        for phase in ["idle", "error"] {
            let snap = UpdateProgress {
                phase: phase.into(),
                channel: "stable".into(),
                ..Default::default()
            };
            assert_eq!(
                decide_existing_download_action(&snap, "stable"),
                ExistingDownloadAction::Restart,
                "同通道 {phase} 状态不应卡住，必须重启"
            );
        }
    }

    #[tokio::test]
    async fn download_chunk_timeout_fails_fast_on_stalled_stream() {
        use tokio::io::AsyncWriteExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let _ = socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 1024\r\n\r\n")
                .await;
            tokio::time::sleep(Duration::from_secs(2)).await;
        });

        let client = reqwest::Client::new();
        let url = format!("http://{addr}/stall.exe");
        let mut resp = send_download_request(&client, &url, Duration::from_secs(2))
            .await
            .expect("响应头应正常返回");
        let err = read_download_chunk(&mut resp, Duration::from_millis(120))
            .await
            .expect_err("停流响应必须在单分片超时内快速失败");
        assert!(err.contains("超时"), "实际错误为: {err}");
        server.abort();
    }
}
