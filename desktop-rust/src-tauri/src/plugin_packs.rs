// 作者：Lethe；创建日期：2026-12-30。
// 离线插件资源包管理器：按需下载、SHA-256 与 CRC32 校验、无压缩 ZIP 流式解包及隔离 HTTP 托管。
use crate::plugin_package as package;
use axum::{
    body::Body,
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use futures_util::StreamExt;
use ring::digest::{Context, SHA256};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    fs,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncReadExt, AsyncSeekExt},
    sync::Mutex,
};

pub const MAX_PACK_SIZE: u64 = 1_073_741_824; // 1 GiB
pub const MAX_PACK_FILES: usize = 10_000;
const MAX_MANIFEST_SIZE: usize = 128 * 1024;
const MAX_CD_BYTES: u64 = 16 * 1024 * 1024;
const MAX_ENTRY_HTML_BYTES: u64 = 16 * 1024 * 1024;
const STREAM_CHUNK_SIZE: usize = 64 * 1024;

pub const PACK_CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; frame-ancestors 'self'; form-action 'none'; base-uri 'self'; object-src 'none'";

const PACK_BRIDGE_JS: &str = r#"(() => {
  if (window.__opsdeckPackBridgeInstalled) return;
  window.__opsdeckPackBridgeInstalled = true;
  const match = location.pathname.match(/^\/packs\/([a-z][a-z0-9-]{0,39})(?:\/|$)/);
  const packId = match ? match[1] : '';
  const hasParent = Boolean(window.parent && window.parent !== window && packId);
  let timer = null;
  let dirty = false;

  const isLocalStorage = target => {
    try { return target === window.localStorage; } catch { return false; }
  };
  const collectSaveData = () => {
    const data = {};
    try {
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key !== null && !key.startsWith('ide_')) {
          data[key] = window.localStorage.getItem(key);
        }
      }
    } catch {}
    return data;
  };
  const postSave = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!dirty || !hasParent) return;
    dirty = false;
    try {
      window.parent.postMessage({ type: 'opsdeck-pack-save', packId, data: collectSaveData() }, location.origin);
    } catch {}
  };
  const scheduleSave = () => {
    if (!hasParent) return;
    dirty = true;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(postSave, 100);
  };

  const proto = Storage.prototype;
  const origSetItem = proto.setItem;
  const origRemoveItem = proto.removeItem;
  const origClear = proto.clear;

  proto.setItem = function(key, value) {
    const k = String(key);
    const result = origSetItem.call(this, k, value);
    if (isLocalStorage(this) && !k.startsWith('ide_')) scheduleSave();
    return result;
  };
  proto.removeItem = function(key) {
    const k = String(key);
    const result = origRemoveItem.call(this, k);
    if (isLocalStorage(this) && !k.startsWith('ide_')) scheduleSave();
    return result;
  };
  proto.clear = function() {
    if (!isLocalStorage(this)) return origClear.call(this);
    const keys = [];
    for (let i = 0; i < this.length; i += 1) {
      const k = this.key(i);
      if (k !== null && !k.startsWith('ide_')) keys.push(k);
    }
    for (const k of keys) origRemoveItem.call(this, k);
    if (keys.length > 0) scheduleSave();
  };

  window.addEventListener('pagehide', postSave);
  window.addEventListener('beforeunload', postSave);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) postSave();
  });

  const audioContexts = new Set();
  const pausedMedia = new WeakSet();
  const mutedMedia = new WeakMap();

  const wrapAudioContext = name => {
    const Original = window[name];
    if (typeof Original !== 'function') return;
    try {
      const Wrapped = new Proxy(Original, {
        construct(target, args, newTarget) {
          const ctx = Reflect.construct(target, args, newTarget);
          audioContexts.add(ctx);
          return ctx;
        }
      });
      Object.defineProperty(window, name, {
        configurable: true,
        writable: true,
        value: Wrapped
      });
    } catch {}
  };
  wrapAudioContext('AudioContext');
  wrapAudioContext('webkitAudioContext');

  let controlPaused = false;
  let controlMuted = false;

  const syncAudioState = () => {
    const shouldSilence = controlPaused || controlMuted;
    if (shouldSilence) {
      for (const ctx of audioContexts) {
        try {
          if (ctx && ctx.state === 'running' && typeof ctx.suspend === 'function') {
            Promise.resolve(ctx.suspend()).catch(() => {});
          }
        } catch {}
      }
      document.querySelectorAll('audio, video').forEach(el => {
        try {
          if (!el.paused) {
            pausedMedia.add(el);
            el.pause();
          }
          if (!mutedMedia.has(el)) mutedMedia.set(el, el.muted);
          el.muted = true;
        } catch {}
      });
    } else {
      for (const ctx of audioContexts) {
        try {
          if (ctx && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
            Promise.resolve(ctx.resume()).catch(() => {});
          }
        } catch {}
      }
      document.querySelectorAll('audio, video').forEach(el => {
        try {
          if (mutedMedia.has(el)) {
            el.muted = mutedMedia.get(el);
            mutedMedia.delete(el);
          } else {
            el.muted = false;
          }
          if (pausedMedia.has(el)) {
            pausedMedia.delete(el);
            Promise.resolve(el.play()).catch(() => {});
          }
        } catch {}
      });
    }
  };

  const applyControl = action => {
    if (action === 'pause') {
      controlPaused = true;
      postSave();
    } else if (action === 'resume') controlPaused = false;
    else if (action === 'mute') controlMuted = true;
    else if (action === 'unmute') controlMuted = false;
    syncAudioState();
    try {
      window.dispatchEvent(new CustomEvent('opsdeck-pack-control', { detail: action }));
    } catch {}
  };

  window.addEventListener('keydown', event => {
    if (!hasParent || event.repeat || event.key !== 'Escape') return;
    try {
      window.parent.postMessage({ type: 'opsdeck-pack-escape', packId }, location.origin);
    } catch {}
  });

  window.addEventListener('message', event => {
    if (!hasParent || event.source !== window.parent || event.origin !== location.origin) return;
    const msg = event.data;
    if (!msg || msg.type !== 'opsdeck-pack-control') return;
    if (msg.action === 'pause' || msg.action === 'resume' || msg.action === 'mute' || msg.action === 'unmute') {
      applyControl(msg.action);
    }
  });
})();
"#;

#[derive(Clone, Debug, Serialize, Deserialize)]
struct SourceConfig {
    url: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CurrentPack {
    pub version: String,
    pub entry: String,
    pub sha256: String,
    pub size: u64,
    pub file_count: usize,
    pub installed_bytes: u64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackManifest {
    pub schema_version: u32,
    pub pack_id: String,
    pub version: String,
    pub entry: String,
    pub file: String,
    pub size: u64,
    pub sha256: String,
    pub file_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackStatus {
    pub pack_id: String,
    pub state: String,
    pub installed_version: Option<String>,
    pub entry_url: Option<String>,
    pub source_url: Option<String>,
    pub effective_source_url: Option<String>,
    pub source_origin: String,
    pub available_version: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub extracted_files: usize,
    pub total_files: usize,
    pub installed_bytes: u64,
    pub error: Option<String>,
    pub updated_at: Option<i64>,
}

struct TaskRecord {
    run_id: uuid::Uuid,
    state: String,
    available_version: Option<String>,
    downloaded_bytes: u64,
    total_bytes: u64,
    extracted_files: usize,
    total_files: usize,
    error: Option<String>,
    cancel: Arc<AtomicBool>,
    abort: Option<tauri::async_runtime::JoinHandle<()>>,
    active: bool,
}

#[derive(Clone, Default)]
pub struct PackManager {
    tasks: Arc<Mutex<HashMap<(String, String), TaskRecord>>>,
}

struct ZipEntry {
    name: String,
    is_dir: bool,
    crc32: u32,
    size: u64,
    local_header_offset: u64,
    data_offset: u64,
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn valid_pack_id(pack_id: &str) -> bool {
    !pack_id.is_empty()
        && pack_id.len() <= 40
        && pack_id.as_bytes()[0].is_ascii_lowercase()
        && pack_id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

pub fn valid_pack_version(ver: &str) -> bool {
    !ver.is_empty()
        && ver.len() <= 40
        && ver != "."
        && ver != ".."
        && ver
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
        && package::safe_path(ver).is_ok()
}

pub fn valid_sha256_hex(hex: &str) -> bool {
    hex.len() == 64
        && hex
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn normalize_source_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("资源包源地址不能为空".into());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| "资源包源地址无效")?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("资源包源地址仅支持 http 或 https 协议".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("资源包源地址禁止包含用户名或密码".into());
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("资源包源地址不能包含查询参数或锚点".into());
    }
    Ok(parsed.as_str().trim_end_matches('/').to_owned())
}

pub fn validate_manifest(manifest: &PackManifest, expected_pack_id: &str) -> Result<(), String> {
    if manifest.schema_version != 1 {
        return Err("资源包清单版本不受支持".into());
    }
    if !valid_pack_id(&manifest.pack_id) || manifest.pack_id != expected_pack_id {
        return Err("资源包清单 packId 不匹配".into());
    }
    if !valid_pack_version(&manifest.version) {
        return Err("资源包版本号无效".into());
    }
    if manifest.file.contains('/')
        || manifest.file.contains("..")
        || package::safe_path(&manifest.file).is_err()
    {
        return Err("资源包文件名无效".into());
    }
    if !manifest.entry.to_ascii_lowercase().ends_with(".html")
        || package::safe_path(&manifest.entry).is_err()
    {
        return Err("资源包入口页面无效".into());
    }
    if manifest.size == 0 || manifest.size > MAX_PACK_SIZE {
        return Err("资源包大小超出允许范围".into());
    }
    if !valid_sha256_hex(&manifest.sha256) {
        return Err("资源包 SHA-256 摘要格式无效".into());
    }
    if manifest.file_count == 0 || manifest.file_count > MAX_PACK_FILES {
        return Err("资源包文件数量超出允许范围".into());
    }
    Ok(())
}

fn no_links(root: &Path, path: &Path) -> Result<(), String> {
    let relative = path.strip_prefix(root).map_err(|_| "资源包目录越界")?;
    let mut current = root.to_path_buf();
    for part in std::iter::once(None).chain(relative.components().map(Some)) {
        if let Some(part) = part {
            current.push(part);
        }
        if let Ok(meta) = fs::symlink_metadata(&current) {
            if meta.file_type().is_symlink() {
                return Err("资源包目录包含链接".into());
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    return Err("资源包目录包含重解析点".into());
                }
            }
        }
    }
    Ok(())
}

fn pack_root_dir(data_dir: &Path, pack_id: &str) -> PathBuf {
    data_dir.join("packs").join(pack_id)
}

fn write_json_atomic(root: &Path, path: &Path, value: &impl Serialize) -> Result<(), String> {
    no_links(root, path)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|_| "创建资源包目录失败")?;
    }
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    let raw = serde_json::to_vec_pretty(value).map_err(|_| "资源包元数据编码失败")?;
    let res = fs::write(&tmp, raw).and_then(|_| fs::rename(&tmp, path));
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
        return Err("保存资源包元数据失败".into());
    }
    Ok(())
}

fn read_source_config(root: &Path, data_dir: &Path, pack_id: &str) -> Option<String> {
    let path = pack_root_dir(data_dir, pack_id).join("source.json");
    no_links(root, &path).ok()?;
    let raw = fs::read(&path).ok()?;
    let cfg: SourceConfig = serde_json::from_slice(&raw).ok()?;
    normalize_source_url(&cfg.url).ok()
}

fn read_current_pack(root: &Path, data_dir: &Path, pack_id: &str) -> Option<CurrentPack> {
    let pack_dir = pack_root_dir(data_dir, pack_id);
    let current_path = pack_dir.join("current.json");
    no_links(root, &current_path).ok()?;
    let raw = fs::read(&current_path).ok()?;
    let cur: CurrentPack = serde_json::from_slice(&raw).ok()?;
    if !valid_pack_version(&cur.version) || package::safe_path(&cur.entry).is_err() {
        return None;
    }
    let entry_file = pack_dir.join("versions").join(&cur.version).join(&cur.entry);
    no_links(root, &entry_file).ok()?;
    if !fs::symlink_metadata(&entry_file)
        .map(|m| m.file_type().is_file())
        .unwrap_or(false)
    {
        return None;
    }
    Some(cur)
}

fn resolve_source(
    source_url: Option<String>,
    remote_origin: Option<&str>,
    pack_id: &str,
) -> (Option<String>, Option<String>, String) {
    if let Some(custom) = source_url {
        return (Some(custom.clone()), Some(custom), "custom".into());
    }
    if let Some(origin) = remote_origin {
        let trimmed = origin.trim_end_matches('/');
        if !trimmed.is_empty() {
            return (
                None,
                Some(format!("{trimmed}/plugin-packs/{pack_id}")),
                "server_default".into(),
            );
        }
    }
    (None, None, "none".into())
}

fn cleanup_temp_dirs(root: &Path, pack_dir: &Path) {
    if no_links(root, pack_dir).is_err() {
        return;
    }
    let Ok(entries) = fs::read_dir(pack_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if !name_str.starts_with(".tmp-") {
            continue;
        }
        let path = entry.path();
        if no_links(root, &path).is_ok() {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

fn cleanup_old_versions(root: &Path, pack_dir: &Path, keep_version: &str) {
    let versions_dir = pack_dir.join("versions");
    if no_links(root, &versions_dir).is_err() {
        return;
    }
    let Ok(entries) = fs::read_dir(&versions_dir) else {
        return;
    };
    for entry in entries.flatten() {
        if entry.file_name() == keep_version {
            continue;
        }
        let path = entry.path();
        if no_links(root, &path).is_ok() {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

fn bytes_to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn read_u16_le(buf: &[u8], off: usize) -> Result<u16, String> {
    let end = off.checked_add(2).ok_or("ZIP 偏移溢出")?;
    let s = buf.get(off..end).ok_or("ZIP 数据越界")?;
    Ok(u16::from_le_bytes([s[0], s[1]]))
}

fn read_u32_le(buf: &[u8], off: usize) -> Result<u32, String> {
    let end = off.checked_add(4).ok_or("ZIP 偏移溢出")?;
    let s = buf.get(off..end).ok_or("ZIP 数据越界")?;
    Ok(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

fn is_cancelled(cancel: &AtomicBool) -> bool {
    cancel.load(Ordering::Relaxed)
}

fn verify_file_sha256(
    path: &Path,
    expected_size: u64,
    expected_sha256: &str,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let mut file = fs::File::open(path).map_err(|_| "打开资源包文件失败")?;
    let meta = file.metadata().map_err(|_| "读取资源包文件信息失败")?;
    if meta.len() != expected_size {
        return Err("资源包文件大小与清单不符".into());
    }
    let mut ctx = Context::new(&SHA256);
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        if is_cancelled(cancel) {
            return Err("安装已取消".into());
        }
        let n = file.read(&mut buf).map_err(|_| "读取资源包文件失败")?;
        if n == 0 {
            break;
        }
        ctx.update(&buf[..n]);
    }
    let actual = bytes_to_hex(ctx.finish().as_ref());
    if actual != expected_sha256 {
        return Err("资源包 SHA-256 校验失败".into());
    }
    Ok(())
}

fn parse_stored_zip(file: &mut fs::File, file_len: u64) -> Result<(Vec<ZipEntry>, u64), String> {
    if file_len < 22 {
        return Err("ZIP 文件不完整".into());
    }
    let tail_len = file_len.min(22 + 65535) as usize;
    let tail_start = file_len - tail_len as u64;
    file.seek(SeekFrom::Start(tail_start))
        .map_err(|_| "读取 ZIP 尾部失败")?;
    let mut tail = vec![0u8; tail_len];
    file.read_exact(&mut tail).map_err(|_| "读取 ZIP 尾部失败")?;

    let mut eocd_idx = None;
    let max_idx = tail_len - 22;
    for idx in (0..=max_idx).rev() {
        if read_u32_le(&tail, idx)? == 0x06054b50 {
            let comment_len = read_u16_le(&tail, idx + 20)? as usize;
            if idx + 22 + comment_len == tail_len {
                eocd_idx = Some(idx);
                break;
            }
        }
    }
    let eocd_idx = eocd_idx.ok_or("未找到有效的 ZIP EOCD 记录")?;
    let eocd_offset = tail_start
        .checked_add(eocd_idx as u64)
        .ok_or("ZIP 偏移溢出")?;

    let disk_no = read_u16_le(&tail, eocd_idx + 4)?;
    let cd_disk = read_u16_le(&tail, eocd_idx + 6)?;
    let entries_disk = read_u16_le(&tail, eocd_idx + 8)?;
    let entries_total = read_u16_le(&tail, eocd_idx + 10)?;
    let cd_size = read_u32_le(&tail, eocd_idx + 12)? as u64;
    let cd_offset = read_u32_le(&tail, eocd_idx + 16)? as u64;

    if disk_no != 0 || cd_disk != 0 || entries_disk != entries_total {
        return Err("不支持分卷 ZIP 格式".into());
    }
    if entries_total == 0xFFFF || cd_size == 0xFFFF_FFFF || cd_offset == 0xFFFF_FFFF {
        return Err("暂不支持 ZIP64 格式".into());
    }
    let count = entries_total as usize;
    if count == 0 || count > MAX_PACK_FILES {
        return Err("资源包 ZIP 文件数量无效或超过 10000 上限".into());
    }
    if cd_size > MAX_CD_BYTES {
        return Err("资源包 ZIP 目录过大".into());
    }
    if cd_offset.checked_add(cd_size) != Some(eocd_offset) {
        return Err("ZIP 中央目录偏移不一致".into());
    }

    file.seek(SeekFrom::Start(cd_offset))
        .map_err(|_| "读取 ZIP 中央目录失败")?;
    let mut cd = vec![0u8; cd_size as usize];
    file.read_exact(&mut cd)
        .map_err(|_| "读取 ZIP 中央目录失败")?;

    let mut cursor = 0usize;
    let mut entries = Vec::with_capacity(count);
    let mut file_names_lower = HashSet::new();
    let mut explicit_dirs_lower = HashSet::new();
    let mut parent_dirs_lower = HashSet::new();
    let mut total_file_bytes: u64 = 0;

    for _ in 0..count {
        let header_end = cursor.checked_add(46).ok_or("ZIP 目录条目越界")?;
        if header_end > cd.len() || read_u32_le(&cd, cursor)? != 0x02014b50 {
            return Err("ZIP 中央目录条目损坏".into());
        }
        let version_made = read_u16_le(&cd, cursor + 4)?;
        let flags = read_u16_le(&cd, cursor + 8)?;
        let method = read_u16_le(&cd, cursor + 10)?;
        let crc = read_u32_le(&cd, cursor + 16)?;
        let comp_size = read_u32_le(&cd, cursor + 20)? as u64;
        let uncomp_size = read_u32_le(&cd, cursor + 24)? as u64;
        let name_len = read_u16_le(&cd, cursor + 28)? as usize;
        let extra_len = read_u16_le(&cd, cursor + 30)? as usize;
        let comment_len = read_u16_le(&cd, cursor + 32)? as usize;
        let ext_attr = read_u32_le(&cd, cursor + 38)?;
        let local_offset = read_u32_le(&cd, cursor + 42)? as u64;

        let name_end = header_end.checked_add(name_len).ok_or("ZIP 文件名越界")?;
        let next = name_end
            .checked_add(extra_len)
            .and_then(|v| v.checked_add(comment_len))
            .ok_or("ZIP 条目越界")?;
        if next > cd.len() {
            return Err("ZIP 条目越界".into());
        }
        if flags & 0x0001 != 0 {
            return Err("资源包 ZIP 不允许加密条目".into());
        }
        if flags & 0x0008 != 0 {
            return Err("资源包 ZIP 不允许使用数据描述符".into());
        }
        if method != 0 {
            return Err("资源包必须使用无压缩 ZIP (STORED) 格式".into());
        }
        if comp_size != uncomp_size {
            return Err("无压缩 ZIP 条目大小不一致".into());
        }
        // 拒绝 Unix 软链接与特殊文件类型。
        let unix_mode = (ext_attr >> 16) & 0o170000;
        if unix_mode == 0o120000 {
            return Err("资源包不允许包含符号链接".into());
        }
        if (version_made >> 8) == 3 && unix_mode != 0 && unix_mode != 0o100000 && unix_mode != 0o040000
        {
            return Err("资源包不允许包含特殊文件".into());
        }

        let raw_name = &cd[header_end..name_end];
        let full_name = std::str::from_utf8(raw_name)
            .map_err(|_| "ZIP 文件名编码无效")?
            .to_owned();
        let is_dir = full_name.ends_with('/');
        let name = if is_dir {
            let trimmed = full_name.trim_end_matches('/').to_owned();
            if trimmed.is_empty() {
                return Err("ZIP 目录名无效".into());
            }
            package::safe_path(&trimmed)?;
            if uncomp_size != 0 {
                return Err("ZIP 目录条目不能包含数据".into());
            }
            let lower = trimmed.to_ascii_lowercase();
            if !explicit_dirs_lower.insert(lower.clone()) {
                return Err("ZIP 存在重复目录条目".into());
            }
            let mut prefix = String::new();
            let parts: Vec<&str> = lower.split('/').collect();
            for part in &parts[..parts.len().saturating_sub(1)] {
                if !prefix.is_empty() {
                    prefix.push('/');
                }
                prefix.push_str(part);
                parent_dirs_lower.insert(prefix.clone());
            }
            trimmed
        } else {
            package::safe_path(&full_name)?;
            let lower = full_name.to_ascii_lowercase();
            if !file_names_lower.insert(lower.clone()) {
                return Err("ZIP 存在重复或大小写冲突的文件名".into());
            }
            let mut prefix = String::new();
            let parts: Vec<&str> = lower.split('/').collect();
            for part in &parts[..parts.len().saturating_sub(1)] {
                if !prefix.is_empty() {
                    prefix.push('/');
                }
                prefix.push_str(part);
                parent_dirs_lower.insert(prefix.clone());
            }
            total_file_bytes = total_file_bytes
                .checked_add(uncomp_size)
                .ok_or("资源包解压大小溢出")?;
            if total_file_bytes > MAX_PACK_SIZE {
                return Err("资源包解压总大小超出 1 GiB 上限".into());
            }
            full_name.clone()
        };

        // 核实本地文件头与中央目录完全一致。
        if local_offset.checked_add(30).is_none_or(|v| v > cd_offset) {
            return Err("ZIP 本地文件头偏移无效".into());
        }
        file.seek(SeekFrom::Start(local_offset))
            .map_err(|_| "读取 ZIP 本地文件头失败")?;
        let mut lfh = [0u8; 30];
        file.read_exact(&mut lfh)
            .map_err(|_| "读取 ZIP 本地文件头失败")?;
        if read_u32_le(&lfh, 0)? != 0x04034b50 {
            return Err("ZIP 本地文件头签名无效".into());
        }
        let l_flags = read_u16_le(&lfh, 6)?;
        let l_method = read_u16_le(&lfh, 8)?;
        let l_crc = read_u32_le(&lfh, 14)?;
        let l_comp = read_u32_le(&lfh, 18)? as u64;
        let l_uncomp = read_u32_le(&lfh, 22)? as u64;
        let l_name_len = read_u16_le(&lfh, 26)? as usize;
        let l_extra_len = read_u16_le(&lfh, 28)? as usize;
        if l_flags & 0x0001 != 0 || l_flags & 0x0008 != 0 {
            return Err("ZIP 本地文件头标志不受支持".into());
        }
        if l_method != 0 {
            return Err("资源包必须使用无压缩 ZIP (STORED) 格式".into());
        }
        if l_crc != crc || l_comp != comp_size || l_uncomp != uncomp_size || l_name_len != name_len {
            return Err("ZIP 本地文件头与中央目录不一致".into());
        }
        let mut l_name = vec![0u8; l_name_len];
        file.read_exact(&mut l_name)
            .map_err(|_| "读取 ZIP 本地文件名失败")?;
        if l_name != raw_name {
            return Err("ZIP 本地文件名与中央目录不一致".into());
        }
        let data_offset = local_offset
            .checked_add(30)
            .and_then(|v| v.checked_add(l_name_len as u64))
            .and_then(|v| v.checked_add(l_extra_len as u64))
            .ok_or("ZIP 数据偏移溢出")?;
        let data_end = data_offset
            .checked_add(uncomp_size)
            .ok_or("ZIP 数据范围溢出")?;
        if data_end > cd_offset {
            return Err("ZIP 条目数据超出中央目录边界".into());
        }

        entries.push(ZipEntry {
            name,
            is_dir,
            crc32: crc,
            size: uncomp_size,
            local_header_offset: local_offset,
            data_offset,
        });
        cursor = next;
    }

    if cursor != cd.len() {
        return Err("ZIP 中央目录存在多余数据".into());
    }
    for fname in &file_names_lower {
        if explicit_dirs_lower.contains(fname) || parent_dirs_lower.contains(fname) {
            return Err("ZIP 文件与目录冲突".into());
        }
    }

    // 校验所有本地条目互不重叠，阻止伪造偏移的膨胀攻击。
    entries.sort_by_key(|e| e.local_header_offset);
    let mut prev_end = 0u64;
    for entry in &entries {
        if entry.local_header_offset < prev_end {
            return Err("ZIP 条目数据存在重叠".into());
        }
        prev_end = entry
            .data_offset
            .checked_add(entry.size)
            .ok_or("ZIP 偏移溢出")?;
    }

    Ok((entries, total_file_bytes))
}

fn extract_stored_zip_to_dir<F>(
    zip_path: &Path,
    dest_dir: &Path,
    root: &Path,
    manifest: &PackManifest,
    cancel: &AtomicBool,
    mut on_progress: F,
) -> Result<(usize, u64), String>
where
    F: FnMut(usize, usize),
{
    verify_file_sha256(zip_path, manifest.size, &manifest.sha256, cancel)?;
    let mut zip_file = fs::File::open(zip_path).map_err(|_| "打开资源包 ZIP 失败")?;
    let file_len = zip_file
        .metadata()
        .map_err(|_| "读取资源包 ZIP 信息失败")?
        .len();
    let (entries, total_bytes) = parse_stored_zip(&mut zip_file, file_len)?;

    let file_count = entries.iter().filter(|e| !e.is_dir).count();
    if file_count == 0 || file_count > MAX_PACK_FILES {
        return Err("资源包文件数量超出允许范围".into());
    }
    if file_count != manifest.file_count {
        return Err("资源包文件数量与清单不一致".into());
    }
    if !entries.iter().any(|e| !e.is_dir && e.name == manifest.entry) {
        return Err("资源包缺少清单声明的入口文件".into());
    }

    no_links(root, dest_dir)?;
    fs::create_dir_all(dest_dir).map_err(|_| "创建资源包解压目录失败")?;

    let mut extracted = 0usize;
    let mut buf = vec![0u8; STREAM_CHUNK_SIZE];
    on_progress(0, file_count);

    for entry in entries {
        if is_cancelled(cancel) {
            return Err("安装已取消".into());
        }
        let target = dest_dir.join(&entry.name);
        no_links(root, &target)?;
        if entry.is_dir {
            fs::create_dir_all(&target).map_err(|_| "创建资源包目录失败")?;
            continue;
        }
        if let Some(parent) = target.parent() {
            no_links(root, parent)?;
            fs::create_dir_all(parent).map_err(|_| "创建资源包子目录失败")?;
        }
        zip_file
            .seek(SeekFrom::Start(entry.data_offset))
            .map_err(|_| "定位 ZIP 条目数据失败")?;
        let mut out = fs::File::create(&target).map_err(|_| "写入资源包文件失败")?;
        let mut hasher = crc32fast::Hasher::new();
        let mut remaining = entry.size;
        while remaining > 0 {
            if is_cancelled(cancel) {
                return Err("安装已取消".into());
            }
            let want = (remaining.min(buf.len() as u64)) as usize;
            let n = zip_file
                .read(&mut buf[..want])
                .map_err(|_| "读取 ZIP 条目数据失败")?;
            if n == 0 {
                return Err("ZIP 条目数据被截断".into());
            }
            hasher.update(&buf[..n]);
            out.write_all(&buf[..n])
                .map_err(|_| "写入资源包文件失败")?;
            remaining -= n as u64;
        }
        drop(out);
        if hasher.finalize() != entry.crc32 {
            return Err(format!("资源包文件 CRC32 校验失败: {}", entry.name));
        }
        extracted += 1;
        on_progress(extracted, file_count);
    }

    let entry_file = dest_dir.join(&manifest.entry);
    no_links(root, &entry_file)?;
    if !fs::symlink_metadata(&entry_file)
        .map(|m| m.file_type().is_file())
        .unwrap_or(false)
    {
        return Err("资源包入口文件不存在".into());
    }

    Ok((extracted, total_bytes))
}

fn commit_extracted_pack(
    root: &Path,
    pack_dir: &Path,
    tmp_dir: &Path,
    staged_dir: &Path,
    manifest: &PackManifest,
    file_count: usize,
    installed_bytes: u64,
) -> Result<CurrentPack, String> {
    let versions_dir = pack_dir.join("versions");
    no_links(root, &versions_dir)?;
    fs::create_dir_all(&versions_dir).map_err(|_| "创建资源包版本目录失败")?;
    let dest_dir = versions_dir.join(&manifest.version);
    no_links(root, &dest_dir)?;

    let mut backup_dir: Option<PathBuf> = None;
    if dest_dir.exists() {
        let bak = tmp_dir.join("old-version");
        fs::rename(&dest_dir, &bak).map_err(|_| "替换旧资源包目录失败")?;
        backup_dir = Some(bak);
    }
    if let Err(_) = fs::rename(staged_dir, &dest_dir) {
        if let Some(bak) = backup_dir {
            let _ = fs::rename(bak, &dest_dir);
        }
        return Err("提交资源包版本目录失败".into());
    }

    let current = CurrentPack {
        version: manifest.version.clone(),
        entry: manifest.entry.clone(),
        sha256: manifest.sha256.clone(),
        size: manifest.size,
        file_count,
        installed_bytes,
        updated_at: now_epoch_ms(),
    };
    if let Err(err) = write_json_atomic(root, &pack_dir.join("current.json"), &current) {
        if let Some(bak) = backup_dir {
            let _ = fs::remove_dir_all(&dest_dir);
            let _ = fs::rename(bak, &dest_dir);
        } else {
            let _ = fs::remove_dir_all(&dest_dir);
        }
        return Err(err);
    }

    if let Some(bak) = backup_dir {
        let _ = fs::remove_dir_all(&bak);
    }
    cleanup_old_versions(root, pack_dir, &manifest.version);
    Ok(current)
}

pub fn inject_bridge_script(html: &[u8], pack_id: &str) -> Vec<u8> {
    let tag = format!(
        "<script src=\"/packs/{pack_id}/__opsdeck_pack_bridge.js\"></script>"
    );
    let mut i = 0usize;
    while i < html.len() {
        if html[i] == b'<' {
            // 跳过 HTML 注释，避免把脚本插进注释中。
            if html[i..].starts_with(b"<!--") {
                if let Some(end_rel) = html[i + 4..].windows(3).position(|w| w == b"-->") {
                    i += 4 + end_rel + 3;
                    continue;
                }
                break;
            }
            if i + 6 <= html.len() && html[i + 1..i + 5].eq_ignore_ascii_case(b"head") {
                let next = html[i + 5];
                if next == b'>' || next.is_ascii_whitespace() {
                    if let Some(close_rel) = html[i + 5..].iter().position(|&b| b == b'>') {
                        let insert_at = i + 5 + close_rel + 1;
                        let mut out = Vec::with_capacity(html.len() + tag.len() + 1);
                        out.extend_from_slice(&html[..insert_at]);
                        out.push(b'\n');
                        out.extend_from_slice(tag.as_bytes());
                        out.extend_from_slice(&html[insert_at..]);
                        return out;
                    }
                }
            }
        }
        i += 1;
    }
    let mut out = Vec::with_capacity(tag.len() + 1 + html.len());
    out.extend_from_slice(tag.as_bytes());
    out.push(b'\n');
    out.extend_from_slice(html);
    out
}

fn apply_pack_headers(mut resp: Response) -> Response {
    let headers = resp.headers_mut();
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(PACK_CSP),
    );
    headers.insert(
        header::X_FRAME_OPTIONS,
        HeaderValue::from_static("SAMEORIGIN"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store"),
    );
    resp
}

fn pack_error_response(status: StatusCode, msg: &str) -> Response {
    apply_pack_headers((status, Json(json!({ "error": msg }))).into_response())
}

#[derive(Debug, PartialEq, Eq)]
enum RangeResult {
    None,
    Satisfied(u64, u64),
    Unsatisfiable,
}

fn parse_single_byte_range(hdr: &str, file_len: u64) -> RangeResult {
    let trimmed = hdr.trim();
    let Some(spec) = trimmed.strip_prefix("bytes=") else {
        return RangeResult::None;
    };
    if spec.contains(',') {
        return RangeResult::None;
    }
    let Some((start_s, end_s)) = spec.split_once('-') else {
        return RangeResult::None;
    };
    let start_s = start_s.trim();
    let end_s = end_s.trim();
    if file_len == 0 {
        return RangeResult::Unsatisfiable;
    }
    if start_s.is_empty() {
        let Ok(suffix) = end_s.parse::<u64>() else {
            return RangeResult::None;
        };
        if suffix == 0 {
            return RangeResult::Unsatisfiable;
        }
        let start = file_len.saturating_sub(suffix);
        return RangeResult::Satisfied(start, file_len - 1);
    }
    let Ok(start) = start_s.parse::<u64>() else {
        return RangeResult::None;
    };
    if start >= file_len {
        return RangeResult::Unsatisfiable;
    }
    if end_s.is_empty() {
        return RangeResult::Satisfied(start, file_len - 1);
    }
    let Ok(end_raw) = end_s.parse::<u64>() else {
        return RangeResult::None;
    };
    if end_raw < start {
        return RangeResult::Unsatisfiable;
    }
    RangeResult::Satisfied(start, end_raw.min(file_len - 1))
}

fn file_range_stream(
    file: tokio::fs::File,
    remaining: u64,
) -> impl futures_util::Stream<Item = Result<Vec<u8>, std::io::Error>> + Send + 'static {
    futures_util::stream::unfold((file, remaining), |(mut f, rem)| async move {
        if rem == 0 {
            return None;
        }
        let to_read = (rem.min(STREAM_CHUNK_SIZE as u64)) as usize;
        let mut buf = vec![0u8; to_read];
        match f.read(&mut buf).await {
            Ok(0) => None,
            Ok(n) => {
                buf.truncate(n);
                Some((Ok(buf), (f, rem - n as u64)))
            }
            Err(e) => Some((Err(e), (f, 0))),
        }
    })
}

pub async fn serve_pack_request(
    root: &Path,
    data_dir: &Path,
    pack_id: &str,
    rel_path: &str,
    range_header: Option<&str>,
) -> Response {
    if !valid_pack_id(pack_id) {
        return pack_error_response(StatusCode::BAD_REQUEST, "资源包标识无效");
    }
    let pack_dir = pack_root_dir(data_dir, pack_id);
    if no_links(root, &pack_dir).is_err() {
        return pack_error_response(StatusCode::FORBIDDEN, "资源包目录安全校验失败");
    }
    let Some(current) = read_current_pack(root, data_dir, pack_id) else {
        return pack_error_response(StatusCode::NOT_FOUND, "资源包尚未安装");
    };
    if rel_path == "__opsdeck_pack_bridge.js" {
        let mut resp = Response::new(Body::from(PACK_BRIDGE_JS));
        resp.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/javascript; charset=utf-8"),
        );
        return apply_pack_headers(resp);
    }
    let effective_rel = if rel_path.is_empty() {
        current.entry.as_str()
    } else {
        rel_path
    };
    if package::safe_path(effective_rel).is_err() {
        return pack_error_response(StatusCode::BAD_REQUEST, "资源路径无效");
    }
    let version_dir = pack_dir.join("versions").join(&current.version);
    let file_path = version_dir.join(effective_rel);
    if no_links(root, &file_path).is_err() {
        return pack_error_response(StatusCode::FORBIDDEN, "资源路径安全校验失败");
    }
    let Ok(canon_version) = fs::canonicalize(&version_dir) else {
        return pack_error_response(StatusCode::NOT_FOUND, "资源包版本不存在");
    };
    let Ok(canon_file) = fs::canonicalize(&file_path) else {
        return pack_error_response(StatusCode::NOT_FOUND, "资源文件不存在");
    };
    if !canon_file.starts_with(&canon_version) {
        return pack_error_response(StatusCode::FORBIDDEN, "资源路径越界");
    }
    let Ok(meta) = fs::symlink_metadata(&canon_file) else {
        return pack_error_response(StatusCode::NOT_FOUND, "资源文件不存在");
    };
    if !meta.file_type().is_file() {
        return pack_error_response(StatusCode::NOT_FOUND, "资源文件不存在");
    }

    if effective_rel == current.entry && effective_rel.to_ascii_lowercase().ends_with(".html") {
        if meta.len() > MAX_ENTRY_HTML_BYTES {
            return pack_error_response(StatusCode::PAYLOAD_TOO_LARGE, "入口 HTML 文件过大");
        }
        let Ok(raw) = tokio::fs::read(&canon_file).await else {
            return pack_error_response(StatusCode::INTERNAL_SERVER_ERROR, "读取入口文件失败");
        };
        let injected = inject_bridge_script(&raw, pack_id);
        let mut resp = Response::new(Body::from(injected));
        resp.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/html; charset=utf-8"),
        );
        return apply_pack_headers(resp);
    }

    let Ok(mut file) = tokio::fs::File::open(&canon_file).await else {
        return pack_error_response(StatusCode::NOT_FOUND, "无法打开资源文件");
    };
    let file_len = meta.len();
    let mime = mime_guess::from_path(effective_rel)
        .first_or_octet_stream()
        .to_string();

    let (status, start, len, content_range) = match range_header {
        Some(hdr) => match parse_single_byte_range(hdr, file_len) {
            RangeResult::Satisfied(s, e) => (
                StatusCode::PARTIAL_CONTENT,
                s,
                e - s + 1,
                Some(format!("bytes {s}-{e}/{file_len}")),
            ),
            RangeResult::Unsatisfiable => {
                let mut resp = Response::new(Body::empty());
                *resp.status_mut() = StatusCode::RANGE_NOT_SATISFIABLE;
                if let Ok(v) = HeaderValue::from_str(&format!("bytes */{file_len}")) {
                    resp.headers_mut().insert(header::CONTENT_RANGE, v);
                }
                resp.headers_mut()
                    .insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
                return apply_pack_headers(resp);
            }
            RangeResult::None => (StatusCode::OK, 0, file_len, None),
        },
        None => (StatusCode::OK, 0, file_len, None),
    };

    if start > 0 && file.seek(SeekFrom::Start(start)).await.is_err() {
        return pack_error_response(StatusCode::INTERNAL_SERVER_ERROR, "定位资源字节范围失败");
    }

    let mut resp = Response::new(Body::from_stream(file_range_stream(file, len)));
    *resp.status_mut() = status;
    if let Ok(v) = HeaderValue::from_str(&mime) {
        resp.headers_mut().insert(header::CONTENT_TYPE, v);
    }
    resp.headers_mut()
        .insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    if let Ok(v) = HeaderValue::from_str(&len.to_string()) {
        resp.headers_mut().insert(header::CONTENT_LENGTH, v);
    }
    if let Some(cr) = content_range {
        if let Ok(v) = HeaderValue::from_str(&cr) {
            resp.headers_mut().insert(header::CONTENT_RANGE, v);
        }
    }
    apply_pack_headers(resp)
}

impl PackManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn cancel_all_for_plugin(&self, plugin_id: &str) {
        let mut to_abort = Vec::new();
        {
            let mut tasks = self.tasks.lock().await;
            tasks.retain(|(pid, _), record| {
                if pid == plugin_id {
                    record.cancel.store(true, Ordering::SeqCst);
                    if let Some(handle) = record.abort.take() {
                        to_abort.push(handle);
                    }
                    false
                } else {
                    true
                }
            });
        }
        for handle in to_abort {
            handle.abort();
        }
    }

    fn build_status(
        root: &Path,
        data_dir: &Path,
        pack_id: &str,
        remote_origin: Option<&str>,
        task: Option<&TaskRecord>,
    ) -> PackStatus {
        let source_cfg = read_source_config(root, data_dir, pack_id);
        let (source_url, effective_source_url, source_origin) =
            resolve_source(source_cfg, remote_origin, pack_id);
        let current = read_current_pack(root, data_dir, pack_id);

        let (installed_version, entry_url, installed_bytes, base_files, updated_at, base_state) =
            match current {
                Some(cur) => {
                    let entry_url = format!("/packs/{pack_id}/{}", cur.entry);
                    (
                        Some(cur.version),
                        Some(entry_url),
                        cur.installed_bytes,
                        cur.file_count,
                        Some(cur.updated_at),
                        "installed".to_owned(),
                    )
                }
                None => (None, None, 0, 0, None, "not_installed".to_owned()),
            };

        if let Some(t) = task {
            return PackStatus {
                pack_id: pack_id.into(),
                state: t.state.clone(),
                installed_version,
                entry_url,
                source_url,
                effective_source_url,
                source_origin,
                available_version: t.available_version.clone(),
                downloaded_bytes: t.downloaded_bytes,
                total_bytes: t.total_bytes,
                extracted_files: t.extracted_files,
                total_files: if t.total_files > 0 {
                    t.total_files
                } else {
                    base_files
                },
                installed_bytes,
                error: t.error.clone(),
                updated_at,
            };
        }

        PackStatus {
            pack_id: pack_id.into(),
            state: base_state,
            installed_version,
            entry_url,
            source_url,
            effective_source_url,
            source_origin,
            available_version: None,
            downloaded_bytes: 0,
            total_bytes: 0,
            extracted_files: base_files,
            total_files: base_files,
            installed_bytes,
            error: None,
            updated_at,
        }
    }

    pub async fn status(
        &self,
        app: &tauri::AppHandle,
        root: &Path,
        plugin_id: &str,
        data_dir: &Path,
        pack_id: &str,
    ) -> Result<PackStatus, String> {
        if !valid_pack_id(pack_id) {
            return Err("资源包标识无效".into());
        }
        let remote_origin = crate::gateway::remote_target_origin(app).await;
        let tasks = self.tasks.lock().await;
        let task = tasks.get(&(plugin_id.to_owned(), pack_id.to_owned()));
        Ok(Self::build_status(
            root,
            data_dir,
            pack_id,
            remote_origin.as_deref(),
            task,
        ))
    }

    pub async fn list(
        &self,
        app: &tauri::AppHandle,
        root: &Path,
        plugin_id: &str,
        data_dir: &Path,
    ) -> Result<Vec<PackStatus>, String> {
        let mut ids = BTreeSet::new();
        let packs_dir = data_dir.join("packs");
        if no_links(root, &packs_dir).is_ok() {
            if let Ok(entries) = fs::read_dir(&packs_dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if no_links(root, &path).is_err() {
                        continue;
                    }
                    let Ok(meta) = fs::symlink_metadata(&path) else {
                        continue;
                    };
                    if !meta.file_type().is_dir() {
                        continue;
                    }
                    if let Some(name) = entry.file_name().to_str() {
                        if valid_pack_id(name) {
                            ids.insert(name.to_owned());
                        }
                    }
                }
            }
        }
        let remote_origin = crate::gateway::remote_target_origin(app).await;
        let tasks = self.tasks.lock().await;
        for (pid, pack_id) in tasks.keys() {
            if pid == plugin_id && valid_pack_id(pack_id) {
                ids.insert(pack_id.clone());
            }
        }
        let statuses = ids
            .into_iter()
            .map(|pack_id| {
                let task = tasks.get(&(plugin_id.to_owned(), pack_id.clone()));
                Self::build_status(root, data_dir, &pack_id, remote_origin.as_deref(), task)
            })
            .collect();
        Ok(statuses)
    }

    pub async fn set_source(
        &self,
        app: &tauri::AppHandle,
        root: &Path,
        plugin_id: &str,
        data_dir: &Path,
        pack_id: &str,
        url_value: Option<&str>,
    ) -> Result<PackStatus, String> {
        if !valid_pack_id(pack_id) {
            return Err("资源包标识无效".into());
        }
        let pack_dir = pack_root_dir(data_dir, pack_id);
        let source_path = pack_dir.join("source.json");
        no_links(root, &source_path)?;

        match url_value.map(str::trim) {
            None | Some("") => {
                if source_path.exists() {
                    fs::remove_file(&source_path).map_err(|_| "清除资源包源配置失败")?;
                }
            }
            Some(raw) => {
                let normalized = normalize_source_url(raw)?;
                fs::create_dir_all(&pack_dir).map_err(|_| "创建资源包目录失败")?;
                write_json_atomic(root, &source_path, &SourceConfig { url: normalized })?;
            }
        }
        {
            let mut tasks = self.tasks.lock().await;
            let key = (plugin_id.to_owned(), pack_id.to_owned());
            if tasks.get(&key).is_some_and(|t| !t.active) {
                tasks.remove(&key);
            }
        }
        self.status(app, root, plugin_id, data_dir, pack_id).await
    }

    pub async fn install(
        &self,
        app: &tauri::AppHandle,
        root: &Path,
        plugin_id: &str,
        data_dir: &Path,
        pack_id: &str,
        optional_url: Option<&str>,
    ) -> Result<PackStatus, String> {
        if !valid_pack_id(pack_id) {
            return Err("资源包标识无效".into());
        }
        let key = (plugin_id.to_owned(), pack_id.to_owned());
        {
            let tasks = self.tasks.lock().await;
            if tasks.get(&key).is_some_and(|t| t.active) {
                return Err("该资源包正在安装中".into());
            }
        }

        let pack_dir = pack_root_dir(data_dir, pack_id);
        no_links(root, &pack_dir)?;
        if let Some(raw_url) = optional_url.map(str::trim).filter(|s| !s.is_empty()) {
            let normalized = normalize_source_url(raw_url)?;
            fs::create_dir_all(&pack_dir).map_err(|_| "创建资源包目录失败")?;
            write_json_atomic(
                root,
                &pack_dir.join("source.json"),
                &SourceConfig { url: normalized },
            )?;
        }

        let remote_origin = crate::gateway::remote_target_origin(app).await;
        let source_cfg = read_source_config(root, data_dir, pack_id);
        let (_, effective_url, _) = resolve_source(source_cfg, remote_origin.as_deref(), pack_id);
        let source_base = effective_url.ok_or("未配置资源包源地址，且未连接到远程服务器")?;

        fs::create_dir_all(&pack_dir).map_err(|_| "创建资源包目录失败")?;
        cleanup_temp_dirs(root, &pack_dir);

        let run_id = uuid::Uuid::new_v4();
        let cancel = Arc::new(AtomicBool::new(false));
        let initial_status = {
            let mut tasks = self.tasks.lock().await;
            if tasks.get(&key).is_some_and(|t| t.active) {
                return Err("该资源包正在安装中".into());
            }
            let record = TaskRecord {
                run_id,
                state: "downloading".into(),
                available_version: None,
                downloaded_bytes: 0,
                total_bytes: 0,
                extracted_files: 0,
                total_files: 0,
                error: None,
                cancel: cancel.clone(),
                abort: None,
                active: true,
            };
            tasks.insert(key.clone(), record);

            let app_c = app.clone();
            let root_c = root.to_path_buf();
            let data_c = data_dir.to_path_buf();
            let pack_id_c = pack_id.to_owned();
            let key_c = key.clone();
            let manager = self.clone();
            let cancel_c = cancel.clone();
            let handle = tauri::async_runtime::spawn(async move {
                let res = run_install_job(
                    &manager,
                    &app_c,
                    &root_c,
                    &data_c,
                    &pack_id_c,
                    &source_base,
                    &key_c,
                    run_id,
                    cancel_c.clone(),
                )
                .await;
                let mut tasks = manager.tasks.lock().await;
                if let Some(entry) = tasks.get_mut(&key_c) {
                    if entry.run_id == run_id {
                        match res {
                            Ok(()) => {
                                tasks.remove(&key_c);
                            }
                            Err(_) if is_cancelled(&cancel_c) => {
                                tasks.remove(&key_c);
                            }
                            Err(err) => {
                                entry.state = "error".into();
                                entry.error = Some(err);
                                entry.active = false;
                                entry.abort = None;
                            }
                        }
                    }
                }
            });
            if let Some(entry) = tasks.get_mut(&key) {
                entry.abort = Some(handle);
            }
            Self::build_status(
                root,
                data_dir,
                pack_id,
                remote_origin.as_deref(),
                tasks.get(&key),
            )
        };
        Ok(initial_status)
    }

    pub async fn cancel(
        &self,
        root: &Path,
        plugin_id: &str,
        data_dir: &Path,
        pack_id: &str,
    ) -> Result<Value, String> {
        if !valid_pack_id(pack_id) {
            return Err("资源包标识无效".into());
        }
        let key = (plugin_id.to_owned(), pack_id.to_owned());
        let handle = {
            let mut tasks = self.tasks.lock().await;
            tasks.remove(&key).and_then(|mut t| {
                t.cancel.store(true, Ordering::SeqCst);
                t.abort.take()
            })
        };
        if let Some(h) = handle {
            h.abort();
        }
        let pack_dir = pack_root_dir(data_dir, pack_id);
        cleanup_temp_dirs(root, &pack_dir);
        Ok(json!({ "ok": true }))
    }

    pub async fn remove(
        &self,
        root: &Path,
        plugin_id: &str,
        data_dir: &Path,
        pack_id: &str,
    ) -> Result<Value, String> {
        let _ = self.cancel(root, plugin_id, data_dir, pack_id).await?;
        let pack_dir = pack_root_dir(data_dir, pack_id);
        no_links(root, &pack_dir)?;
        let versions_dir = pack_dir.join("versions");
        no_links(root, &versions_dir)?;
        if versions_dir.exists() {
            fs::remove_dir_all(&versions_dir).map_err(|_| "删除资源包文件失败")?;
        }
        let current_path = pack_dir.join("current.json");
        no_links(root, &current_path)?;
        if current_path.exists() {
            fs::remove_file(&current_path).map_err(|_| "删除资源包状态失败")?;
        }
        cleanup_temp_dirs(root, &pack_dir);
        Ok(json!({ "ok": true }))
    }

    pub async fn handle_host_call(
        &self,
        app: &tauri::AppHandle,
        root: &Path,
        plugin_id: &str,
        data_dir: &Path,
        method: &str,
        value: &Value,
    ) -> Result<Value, String> {
        match method {
            "packs.list" => {
                let packs = self.list(app, root, plugin_id, data_dir).await?;
                Ok(json!({ "packs": packs }))
            }
            "packs.status" => {
                let pack_id = value["packId"].as_str().ok_or("缺少 packId")?;
                let st = self.status(app, root, plugin_id, data_dir, pack_id).await?;
                serde_json::to_value(st).map_err(|_| "编码资源包状态失败".into())
            }
            "packs.setSource" => {
                let pack_id = value["packId"].as_str().ok_or("缺少 packId")?;
                let url_val = if value["url"].is_null() {
                    None
                } else if let Some(s) = value["url"].as_str() {
                    Some(s)
                } else {
                    return Err("资源包源地址格式无效".into());
                };
                let st = self
                    .set_source(app, root, plugin_id, data_dir, pack_id, url_val)
                    .await?;
                serde_json::to_value(st).map_err(|_| "编码资源包状态失败".into())
            }
            "packs.install" => {
                let pack_id = value["packId"].as_str().ok_or("缺少 packId")?;
                let url_val = if value.get("url").is_none() || value["url"].is_null() {
                    None
                } else if let Some(s) = value["url"].as_str() {
                    Some(s)
                } else {
                    return Err("资源包源地址格式无效".into());
                };
                let st = self
                    .install(app, root, plugin_id, data_dir, pack_id, url_val)
                    .await?;
                serde_json::to_value(st).map_err(|_| "编码资源包状态失败".into())
            }
            "packs.cancel" => {
                let pack_id = value["packId"].as_str().ok_or("缺少 packId")?;
                self.cancel(root, plugin_id, data_dir, pack_id).await
            }
            "packs.remove" => {
                let pack_id = value["packId"].as_str().ok_or("缺少 packId")?;
                self.remove(root, plugin_id, data_dir, pack_id).await
            }
            _ => Err("资源包宿主能力不存在".into()),
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_install_job(
    manager: &PackManager,
    app: &tauri::AppHandle,
    root: &Path,
    data_dir: &Path,
    pack_id: &str,
    source_base: &str,
    key: &(String, String),
    run_id: uuid::Uuid,
    cancel: Arc<AtomicBool>,
) -> Result<(), String> {
    let pack_dir = pack_root_dir(data_dir, pack_id);
    no_links(root, &pack_dir)?;

    let manifest_url = format!("{source_base}/manifest.json");
    let (client, target_url, host_hdr) = crate::gateway::pack_http_client(app, &manifest_url).await?;
    let mut req = client.get(target_url).timeout(Duration::from_secs(20));
    if let Some(host) = host_hdr {
        req = req.header(reqwest::header::HOST, host);
    }
    let resp = req
        .send()
        .await
        .map_err(|_| "拉取资源包清单失败，请检查源地址与网络".to_owned())?;
    if resp.status().is_redirection() {
        return Err("资源包清单禁止重定向".into());
    }
    if !resp.status().is_success() {
        return Err(format!("拉取资源包清单失败 (HTTP {})", resp.status().as_u16()));
    }
    let mut manifest_stream = resp.bytes_stream();
    let mut manifest_bytes = Vec::new();
    while let Some(chunk) = manifest_stream.next().await {
        if is_cancelled(&cancel) {
            return Err("安装已取消".into());
        }
        let chunk = chunk.map_err(|_| "读取资源包清单中断")?;
        if manifest_bytes.len() + chunk.len() > MAX_MANIFEST_SIZE {
            return Err("资源包清单过大".into());
        }
        manifest_bytes.extend_from_slice(&chunk);
    }
    let manifest: PackManifest =
        serde_json::from_slice(&manifest_bytes).map_err(|_| "资源包清单 JSON 格式无效")?;
    validate_manifest(&manifest, pack_id)?;

    {
        let mut tasks = manager.tasks.lock().await;
        if let Some(t) = tasks.get_mut(key).filter(|t| t.run_id == run_id) {
            t.available_version = Some(manifest.version.clone());
            t.total_bytes = manifest.size;
            t.total_files = manifest.file_count;
        } else {
            return Err("安装已取消".into());
        }
    }

    let tmp_dir = pack_dir.join(format!(".tmp-{}", uuid::Uuid::new_v4().simple()));
    no_links(root, &tmp_dir)?;
    fs::create_dir_all(&tmp_dir).map_err(|_| "创建资源包临时目录失败")?;
    let zip_path = tmp_dir.join("pack.zip");
    let staged_dir = tmp_dir.join("extracted");

    let job_result: Result<(), String> = async {
        let zip_url = format!("{source_base}/{}", manifest.file);
        let (client, target_url, host_hdr) =
            crate::gateway::pack_http_client(app, &zip_url).await?;
        let mut req = client.get(target_url).timeout(Duration::from_secs(600));
        if let Some(host) = host_hdr {
            req = req.header(reqwest::header::HOST, host);
        }
        let resp = req
            .send()
            .await
            .map_err(|_| "下载资源包失败，请检查网络或源地址".to_owned())?;
        if resp.status().is_redirection() {
            return Err("资源包下载禁止重定向".into());
        }
        if !resp.status().is_success() {
            return Err(format!("下载资源包失败 (HTTP {})", resp.status().as_u16()));
        }
        if let Some(cl) = resp.content_length() {
            if cl > MAX_PACK_SIZE || cl != manifest.size {
                return Err("资源包响应大小与清单不符".into());
            }
        }

        let mut out_file = fs::File::create(&zip_path).map_err(|_| "创建资源包临时文件失败")?;
        let mut stream = resp.bytes_stream();
        let mut downloaded: u64 = 0;
        let mut last_update = Instant::now() - Duration::from_secs(1);
        while let Some(chunk) = stream.next().await {
            if is_cancelled(&cancel) {
                return Err("安装已取消".into());
            }
            let chunk = chunk.map_err(|_| "资源包下载中断")?;
            let next_total = downloaded
                .checked_add(chunk.len() as u64)
                .ok_or("资源包大小溢出")?;
            if next_total > manifest.size || next_total > MAX_PACK_SIZE {
                return Err("资源包实际大小超出清单声明".into());
            }
            out_file
                .write_all(&chunk)
                .map_err(|_| "写入资源包临时文件失败")?;
            downloaded = next_total;
            if downloaded == manifest.size || last_update.elapsed() >= Duration::from_millis(100) {
                last_update = Instant::now();
                if let Ok(mut tasks) = manager.tasks.try_lock() {
                    if let Some(t) = tasks.get_mut(key).filter(|t| t.run_id == run_id) {
                        t.downloaded_bytes = downloaded;
                    }
                }
            }
        }
        out_file.flush().map_err(|_| "刷新资源包临时文件失败")?;
        drop(out_file);
        if downloaded != manifest.size {
            return Err("资源包下载不完整".into());
        }

        {
            let mut tasks = manager.tasks.lock().await;
            if let Some(t) = tasks.get_mut(key).filter(|t| t.run_id == run_id) {
                t.downloaded_bytes = downloaded;
                t.state = "verifying".into();
            } else {
                return Err("安装已取消".into());
            }
        }

        let root_v = root.to_path_buf();
        let zip_v = zip_path.clone();
        let staged_v = staged_dir.clone();
        let manifest_v = manifest.clone();
        let cancel_v = cancel.clone();
        let manager_v = manager.clone();
        let key_v = key.clone();

        let (file_count, installed_bytes) = tokio::task::spawn_blocking(move || {
            verify_file_sha256(&zip_v, manifest_v.size, &manifest_v.sha256, &cancel_v)?;
            {
                let mut tasks = manager_v.tasks.blocking_lock();
                if let Some(t) = tasks.get_mut(&key_v).filter(|t| t.run_id == run_id) {
                    t.state = "extracting".into();
                } else {
                    return Err("安装已取消".into());
                }
            }
            let mut last_emit = Instant::now() - Duration::from_secs(1);
            extract_stored_zip_to_dir(
                &zip_v,
                &staged_v,
                &root_v,
                &manifest_v,
                &cancel_v,
                |done, total| {
                    if done == total || last_emit.elapsed() >= Duration::from_millis(100) {
                        last_emit = Instant::now();
                        if let Ok(mut tasks) = manager_v.tasks.try_lock() {
                            if let Some(t) = tasks.get_mut(&key_v).filter(|t| t.run_id == run_id) {
                                t.extracted_files = done;
                                t.total_files = total;
                            }
                        }
                    }
                },
            )
        })
        .await
        .map_err(|_| "资源包校验或解压任务异常中断".to_owned())??;

        if is_cancelled(&cancel) {
            return Err("安装已取消".into());
        }
        commit_extracted_pack(
            root,
            &pack_dir,
            &tmp_dir,
            &staged_dir,
            &manifest,
            file_count,
            installed_bytes,
        )?;
        Ok(())
    }
    .await;

    if no_links(root, &tmp_dir).is_ok() {
        let _ = fs::remove_dir_all(&tmp_dir);
    }
    job_result
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::header;

    fn build_zip(entries: &[(&str, &[u8], u16, u16)], comment: &[u8]) -> Vec<u8> {
        let mut body = Vec::new();
        let mut central = Vec::new();
        for &(name, data, method, flags) in entries {
            let name_bytes = name.as_bytes();
            let crc = crc32fast::hash(data);
            let offset = body.len() as u32;
            let size = data.len() as u32;
            let name_len = name_bytes.len() as u16;
            // Local file header
            body.extend_from_slice(&0x04034b50u32.to_le_bytes());
            body.extend_from_slice(&20u16.to_le_bytes());
            body.extend_from_slice(&flags.to_le_bytes());
            body.extend_from_slice(&method.to_le_bytes());
            body.extend_from_slice(&0u16.to_le_bytes());
            body.extend_from_slice(&0u16.to_le_bytes());
            body.extend_from_slice(&crc.to_le_bytes());
            body.extend_from_slice(&size.to_le_bytes());
            body.extend_from_slice(&size.to_le_bytes());
            body.extend_from_slice(&name_len.to_le_bytes());
            body.extend_from_slice(&0u16.to_le_bytes());
            body.extend_from_slice(name_bytes);
            body.extend_from_slice(data);
            // Central directory header
            central.extend_from_slice(&0x02014b50u32.to_le_bytes());
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&flags.to_le_bytes());
            central.extend_from_slice(&method.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&crc.to_le_bytes());
            central.extend_from_slice(&size.to_le_bytes());
            central.extend_from_slice(&size.to_le_bytes());
            central.extend_from_slice(&name_len.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u32.to_le_bytes());
            central.extend_from_slice(&offset.to_le_bytes());
            central.extend_from_slice(name_bytes);
        }
        let cd_offset = body.len() as u32;
        let cd_size = central.len() as u32;
        let count = entries.len() as u16;
        let mut out = body;
        out.extend_from_slice(&central);
        out.extend_from_slice(&0x06054b50u32.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&count.to_le_bytes());
        out.extend_from_slice(&count.to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&(comment.len() as u16).to_le_bytes());
        out.extend_from_slice(comment);
        out
    }

    fn sha256_hex(data: &[u8]) -> String {
        let mut ctx = Context::new(&SHA256);
        ctx.update(data);
        bytes_to_hex(ctx.finish().as_ref())
    }

    fn make_manifest(zip_bytes: &[u8], version: &str, entry: &str, file_count: usize) -> PackManifest {
        PackManifest {
            schema_version: 1,
            pack_id: "pvz".into(),
            version: version.into(),
            entry: entry.into(),
            file: format!("pvz-{version}.zip"),
            size: zip_bytes.len() as u64,
            sha256: sha256_hex(zip_bytes),
            file_count,
        }
    }

    fn temp_test_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("opsdeck-pack-{name}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn stored_zip_extract_supports_comment_and_commits_cleanly() {
        let root = temp_test_dir("valid");
        let data_dir = root.join("data").join("cn.opsdeck.test");
        let pack_dir = pack_root_dir(&data_dir, "pvz");
        let tmp_dir = pack_dir.join(".tmp-1");
        let staged = tmp_dir.join("extracted");
        fs::create_dir_all(&tmp_dir).unwrap();

        let html = b"<!doctype html><html><head><title>PVZ</title></head><body>ok</body></html>";
        let zip_bytes = build_zip(
            &[
                ("assets/", b"", 0, 0),
                ("index.html", html, 0, 0),
                ("assets/data.bin", b"0123456789abcdef", 0, 0),
            ],
            b"opsdeck-pack-comment",
        );
        let zip_path = tmp_dir.join("pack.zip");
        fs::write(&zip_path, &zip_bytes).unwrap();
        let manifest = make_manifest(&zip_bytes, "1.0.0", "index.html", 2);
        validate_manifest(&manifest, "pvz").unwrap();

        let cancel = AtomicBool::new(false);
        let (count, bytes) =
            extract_stored_zip_to_dir(&zip_path, &staged, &root, &manifest, &cancel, |_, _| {})
                .unwrap();
        assert_eq!(count, 2);
        assert_eq!(bytes, html.len() as u64 + 16);

        let cur = commit_extracted_pack(&root, &pack_dir, &tmp_dir, &staged, &manifest, count, bytes)
            .unwrap();
        assert_eq!(cur.version, "1.0.0");
        assert!(read_current_pack(&root, &data_dir, "pvz").is_some());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn stored_zip_rejects_deflate_traversal_bad_crc_and_bad_sha() {
        let root = temp_test_dir("reject");
        let cancel = AtomicBool::new(false);

        // Deflate method = 8
        let deflate_zip = build_zip(&[("index.html", b"<h1>x</h1>", 8, 0)], b"");
        let zp = root.join("deflate.zip");
        fs::write(&zp, &deflate_zip).unwrap();
        let err = extract_stored_zip_to_dir(
            &zp,
            &root.join("d1"),
            &root,
            &make_manifest(&deflate_zip, "1.0.0", "index.html", 1),
            &cancel,
            |_, _| {},
        )
        .unwrap_err();
        assert!(err.contains("STORED"), "unexpected error: {err}");

        // Path traversal
        let trav_zip = build_zip(&[("../evil.html", b"boom", 0, 0)], b"");
        let zp2 = root.join("trav.zip");
        fs::write(&zp2, &trav_zip).unwrap();
        assert!(extract_stored_zip_to_dir(
            &zp2,
            &root.join("d2"),
            &root,
            &make_manifest(&trav_zip, "1.0.0", "index.html", 1),
            &cancel,
            |_, _| {},
        )
        .is_err());

        // Bad CRC (even if manifest sha256 matches tampered zip)
        let mut bad_crc_zip = build_zip(&[("index.html", b"hello", 0, 0)], b"");
        let pos = bad_crc_zip.windows(5).position(|w| w == b"hello").unwrap();
        bad_crc_zip[pos] = b'H';
        let zp3 = root.join("badcrc.zip");
        fs::write(&zp3, &bad_crc_zip).unwrap();
        assert!(extract_stored_zip_to_dir(
            &zp3,
            &root.join("d3"),
            &root,
            &make_manifest(&bad_crc_zip, "1.0.0", "index.html", 1),
            &cancel,
            |_, _| {},
        )
        .is_err());

        // Bad SHA-256
        let good_zip = build_zip(&[("index.html", b"hello", 0, 0)], b"");
        let zp4 = root.join("badsha.zip");
        fs::write(&zp4, &good_zip).unwrap();
        let mut bad_manifest = make_manifest(&good_zip, "1.0.0", "index.html", 1);
        bad_manifest.sha256 = "0".repeat(64);
        assert!(extract_stored_zip_to_dir(
            &zp4,
            &root.join("d4"),
            &root,
            &bad_manifest,
            &cancel,
            |_, _| {},
        )
        .is_err());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn current_json_survives_failed_install() {
        let root = temp_test_dir("survive");
        let data_dir = root.join("data").join("cn.opsdeck.test");
        let pack_dir = pack_root_dir(&data_dir, "pvz");
        let tmp1 = pack_dir.join(".tmp-1");
        let staged1 = tmp1.join("extracted");
        fs::create_dir_all(&tmp1).unwrap();

        let v1_zip = build_zip(&[("index.html", b"<head></head>v1", 0, 0)], b"");
        let zp1 = tmp1.join("v1.zip");
        fs::write(&zp1, &v1_zip).unwrap();
        let m1 = make_manifest(&v1_zip, "1.0.0", "index.html", 1);
        let cancel = AtomicBool::new(false);
        let (c1, b1) = extract_stored_zip_to_dir(&zp1, &staged1, &root, &m1, &cancel, |_, _| {}).unwrap();
        commit_extracted_pack(&root, &pack_dir, &tmp1, &staged1, &m1, c1, b1).unwrap();

        // Simulate failed v2 install (bad sha256)
        let tmp2 = pack_dir.join(".tmp-2");
        let staged2 = tmp2.join("extracted");
        fs::create_dir_all(&tmp2).unwrap();
        let v2_zip = build_zip(&[("index.html", b"<head></head>v2", 0, 0)], b"");
        let zp2 = tmp2.join("v2.zip");
        fs::write(&zp2, &v2_zip).unwrap();
        let mut m2 = make_manifest(&v2_zip, "2.0.0", "index.html", 1);
        m2.sha256 = "f".repeat(64);
        assert!(extract_stored_zip_to_dir(&zp2, &staged2, &root, &m2, &cancel, |_, _| {}).is_err());

        let cur = read_current_pack(&root, &data_dir, "pvz").unwrap();
        assert_eq!(cur.version, "1.0.0");

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn serve_pack_injects_bridge_keeps_csp_and_supports_range() {
        let root = temp_test_dir("serve");
        let data_dir = root.join("data").join("cn.opsdeck.test");
        let pack_dir = pack_root_dir(&data_dir, "pvz");
        let tmp = pack_dir.join(".tmp-1");
        let staged = tmp.join("extracted");
        fs::create_dir_all(&tmp).unwrap();

        let html = b"<!doctype html><html><!-- <head> ignored --><HEAD lang=\"zh\"><title>t</title></HEAD><body>hi</body></html>";
        let bin = b"0123456789abcdef";
        let zip_bytes = build_zip(&[("index.html", html, 0, 0), ("data.bin", bin, 0, 0)], b"");
        let zp = tmp.join("p.zip");
        fs::write(&zp, &zip_bytes).unwrap();
        let m = make_manifest(&zip_bytes, "1.0.0", "index.html", 2);
        let (c, b) = extract_stored_zip_to_dir(&zp, &staged, &root, &m, &AtomicBool::new(false), |_, _| {}).unwrap();
        commit_extracted_pack(&root, &pack_dir, &tmp, &staged, &m, c, b).unwrap();

        // HTML entry injects bridge right after real <HEAD>, keeping script-src 'self'
        let resp = serve_pack_request(&root, &data_dir, "pvz", "", None).await;
        assert_eq!(resp.status(), StatusCode::OK);
        let csp = resp
            .headers()
            .get(header::CONTENT_SECURITY_POLICY)
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned();
        assert!(csp.contains("script-src 'self'"));
        assert!(!csp.contains("unsafe-inline'") || csp.contains("style-src 'self' 'unsafe-inline'"));
        assert!(csp.contains("frame-ancestors 'self'"));
        assert_eq!(
            resp.headers().get(header::X_FRAME_OPTIONS).unwrap().to_str().unwrap(),
            "SAMEORIGIN"
        );
        let body = axum::body::to_bytes(resp.into_body(), 1024 * 1024).await.unwrap();
        let text = String::from_utf8(body.to_vec()).unwrap();
        assert!(text.contains(r#"<HEAD lang="zh">
<script src="/packs/pvz/__opsdeck_pack_bridge.js"></script>"#));

        // Virtual bridge file
        let bridge_resp = serve_pack_request(&root, &data_dir, "pvz", "__opsdeck_pack_bridge.js", None).await;
        assert_eq!(bridge_resp.status(), StatusCode::OK);
        assert!(bridge_resp
            .headers()
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("application/javascript"));

        // Range request
        let range_resp = serve_pack_request(&root, &data_dir, "pvz", "data.bin", Some("bytes=2-5")).await;
        assert_eq!(range_resp.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            range_resp.headers().get(header::CONTENT_RANGE).unwrap().to_str().unwrap(),
            "bytes 2-5/16"
        );
        assert_eq!(
            range_resp.headers().get(header::ACCEPT_RANGES).unwrap().to_str().unwrap(),
            "bytes"
        );
        let slice = axum::body::to_bytes(range_resp.into_body(), 1024).await.unwrap();
        assert_eq!(&slice[..], b"2345");

        // Unsatisfiable range
        let bad_range = serve_pack_request(&root, &data_dir, "pvz", "data.bin", Some("bytes=99-100")).await;
        assert_eq!(bad_range.status(), StatusCode::RANGE_NOT_SATISFIABLE);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn source_url_normalization_and_validation() {
        assert_eq!(
            normalize_source_url("https://example.com/packs/pvz///").unwrap(),
            "https://example.com/packs/pvz"
        );
        assert_eq!(
            normalize_source_url("http://127.0.0.1:8080/").unwrap(),
            "http://127.0.0.1:8080"
        );
        assert!(normalize_source_url("ftp://example.com/pvz").is_err());
        assert!(normalize_source_url("https://user:pass@example.com/pvz").is_err());
        assert!(normalize_source_url("https://example.com/pvz?a=1").is_err());
        assert!(normalize_source_url("").is_err());
        assert!(valid_pack_id("pvz"));
        assert!(valid_pack_id("pvz-hd-2"));
        assert!(!valid_pack_id("PVZ"));
        assert!(!valid_pack_id("../pvz"));
        assert!(!valid_pack_id("1pvz"));
    }
}
