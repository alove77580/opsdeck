use crate::sync_util::MutexRecover;
// 作者：Lethe；创建日期：2026-12-11。
// 云舵 Rust 桌面端自动更新引擎（Windows）：
// 复用统一 Ed25519 公钥校验稳定版与抢先版的独立签名清单，
// 独立校验 SHA-512 摘要后下载安装包并支持一键重启静默升级。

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
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::Manager;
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

#[derive(Default)]
pub struct UpdaterState {
    pub ready_file: Mutex<Option<(u64, ReleaseManifest, PathBuf)>>,
    pub generation: AtomicU64,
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
fn update_file(manifest: &ReleaseManifest) -> &ReleaseFile {
    if cfg!(target_os = "macos") {
        &manifest.downloads[0]
    } else {
        &manifest.files[0]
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
    }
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
        || manifest.platform
            != if cfg!(target_os = "macos") {
                "mac"
            } else {
                "windows"
            }
        || manifest.arch
            != if cfg!(target_os = "macos") {
                "universal"
            } else {
                "x64"
            }
        || manifest.files.len() != 1
    {
        return Err("更新清单平台不匹配".into());
    }
    let _ = compare_ver(&manifest.version, "0.0.0")?;
    if cfg!(target_os = "macos") {
        if manifest.install_mode != "manual" || manifest.downloads.len() != 1 {
            return Err("Mac 安装描述无效".into());
        }
        let zip = &manifest.files[0];
        if zip.url != format!("OpsDeck-{}-mac-universal.zip", manifest.version)
            || zip.size == 0
            || BASE64.decode(&zip.sha512).map_or(true, |b| b.len() != 64)
        {
            return Err("Mac 应用包描述无效".into());
        }
    }
    let file = update_file(&manifest);
    let expected_name_legacy = format!("OpsDeck-{}-win-x64.exe", manifest.version);
    let expected_name_yunduo = format!("YunDuo-{}-win-x64.exe", manifest.version);
    let sha_bytes = BASE64
        .decode(&file.sha512)
        .map_err(|_| "更新摘要编码无效".to_owned())?;
    let valid_name = if cfg!(target_os = "macos") {
        file.url == format!("OpsDeck-{}-mac-universal.dmg", manifest.version)
    } else {
        file.url == expected_name_legacy || file.url == expected_name_yunduo
    };
    if !valid_name || file.size == 0 || sha_bytes.len() != 64 {
        return Err("更新安装包描述无效".into());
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
    if has_update {
        crate::desktop::notify_update_available(app, &manifest.version, &current);
    }
    let ready = app
        .try_state::<UpdaterState>()
        .and_then(|s| s.ready_file.recover_lock().clone())
        .map(|(g, m, p)| {
            g == generation
                && m.channel == channel
                && m.version == manifest.version
                && update_file(&m).sha512 == update_file(&manifest).sha512
                && p.is_file()
        })
        .unwrap_or(false);
    let message = if cfg!(target_os = "macos") && has_update && ready {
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
        "size": update_file(&manifest).size,
        "installMode": manifest.install_mode,
        "message": message
    }))
}

pub async fn download(
    app: &tauri::AppHandle,
    _client: &reqwest::Client,
    origin: &str,
    data_dir: &Path,
    channel: &str,
) -> Result<Value, String> {
    let generation = selection(app, channel)?;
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
        return Ok(json!({
            "channel": channel,
            "current": current,
            "hasUpdate": false,
            "ready": false,
            "message": "当前已是最新版本，无需下载"
        }));
    }

    let _ = data_dir;
    let file = update_file(&manifest);
    let updates_dir = crate::desktop::updates_dir(app).join(channel);
    fs::create_dir_all(&updates_dir).map_err(|_| "无法创建更新缓存目录".to_owned())?;
    let dest = updates_dir.join(&file.url);

    // 固定缓冲区校验已有安装包，不将整个文件载入内存。
    let cached_path = dest.clone();
    let cached_file = file.clone();
    let already_valid =
        tauri::async_runtime::spawn_blocking(move || verify_file(&cached_path, &cached_file))
            .await
            .unwrap_or(false);

    if !already_valid {
        let logical_path = format!(
            "/desktop-updates/{}/versions/{}/{}",
            platform_path(),
            manifest.version,
            file.url
        );
        let candidates = crate::distribution::urls(&client, origin, &logical_path).await;
        let mut failure = "安装包下载失败".to_owned();
        let mut success = false;
        for address in candidates {
            ensure_selection(app, channel, generation)?;
            match download_candidate(
                app,
                &client,
                &address,
                &updates_dir,
                &dest,
                file,
                channel,
                generation,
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
                    .is_some_and(|ext| ext == "exe" || ext == "dmg")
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
        "installMode": manifest.install_mode,
        "message": if cfg!(target_os = "macos") { format!("新版 v{} 已校验完成，请打开安装包并手动替换应用",manifest.version) } else { format!("新版 v{} 已校验完成，点击“立即重启更新”开始安装",manifest.version) }
    }))
}

pub fn install(app: &tauri::AppHandle, channel: &str) -> Result<Value, String> {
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
    let file = update_file(&manifest);
    if !verify_file(&path, file) {
        return Err("安装包二次校验失败，请重新下载".into());
    }
    ensure_selection(app, channel, generation)?;
    #[cfg(target_os = "windows")]
    {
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
        // 已安装客户端执行升级时传入 /S 静默覆盖参数：自动关闭当前程序并覆盖原目录，
        // 不再重复弹出安装目录选择页，也不重复创建桌面图标；仅初次安装走交互向导。
        Command::new(&path)
            .arg("/S")
            .spawn()
            .map_err(|_| "无法启动安装程序".to_owned())?;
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

// 每条线路独立下载并验签摘要，失败清理暂存后才切换下一线路。
async fn download_candidate(
    app: &tauri::AppHandle,
    client: &reqwest::Client,
    address: &str,
    directory: &Path,
    destination: &Path,
    file: &ReleaseFile,
    channel: &str,
    generation: u64,
) -> Result<(), String> {
    let mut response = client
        .get(address)
        .timeout(Duration::from_secs(180))
        .send()
        .await
        .map_err(|_| "安装包下载失败")?;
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
    while let Some(chunk) = response.chunk().await.map_err(|_| "安装包下载中断")? {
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
    }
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
