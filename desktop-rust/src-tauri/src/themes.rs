// 作者：Lethe；创建日期：2026-12-31。
// 外观扩展包管理器：Ed25519 验签、纯静态无压缩 ZIP 安全解包、GitHub Releases 目录拉取（gh-proxy 优先）及本机静态托管。
use crate::plugin_package::{self as package, Engines};
use crate::sync_util::MutexRecover;
use axum::{
    body::Body,
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::Manager;

pub const LIMIT: usize = 16 * 1024 * 1024;
pub const MAX_FILES: usize = 64;
pub const MAX_PLUGIN_CSS_BYTES: usize = 256 * 1024;
const MAX_CATALOG_BYTES: usize = 4 * 1024 * 1024;
const MAX_RELEASES_API_BYTES: usize = 2 * 1024 * 1024;
const GITHUB_REPO: &str = "alove77580/opsdeck";
const RELEASE_TAG_PREFIX: &str = "themes-v";
const GH_PROXY_PREFIX: &str = "https://gh-proxy.com/";
const STATIC_CSP: &str = "default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'";
const ALLOWED_EXTS: &[&str] = &[".css", ".json", ".svg", ".png", ".jpg", ".jpeg", ".webp", ".woff2"];
const RENDER_ENGINES: &[&str] = &[
    "liquid-glass-v1",
    "ui-effects-v2",
    "page-reveal-v1",
    "seasonal-fx-v2",
];
const PERFORMANCE_TIERS: &[&str] = &["light", "medium-gpu", "high-gpu"];
const FORBIDDEN_FIELDS: &[&str] = &[
    "entry",
    "main",
    "script",
    "scripts",
    "background",
    "permissions",
    "contributes",
    "httpOrigins",
    "sessionPaths",
    "wasm",
    "html",
];

fn default_schema_version() -> u32 {
    1
}

fn default_performance_tier() -> String {
    "light".into()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeManifest {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub author: String,
    pub version: String,
    #[serde(default)]
    pub description: String,
    pub category: String,
    #[serde(default = "default_schema_version")]
    pub api_version: u32,
    #[serde(default)]
    pub engines: Option<Engines>,
    #[serde(default)]
    pub render_engines: Vec<String>,
    #[serde(default = "default_performance_tier")]
    pub performance_tier: String,
    #[serde(default)]
    pub requires_window_transparency: bool,
    #[serde(default)]
    pub entry_css: Option<String>,
    #[serde(default)]
    pub palettes_file: Option<String>,
    #[serde(default)]
    pub holiday_overrides: Option<String>,
    #[serde(default)]
    pub plugin_css: BTreeMap<String, String>,
    #[serde(default)]
    pub preview: Option<String>,
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub release_notes: String,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeRelease {
    pub manifest: ThemeManifest,
    pub url: String,
    #[serde(default)]
    pub asset: Option<String>,
    #[serde(default)]
    pub preview_asset: Option<String>,
    pub sha256: String,
    pub size: usize,
    #[serde(default)]
    pub preview_url: Option<String>,
    #[serde(default)]
    pub revoked: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeCatalog {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub kind: Option<String>,
    pub revision: u64,
    pub channel: String,
    #[serde(default)]
    pub themes: Vec<ThemeRelease>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct ActiveSelection {
    theme_pack: String,
    palette_pack: String,
    palette_id: String,
    seasonal_pack: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct InstalledTheme {
    release: ThemeRelease,
    #[serde(default)]
    enabled: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct ThemeRegistry {
    #[serde(default)]
    installed: BTreeMap<String, InstalledTheme>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ActiveOp {
    id: String,
    phase: String,
    downloaded: usize,
    total: usize,
}

#[derive(Clone, Debug)]
struct CatalogContext {
    catalog: ThemeCatalog,
    release_tag: String,
    assets: BTreeMap<String, String>,
    raw_signed: Vec<u8>,
}

struct ThemeState {
    registry: ThemeRegistry,
    catalog_ctx: Option<CatalogContext>,
    channel: String,
    error: String,
    transparency_applied: bool,
    active: ActiveSelection,
    active_op: Option<ActiveOp>,
    generation: u64,
}

#[derive(Clone)]
pub struct ThemeManager {
    app: tauri::AppHandle,
    root: PathBuf,
    state: Arc<Mutex<ThemeState>>,
    operation: Arc<tokio::sync::Mutex<()>>,
    refresh_lock: Arc<tokio::sync::Mutex<()>>,
    client: reqwest::Client,
}

/// 校验主题包 ID（对齐 scripts/theme-format-v2.cjs：`/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/`）。
pub fn valid_theme_id(id: &str) -> bool {
    if id.is_empty() || id.len() > 100 {
        return false;
    }
    let parts: Vec<&str> = id.split('-').collect();
    if parts.len() < 2 {
        return false;
    }
    let first = parts[0];
    if !first.bytes().next().is_some_and(|b| b.is_ascii_lowercase())
        || !first
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    {
        return false;
    }
    parts[1..].iter().all(|part| {
        !part.is_empty()
            && part
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    })
}

/// 校验主题包内静态资源相对路径：禁 `..`、绝对路径、隐藏文件/目录、保留设备名与非法字符，并强制扩展名白名单。
pub fn safe_theme_path(text: &str) -> Result<(), String> {
    if text.is_empty()
        || text.len() > 200
        || text.starts_with('/')
        || !text
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.-/@".contains(&c))
    {
        return Err("主题资源路径无效".into());
    }
    for part in text.split('/') {
        if part.is_empty() || part.starts_with('.') || part.ends_with('.') {
            return Err("主题资源路径禁止隐藏文件或相对跳转".into());
        }
        let stem = part.split('.').next().unwrap_or("").to_ascii_lowercase();
        if ["con", "prn", "aux", "nul"].contains(&stem.as_str())
            || (stem.len() == 4
                && (stem.starts_with("com") || stem.starts_with("lpt"))
                && stem.as_bytes()[3].is_ascii_digit())
        {
            return Err("主题资源路径包含保留名称".into());
        }
    }
    let lower = text.to_ascii_lowercase();
    if !ALLOWED_EXTS.iter().any(|ext| lower.ends_with(ext)) {
        return Err("主题包包含不允许的文件类型".into());
    }
    Ok(())
}

fn mime_for_theme_path(path: &str) -> Result<&'static str, String> {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".css") {
        Ok("text/css; charset=utf-8")
    } else if lower.ends_with(".json") {
        Ok("application/json; charset=utf-8")
    } else if lower.ends_with(".svg") {
        Ok("image/svg+xml")
    } else if lower.ends_with(".png") {
        Ok("image/png")
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        Ok("image/jpeg")
    } else if lower.ends_with(".webp") {
        Ok("image/webp")
    } else if lower.ends_with(".woff2") {
        Ok("font/woff2")
    } else {
        Err("不支持的主题资源类型".into())
    }
}

fn is_trusted_release_url(value: &str) -> bool {
    let Ok(url) = url::Url::parse(value) else {
        return false;
    };
    let expected_prefix = format!("/{GITHUB_REPO}/releases/download/{RELEASE_TAG_PREFIX}");
    url.scheme() == "https"
        && url.host_str() == Some("github.com")
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && url.path().starts_with(&expected_prefix)
        && !url.path().contains("..")
        && !url.path().contains('\\')
}

fn download_candidates(url: &str) -> Vec<String> {
    if !is_trusted_release_url(url) {
        return Vec::new();
    }
    vec![format!("{GH_PROXY_PREFIX}{url}"), url.to_owned()]
}

fn valid_palette_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

fn validate_css_path_field(path: &str, label: &str) -> Result<(), String> {
    safe_theme_path(path)?;
    if !path.to_ascii_lowercase().ends_with(".css") {
        return Err(format!("{label}必须是 .css 文件"));
    }
    Ok(())
}

fn validate_json_path_field(path: &str, label: &str) -> Result<(), String> {
    safe_theme_path(path)?;
    if !path.to_ascii_lowercase().ends_with(".json") {
        return Err(format!("{label}必须是 .json 文件"));
    }
    Ok(())
}

impl ThemeManifest {
    pub fn validate(&self) -> Result<(), String> {
        if !valid_theme_id(&self.id)
            || !matches!(self.category.as_str(), "full-theme" | "palette" | "seasonal-fx")
            || self.api_version != 1
            || self.name.trim().is_empty()
            || self.name.len() > 240
            || self.description.len() > 6000
            || FORBIDDEN_FIELDS.iter().any(|field| self.extra.contains_key(*field))
        {
            return Err("主题清单格式或类型不受支持".into());
        }
        package::version(&self.version)?;
        if let Some(engines) = &self.engines {
            if package::version(&engines.min)? >= package::version(&engines.max_exclusive)? {
                return Err("主题兼容区间无效".into());
            }
        }
        if !PERFORMANCE_TIERS.contains(&self.performance_tier.as_str()) {
            return Err("主题性能分级无效".into());
        }
        let mut seen_engines = HashSet::new();
        for engine in &self.render_engines {
            if !RENDER_ENGINES.contains(&engine.as_str()) || !seen_engines.insert(engine) {
                return Err("主题 renderEngines 声明无效".into());
            }
        }
        if self.files.is_empty() || self.files.len() > MAX_FILES {
            return Err("主题 files 白名单无效".into());
        }
        for file in &self.files {
            safe_theme_path(file)?;
        }
        if let Some(css) = &self.entry_css {
            validate_css_path_field(css, "主题样式入口")?;
        }
        if let Some(preview) = &self.preview {
            safe_theme_path(preview)?;
        }
        if let Some(palettes_file) = &self.palettes_file {
            validate_json_path_field(palettes_file, "背景配色文件")?;
        }
        if let Some(holiday_file) = &self.holiday_overrides {
            validate_json_path_field(holiday_file, "节日文案覆写文件")?;
        }
        if self.plugin_css.len() > 32 {
            return Err("插件样式映射数量过多".into());
        }
        for (plugin_id, css_path) in &self.plugin_css {
            if !package::valid_id(plugin_id) {
                return Err("插件样式映射中的插件编号无效".into());
            }
            validate_css_path_field(css_path, "插件样式")?;
        }
        Ok(())
    }

    pub fn compatible(&self, host: &str) -> bool {
        if self.validate().is_err() {
            return false;
        }
        match &self.engines {
            None => true,
            Some(engines) => matches!(
                (
                    package::version(host),
                    package::version(&engines.min),
                    package::version(&engines.max_exclusive)
                ),
                (Ok(h), Ok(min), Ok(max)) if h >= min && h < max
            ),
        }
    }

    fn referenced_files(&self) -> Vec<String> {
        let mut refs = Vec::new();
        for f in &self.files {
            refs.push(f.clone());
        }
        if let Some(css) = &self.entry_css {
            refs.push(css.clone());
        }
        if let Some(preview) = &self.preview {
            refs.push(preview.clone());
        }
        if let Some(palettes_file) = &self.palettes_file {
            refs.push(palettes_file.clone());
        }
        if let Some(holiday_file) = &self.holiday_overrides {
            refs.push(holiday_file.clone());
        }
        for css in self.plugin_css.values() {
            refs.push(css.clone());
        }
        refs
    }
}

/// 复用 `plugin_package::verify`（使用 `scripts/plugin-public.pem` Ed25519 公钥）校验并解析主题市场目录。
pub fn verify_catalog(raw: &[u8], channel: &str) -> Result<ThemeCatalog, String> {
    if raw.len() > MAX_CATALOG_BYTES {
        return Err("主题目录文件过大".into());
    }
    let payload = package::verify(raw).map_err(|_| "主题目录签名校验失败")?;
    let catalog: ThemeCatalog =
        serde_json::from_value(payload).map_err(|_| "主题目录格式无效")?;
    if catalog.schema_version != 1
        || catalog
            .kind
            .as_deref()
            .is_some_and(|k| k != "theme-catalog")
        || catalog.channel != channel
        || catalog.themes.len() > 128
    {
        return Err("主题目录通道或版本无效".into());
    }
    let mut ids = HashSet::new();
    for entry in &catalog.themes {
        entry.manifest.validate()?;
        if !ids.insert(&entry.manifest.id)
            || entry.size > LIMIT
            || entry.size < 22
            || entry.sha256.len() != 64
            || !entry
                .sha256
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
        {
            return Err("主题目录条目无效".into());
        }
        if !is_trusted_release_url(&entry.url) && safe_theme_path(&entry.url).is_err() {
            // 允许无后缀或归档扩展名（如 .zip/.opst）的相对路径，但严禁穿越和隐藏路径。
            validate_release_asset_rel(&entry.url)?;
        }
        if let Some(preview_url) = &entry.preview_url {
            if !is_trusted_release_url(preview_url) {
                safe_theme_path(preview_url)?;
            }
        }
    }
    Ok(catalog)
}

fn validate_release_asset_rel(text: &str) -> Result<(), String> {
    if text.is_empty()
        || text.len() > 200
        || text.starts_with('/')
        || !text
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.-/".contains(&c))
    {
        return Err("主题包下载地址无效".into());
    }
    for part in text.split('/') {
        if part.is_empty() || part.starts_with('.') || part.ends_with('.') {
            return Err("主题包下载地址无效".into());
        }
    }
    let lower = text.to_ascii_lowercase();
    if !(lower.ends_with(".zip") || lower.ends_with(".ostp")) {
        return Err("主题包仅支持 .zip 或 .ostp 归档".into());
    }
    Ok(())
}

fn u16_at(b: &[u8], n: usize) -> Result<usize, String> {
    let end = n.checked_add(2).ok_or("ZIP 越界")?;
    let slice = b.get(n..end).ok_or("ZIP 越界")?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]) as usize)
}

fn u32_at(b: &[u8], n: usize) -> Result<usize, String> {
    let end = n.checked_add(4).ok_or("ZIP 越界")?;
    let slice = b.get(n..end).ok_or("ZIP 越界")?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]) as usize)
}

/// 纯静态确定性无压缩 ZIP 解包校验（上限 16 MB、最多 64 文件、禁链接/隐藏文件/穿越/脚本与 HTML/WASM）。
pub fn unpack_theme_zip(
    raw: &[u8],
    release: &ThemeRelease,
) -> Result<BTreeMap<String, Vec<u8>>, String> {
    if raw.len() != release.size
        || raw.len() > LIMIT
        || raw.len() < 22
        || package::hash(raw) != release.sha256
    {
        return Err("主题包大小或 SHA-256 摘要不符".into());
    }
    let end = raw.len() - 22;
    if u32_at(raw, end)? != 0x06054b50
        || u16_at(raw, end + 4)? != 0
        || u16_at(raw, end + 6)? != 0
        || u16_at(raw, end + 20)? != 0
    {
        return Err("主题包 ZIP 尾部无效".into());
    }
    let count = u16_at(raw, end + 10)?;
    let start = u32_at(raw, end + 16)?;
    let cd_size = u32_at(raw, end + 12)?;
    if count == 0
        || count > MAX_FILES
        || count != u16_at(raw, end + 8)?
        || start.checked_add(cd_size) != Some(end)
    {
        return Err("主题包文件数量或 ZIP 索引无效".into());
    }
    let mut cursor = start;
    let mut offset = 0usize;
    let mut files = BTreeMap::new();
    let mut names = HashSet::new();
    for _ in 0..count {
        let header_end = cursor.checked_add(46).ok_or("ZIP 条目无效")?;
        if header_end > end || u32_at(raw, cursor)? != 0x02014b50 {
            return Err("ZIP 条目无效".into());
        }
        let size = u32_at(raw, cursor + 24)?;
        let len = u16_at(raw, cursor + 28)?;
        let next = header_end.checked_add(len).ok_or("ZIP 属性不受支持")?;
        let data_start = offset
            .checked_add(30)
            .and_then(|v| v.checked_add(len))
            .ok_or("ZIP 属性不受支持")?;
        let data_end = data_start.checked_add(size).ok_or("ZIP 属性不受支持")?;
        if next > end
            || u16_at(raw, cursor + 8)? != 0
            || u16_at(raw, cursor + 10)? != 0
            || u32_at(raw, cursor + 20)? != size
            || u16_at(raw, cursor + 30)? != 0
            || u16_at(raw, cursor + 32)? != 0
            || u32_at(raw, cursor + 38)? != 0
            || u32_at(raw, cursor + 42)? != offset
            || data_end > start
            || u32_at(raw, offset)? != 0x04034b50
            || u16_at(raw, offset + 6)? != 0
            || u16_at(raw, offset + 8)? != 0
            || u16_at(raw, offset + 26)? != len
            || u16_at(raw, offset + 28)? != 0
            || u32_at(raw, offset + 18)? != size
            || u32_at(raw, offset + 22)? != size
        {
            return Err("主题包 ZIP 属性不受支持（仅允许无压缩纯静态确定性归档）".into());
        }
        let name = std::str::from_utf8(&raw[header_end..next])
            .map_err(|_| "ZIP 文件名编码无效")?
            .to_owned();
        safe_theme_path(&name)?;
        if !names.insert(name.to_ascii_lowercase())
            || raw[offset + 30..data_start] != raw[header_end..next]
        {
            return Err("主题包存在重名或路径冲突".into());
        }
        let data = &raw[data_start..data_end];
        let crc = crc32fast::hash(data) as usize;
        if crc != u32_at(raw, cursor + 16)? || crc != u32_at(raw, offset + 14)? {
            return Err("主题包 CRC 校验失败".into());
        }
        files.insert(name, data.to_vec());
        offset = data_end;
        cursor = next;
    }
    if cursor != end || offset != start {
        return Err("主题包内容不完整".into());
    }
    for name in &names {
        if names
            .iter()
            .any(|other| other.starts_with(&format!("{name}/")))
        {
            return Err("主题包文件与目录路径冲突".into());
        }
    }
    let manifest_bytes = files.get("theme.json").ok_or("主题清单 theme.json 缺失")?;
    let manifest_val: Value =
        serde_json::from_slice(manifest_bytes).map_err(|_| "主题清单 JSON 无效")?;
    if FORBIDDEN_FIELDS
        .iter()
        .any(|field| manifest_val.get(*field).is_some())
    {
        return Err("不支持可执行主题入口".into());
    }
    let manifest: ThemeManifest =
        serde_json::from_value(manifest_val).map_err(|_| "主题清单字段无效")?;
    manifest.validate()?;
    if serde_json::to_value(&manifest).ok() != serde_json::to_value(&release.manifest).ok() {
        return Err("主题包清单与签名目录不一致".into());
    }
    for required in manifest.referenced_files() {
        if !files.contains_key(&required) {
            return Err(format!("主题包缺少清单声明的文件：{required}"));
        }
    }
    for (plugin_id, css_path) in &manifest.plugin_css {
        if let Some(bytes) = files.get(css_path) {
            if bytes.len() > MAX_PLUGIN_CSS_BYTES {
                return Err(format!("插件样式文件超出 256 KB 上限：{plugin_id}"));
            }
            if std::str::from_utf8(bytes).is_err() {
                return Err(format!("插件样式文件不是有效 UTF-8：{plugin_id}"));
            }
        }
    }
    Ok(files)
}

fn json_write(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    let raw = serde_json::to_vec_pretty(value).map_err(|_| "主题状态编码失败")?;
    fs::write(&tmp, raw)
        .and_then(|_| fs::rename(&tmp, path))
        .map_err(|_| {
            let _ = fs::remove_file(&tmp);
            "主题状态保存失败".to_owned()
        })
}

fn no_links(root: &Path, path: &Path) -> Result<(), String> {
    let relative = path.strip_prefix(root).map_err(|_| "主题目录越界")?;
    let mut current = root.to_path_buf();
    for part in std::iter::once(None).chain(relative.components().map(Some)) {
        if let Some(part) = part {
            current.push(part);
        }
        if let Ok(meta) = fs::symlink_metadata(&current) {
            if meta.file_type().is_symlink() {
                return Err("主题目录包含符号链接".into());
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    return Err("主题目录包含重解析点".into());
                }
            }
        }
    }
    Ok(())
}

fn prune_theme_versions(root: &Path, id: &str, keep_version: &str) {
    if !valid_theme_id(id) || package::version(keep_version).is_err() {
        return;
    }
    let parent = root.join(id);
    let keep_dir = parent.join(keep_version);
    if no_links(root, &keep_dir).is_err()
        || !fs::symlink_metadata(&keep_dir.join("package.ostp"))
            .map(|m| m.file_type().is_file())
            .unwrap_or(false)
        || !fs::symlink_metadata(&keep_dir.join("catalog-signed.json"))
            .map(|m| m.file_type().is_file())
            .unwrap_or(false)
    {
        return;
    }
    let Ok(entries) = fs::read_dir(&parent) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if name == keep_version {
            continue;
        }
        let path = entry.path();
        if no_links(root, &path).is_err() {
            continue;
        }
        if let Ok(meta) = fs::symlink_metadata(&path) {
            if meta.file_type().is_dir() {
                let _ = fs::remove_dir_all(&path);
            } else if name.to_string_lossy().ends_with(".tmp") && meta.file_type().is_file() {
                let _ = fs::remove_file(&path);
            }
        }
    }
}

fn prune_root_tmp(root: &Path) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.ends_with(".tmp") {
            continue;
        }
        let path = entry.path();
        if no_links(root, &path).is_err() {
            continue;
        }
        if let Ok(meta) = fs::symlink_metadata(&path) {
            if meta.file_type().is_dir() {
                let _ = fs::remove_dir_all(&path);
            } else if meta.file_type().is_file() {
                let _ = fs::remove_file(&path);
            }
        }
    }
}

fn prune_all_theme_versions(root: &Path, registry: &ThemeRegistry) {
    prune_root_tmp(root);
    for (id, installed) in &registry.installed {
        if installed.release.manifest.id == *id {
            prune_theme_versions(root, id, &installed.release.manifest.version);
        }
    }
}

fn verify_installed_on_disk(root: &Path, installed: &InstalledTheme) -> Result<BTreeMap<String, Vec<u8>>, String> {
    let manifest = &installed.release.manifest;
    manifest.validate()?;
    let ver_dir = root.join(&manifest.id).join(&manifest.version);
    let pkg_path = ver_dir.join("package.ostp");
    let sig_path = ver_dir.join("catalog-signed.json");
    no_links(root, &pkg_path)?;
    no_links(root, &sig_path)?;
    let pkg_meta = fs::metadata(&pkg_path).map_err(|_| "已安装主题包缺失")?;
    if pkg_meta.len() > LIMIT as u64 {
        return Err("已安装主题包大小异常".into());
    }
    let signed_raw = fs::read(&sig_path).map_err(|_| "已安装主题签名缺失")?;
    let payload = package::verify(&signed_raw).map_err(|_| "已安装主题签名校验失败")?;
    let catalog: ThemeCatalog =
        serde_json::from_value(payload).map_err(|_| "已安装主题签名内容无效")?;
    let signed_release = catalog
        .themes
        .into_iter()
        .find(|r| {
            r.manifest.id == manifest.id
                && r.manifest.version == manifest.version
                && r.sha256 == installed.release.sha256
                && r.size == installed.release.size
        })
        .ok_or("已安装主题与签名记录不符")?;
    let raw = fs::read(&pkg_path).map_err(|_| "读取已安装主题包失败")?;
    unpack_theme_zip(&raw, &signed_release)
}

fn write_extracted_files(root: &Path, dest: &Path, files: &BTreeMap<String, Vec<u8>>) -> Result<(), String> {
    let files_dir = dest.join("files");
    fs::create_dir_all(&files_dir).map_err(|_| "创建主题资源目录失败")?;
    for (rel, data) in files {
        safe_theme_path(rel)?;
        let target = files_dir.join(rel);
        no_links(root, &target)?;
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|_| "创建主题子目录失败")?;
        }
        fs::write(&target, data).map_err(|_| "写入主题静态资源失败")?;
    }
    Ok(())
}

fn read_pack_json_file(root: &Path, inst: &InstalledTheme, rel_path: &str) -> Option<Value> {
    validate_json_path_field(rel_path, "主题数据文件").ok()?;
    let target = root
        .join(&inst.release.manifest.id)
        .join(&inst.release.manifest.version)
        .join("files")
        .join(rel_path);
    no_links(root, &target).ok()?;
    let meta = fs::symlink_metadata(&target).ok()?;
    if !meta.file_type().is_file() || meta.len() > MAX_PLUGIN_CSS_BYTES as u64 {
        return None;
    }
    let bytes = fs::read(&target).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn read_pack_palettes(root: &Path, inst: &InstalledTheme) -> Vec<Value> {
    let Some(rel) = inst.release.manifest.palettes_file.as_deref() else {
        return Vec::new();
    };
    match read_pack_json_file(root, inst, rel) {
        Some(Value::Array(items)) => items,
        Some(Value::Object(obj)) => obj
            .get("palettes")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
        _ => Vec::new(),
    }
}

fn read_pack_holiday_overrides(root: &Path, inst: &InstalledTheme) -> Value {
    let Some(rel) = inst.release.manifest.holiday_overrides.as_deref() else {
        return json!({});
    };
    match read_pack_json_file(root, inst, rel) {
        Some(Value::Object(obj)) => obj
            .get("holidays")
            .filter(|v| v.is_object())
            .cloned()
            .unwrap_or(Value::Object(obj)),
        _ => json!({}),
    }
}

fn palette_exists_in_installed(root: &Path, inst: &InstalledTheme, palette_id: &str) -> bool {
    read_pack_palettes(root, inst)
        .iter()
        .any(|p| p.get("id").and_then(Value::as_str) == Some(palette_id))
}

fn reconcile_selection(
    root: &Path,
    registry: &mut ThemeRegistry,
    active: &mut ActiveSelection,
    verify_active_integrity: bool,
) -> bool {
    let mut changed = false;
    let check_slot = |slot: &mut String, category: &str, registry: &ThemeRegistry| -> bool {
        if slot.is_empty() {
            return false;
        }
        let ok = registry.installed.get(slot.as_str()).is_some_and(|inst| {
            if inst.release.manifest.category != category {
                return false;
            }
            if verify_active_integrity {
                verify_installed_on_disk(root, inst).is_ok()
            } else {
                let ver_dir = root.join(&inst.release.manifest.id).join(&inst.release.manifest.version);
                no_links(root, &ver_dir).is_ok()
                    && ver_dir.join("package.ostp").is_file()
                    && ver_dir.join("catalog-signed.json").is_file()
            }
        });
        if !ok {
            slot.clear();
            true
        } else {
            false
        }
    };
    changed |= check_slot(&mut active.theme_pack, "full-theme", registry);
    changed |= check_slot(&mut active.palette_pack, "palette", registry);
    changed |= check_slot(&mut active.seasonal_pack, "seasonal-fx", registry);
    if !active.palette_id.is_empty() {
        let in_palette_pack = registry
            .installed
            .get(&active.palette_pack)
            .is_some_and(|p| palette_exists_in_installed(root, p, &active.palette_id));
        let in_theme_pack = registry
            .installed
            .get(&active.theme_pack)
            .is_some_and(|p| palette_exists_in_installed(root, p, &active.palette_id));
        if !in_palette_pack && !in_theme_pack {
            active.palette_id.clear();
            changed = true;
        }
    }
    for (id, inst) in registry.installed.iter_mut() {
        let should_enable = *id == active.theme_pack
            || *id == active.palette_pack
            || *id == active.seasonal_pack;
        if inst.enabled != should_enable {
            inst.enabled = should_enable;
            changed = true;
        }
    }
    changed
}

fn active_requires_transparency_from_state(state: &ThemeState) -> bool {
    if state.active.theme_pack.is_empty() {
        return false;
    }
    state
        .registry
        .installed
        .get(&state.active.theme_pack)
        .is_some_and(|inst| inst.enabled && inst.release.manifest.requires_window_transparency)
}

fn read_plugin_css_from_state(root: &Path, state: &ThemeState, plugin_id: &str) -> Option<String> {
    if !package::valid_id(plugin_id) || state.active.theme_pack.is_empty() {
        return None;
    }
    let inst = state.registry.installed.get(&state.active.theme_pack)?;
    if !inst.enabled || inst.release.manifest.category != "full-theme" {
        return None;
    }
    let css_rel = inst.release.manifest.plugin_css.get(plugin_id)?;
    validate_css_path_field(css_rel, "插件样式").ok()?;
    let target = root
        .join(&inst.release.manifest.id)
        .join(&inst.release.manifest.version)
        .join("files")
        .join(css_rel);
    no_links(root, &target).ok()?;
    let meta = fs::symlink_metadata(&target).ok()?;
    if !meta.file_type().is_file() || meta.len() > MAX_PLUGIN_CSS_BYTES as u64 {
        return None;
    }
    let bytes = fs::read(&target).ok()?;
    if bytes.len() > MAX_PLUGIN_CSS_BYTES {
        return None;
    }
    String::from_utf8(bytes).ok()
}

pub fn init(app: &tauri::AppHandle, data: PathBuf) {
    let root = data.join("themes-v2");
    let _ = fs::create_dir_all(&root);
    let mut registry = fs::read(root.join("registry.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<ThemeRegistry>(&b).ok())
        .unwrap_or_default();
    prune_all_theme_versions(&root, &registry);
    let channel = fs::read_to_string(root.join("channel"))
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|c| c == "stable" || c == "beta")
        .unwrap_or_else(|| "stable".into());
    let prefs = crate::desktop::preferences(app);
    let mut active = ActiveSelection {
        theme_pack: prefs.active_theme_pack,
        palette_pack: prefs.active_palette_pack,
        palette_id: prefs.active_palette_id,
        seasonal_pack: prefs.active_seasonal_pack,
    };
    if reconcile_selection(&root, &mut registry, &mut active, true) {
        let _ = json_write(&root.join("registry.json"), &registry);
        let _ = crate::desktop::update_theme_preferences(
            app,
            active.theme_pack.clone(),
            active.palette_pack.clone(),
            active.palette_id.clone(),
            active.seasonal_pack.clone(),
        );
    }
    let manager = ThemeManager {
        app: app.clone(),
        root,
        state: Arc::new(Mutex::new(ThemeState {
            registry,
            catalog_ctx: None,
            channel,
            error: String::new(),
            transparency_applied: false,
            active,
            active_op: None,
            generation: 0,
        })),
        operation: Arc::new(tokio::sync::Mutex::new(())),
        refresh_lock: Arc::new(tokio::sync::Mutex::new(())),
        client: crate::distribution::client(),
    };
    app.manage(manager);
}

/// 查询当前已启用主主题包是否声明需要透明窗口；默认无主题包时返回 `false`。
pub fn active_requires_transparency(app: &tauri::AppHandle) -> bool {
    app.try_state::<ThemeManager>()
        .map(|mgr| active_requires_transparency_from_state(&mgr.state.recover_lock()))
        .unwrap_or(false)
}

/// 记录主窗口创建时实际应用的透明状态，供快照判断 `restartRequiredForTransparency`。
pub fn mark_transparency_applied(app: &tauri::AppHandle, applied: bool) {
    if let Some(mgr) = app.try_state::<ThemeManager>() {
        mgr.state.recover_lock().transparency_applied = applied;
    }
}

/// 仅从已启用的 `activeThemePack` 读取清单声明的 `pluginCss[plugin_id]`（<= 256 KB）。
pub fn active_plugin_css(app: &tauri::AppHandle, plugin_id: &str) -> Option<String> {
    let mgr = app.try_state::<ThemeManager>()?;
    let state = mgr.state.recover_lock();
    read_plugin_css_from_state(&mgr.root, &state, plugin_id)
}

pub fn snapshot(app: &tauri::AppHandle) -> Value {
    let Some(mgr) = app.try_state::<ThemeManager>() else {
        return json!({
            "channel": "stable",
            "error": "",
            "transparencyApplied": false,
            "restartRequiredForTransparency": false,
            "active": {
                "themePack": "",
                "palettePack": "",
                "paletteId": "",
                "seasonalPack": ""
            },
            "activeOp": null,
            "installed": [],
            "catalog": []
        });
    };
    mgr.snapshot_value()
}

pub async fn handle_action(app: &tauri::AppHandle, payload: Value) -> Result<Value, String> {
    let mgr = app
        .try_state::<ThemeManager>()
        .ok_or("外观主题管理器尚未初始化")?
        .inner()
        .clone();
    let act = payload["action"].as_str().unwrap_or("list");
    let id = payload["id"].as_str().unwrap_or("");
    if act != "list" {
        mgr.action(act, id, &payload).await?;
    }
    Ok(mgr.snapshot_value())
}

pub async fn serve_static(
    app: &tauri::AppHandle,
    id: &str,
    version: &str,
    rel_path: &str,
) -> Response {
    let not_found = || {
        (
            StatusCode::NOT_FOUND,
            axum::Json(json!({ "error": "主题资源不存在" })),
        )
            .into_response()
    };
    let forbidden = || {
        (
            StatusCode::FORBIDDEN,
            axum::Json(json!({ "error": "主题资源路径不允许访问" })),
        )
            .into_response()
    };
    if !valid_theme_id(id) || package::version(version).is_err() {
        return forbidden();
    }
    if safe_theme_path(rel_path).is_err() {
        return forbidden();
    }
    let Ok(mime) = mime_for_theme_path(rel_path) else {
        return forbidden();
    };
    let Some(mgr) = app.try_state::<ThemeManager>() else {
        return not_found();
    };
    let is_installed_version = {
        let s = mgr.state.recover_lock();
        s.registry
            .installed
            .get(id)
            .is_some_and(|inst| inst.release.manifest.version == version)
    };
    if !is_installed_version {
        return not_found();
    }
    let target = mgr.root.join(id).join(version).join("files").join(rel_path);
    if no_links(&mgr.root, &target).is_err() {
        return forbidden();
    }
    let Ok(meta) = fs::symlink_metadata(&target) else {
        return not_found();
    };
    if !meta.file_type().is_file() || meta.len() > LIMIT as u64 {
        return not_found();
    }
    let Ok(bytes) = fs::read(&target) else {
        return not_found();
    };
    let mut response = Response::new(Body::from(bytes));
    *response.status_mut() = StatusCode::OK;
    response
        .headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    response.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    response.headers_mut().insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(STATIC_CSP),
    );
    response.headers_mut().insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store"),
    );
    response
}

impl ThemeManager {
    fn snapshot_value(&self) -> Value {
        let s = self.state.recover_lock();
        let catalog_map: BTreeMap<&str, &ThemeRelease> = s
            .catalog_ctx
            .as_ref()
            .map(|ctx| {
                ctx.catalog
                    .themes
                    .iter()
                    .map(|r| (r.manifest.id.as_str(), r))
                    .collect()
            })
            .unwrap_or_default();

        let installed: Vec<Value> = s
            .registry
            .installed
            .iter()
            .map(|(id, inst)| {
                let m = &inst.release.manifest;
                let base_url = format!("/themes/{}/{}/", id, m.version);
                let css_url = m.entry_css.as_ref().map(|css| format!("{base_url}{css}"));
                let preview_url = m.preview.as_ref().map(|p| format!("{base_url}{p}"));
                let palettes_url = m.palettes_file.as_ref().map(|p| format!("{base_url}{p}"));
                let palettes = read_pack_palettes(&self.root, inst);
                let holiday_overrides = read_pack_holiday_overrides(&self.root, inst);
                let latest = catalog_map.get(id.as_str()).copied();
                let latest_version = latest.map(|r| r.manifest.version.clone());
                let update_available = latest.is_some_and(|r| {
                    !r.revoked
                        && r.manifest.compatible(env!("CARGO_PKG_VERSION"))
                        && matches!(
                            (package::version(&r.manifest.version), package::version(&m.version)),
                            (Ok(lat), Ok(cur)) if lat > cur
                        )
                });
                json!({
                    "manifest": m,
                    "version": m.version,
                    "baseUrl": base_url,
                    "cssUrl": css_url,
                    "previewUrl": preview_url,
                    "palettesUrl": palettes_url,
                    "palettes": palettes,
                    "holidayOverrides": holiday_overrides,
                    "compatible": m.compatible(env!("CARGO_PKG_VERSION")),
                    "updateAvailable": update_available,
                    "latestVersion": latest_version,
                    "enabled": inst.enabled
                })
            })
            .collect();

        let catalog: Vec<Value> = s
            .catalog_ctx
            .as_ref()
            .map(|ctx| {
                ctx.catalog
                    .themes
                    .iter()
                    .map(|r| {
                        let inst = s.registry.installed.get(&r.manifest.id);
                        let installed_version = inst.map(|p| p.release.manifest.version.clone());
                        let update_available = inst.is_some_and(|p| {
                            !r.revoked
                                && r.manifest.compatible(env!("CARGO_PKG_VERSION"))
                                && matches!(
                                    (
                                        package::version(&r.manifest.version),
                                        package::version(&p.release.manifest.version)
                                    ),
                                    (Ok(lat), Ok(cur)) if lat > cur
                                )
                        });
                        let preview_url = r
                            .preview_asset
                            .as_deref()
                            .and_then(|name| ctx.assets.get(name))
                            .map(|url| format!("{GH_PROXY_PREFIX}{url}"))
                            .or_else(|| r.preview_url.clone());
                        json!({
                            "manifest": r.manifest,
                            "size": r.size,
                            "sha256": r.sha256,
                            "previewUrl": preview_url,
                            "revoked": r.revoked,
                            "compatible": r.manifest.compatible(env!("CARGO_PKG_VERSION")),
                            "installedVersion": installed_version,
                            "updateAvailable": update_available
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        let desired_transparency = active_requires_transparency_from_state(&s);
        let restart_required = desired_transparency != s.transparency_applied;

        json!({
            "channel": s.channel,
            "error": s.error,
            "transparencyApplied": s.transparency_applied,
            "restartRequiredForTransparency": restart_required,
            "active": {
                "themePack": s.active.theme_pack,
                "palettePack": s.active.palette_pack,
                "paletteId": s.active.palette_id,
                "seasonalPack": s.active.seasonal_pack
            },
            "activeOp": s.active_op,
            "installed": installed,
            "catalog": catalog
        })
    }

    fn emit_changed(&self) {
        for label in ["main", "plugin-market"] {
            if let Some(win) = self.app.get_webview_window(label) {
                let _ = win.eval("window.dispatchEvent(new Event('yunduo:themes-changed'))");
            }
        }
        if let Some(tray) = self.app.get_webview_window("tray") {
            let _ = tray.eval("window.dispatchEvent(new Event('yunduo:themes-changed'))");
            let _ = tray.eval("window.dispatchEvent(new Event('yunduo:tray-refresh'))");
        }
        crate::dynamic_plugins::sync_theme_css(&self.app);
    }

    fn set_active_op(&self, op: Option<ActiveOp>) {
        self.state.recover_lock().active_op = op;
    }

    fn sync_preferences(&self, active: &ActiveSelection) -> Result<(), String> {
        crate::desktop::update_theme_preferences(
            &self.app,
            active.theme_pack.clone(),
            active.palette_pack.clone(),
            active.palette_id.clone(),
            active.seasonal_pack.clone(),
        )
        .map(|_| ())
    }

    async fn download_asset(
        &self,
        url: &str,
        limit: usize,
        progress: Option<(&str, &str)>,
    ) -> Result<Vec<u8>, String> {
        let candidates = download_candidates(url);
        if candidates.is_empty() {
            return Err("主题资源下载地址不受信任".into());
        }
        let mut last_err = "主题资源下载失败".to_owned();
        for addr in candidates {
            let state = self.state.clone();
            let op_id = progress.map(|(id, _)| id.to_owned());
            let op_phase = progress.map(|(_, phase)| phase.to_owned());
            let res = crate::distribution::read_with_progress(
                &self.client,
                &addr,
                limit,
                Duration::from_secs(12),
                Duration::from_secs(15),
                |downloaded, total| {
                    if let (Some(id), Some(phase)) = (&op_id, &op_phase) {
                        let mut s = state.recover_lock();
                        s.active_op = Some(ActiveOp {
                            id: id.clone(),
                            phase: phase.clone(),
                            downloaded,
                            total,
                        });
                    }
                },
            )
            .await;
            match res {
                Ok(bytes) => return Ok(bytes),
                Err(err) => last_err = err,
            }
        }
        Err(last_err)
    }

    async fn fetch_release_catalog(
        &self,
        channel: &str,
    ) -> Result<Option<CatalogContext>, String> {
        let api_url = format!(
            "https://api.github.com/repos/{GITHUB_REPO}/releases?per_page=20"
        );
        let resp = tokio::time::timeout(
            Duration::from_secs(10),
            self.client
                .get(&api_url)
                .header(reqwest::header::ACCEPT, "application/vnd.github+json")
                .header(reqwest::header::USER_AGENT, "OpsDeck-Desktop")
                .send(),
        )
        .await
        .map_err(|_| "主题目录查询超时".to_owned())?
        .map_err(|_| "暂无法连接 GitHub 查询主题目录".to_owned())?;
        if resp.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if !resp.status().is_success() {
            return Err("暂无法读取在线主题目录".into());
        }
        let body = crate::distribution::read_response(resp, MAX_RELEASES_API_BYTES).await?;
        let releases: Vec<Value> =
            serde_json::from_slice(&body).map_err(|_| "GitHub Release 目录格式无效")?;
        let catalog_asset_name = if channel == "beta" {
            "themes-catalog-beta.json"
        } else {
            "themes-catalog.json"
        };
        let matched = releases.into_iter().find_map(|rel| {
            let draft = rel.get("draft").and_then(Value::as_bool).unwrap_or(true);
            let prerelease = rel
                .get("prerelease")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let tag = rel.get("tag_name").and_then(Value::as_str)?;
            if draft || !tag.starts_with(RELEASE_TAG_PREFIX) {
                return None;
            }
            if (channel == "stable" && prerelease) || (channel == "beta" && !prerelease) {
                return None;
            }
            let mut assets = BTreeMap::new();
            for asset in rel.get("assets").and_then(Value::as_array)? {
                let name = asset.get("name").and_then(Value::as_str)?;
                let dl = asset.get("browser_download_url").and_then(Value::as_str)?;
                if is_trusted_release_url(dl) {
                    assets.insert(name.to_owned(), dl.to_owned());
                }
            }
            let catalog_url = assets.get(catalog_asset_name)?.clone();
            Some((tag.to_owned(), catalog_url, assets))
        });
        let Some((release_tag, catalog_url, assets)) = matched else {
            return Ok(None);
        };
        let raw_signed = self
            .download_asset(&catalog_url, MAX_CATALOG_BYTES, None)
            .await?;
        let catalog = verify_catalog(&raw_signed, channel)?;
        Ok(Some(CatalogContext {
            catalog,
            release_tag,
            assets,
            raw_signed,
        }))
    }

    pub async fn refresh(&self) -> Result<(), String> {
        let _refresh_guard = self.refresh_lock.lock().await;
        let (channel, generation) = {
            let s = self.state.recover_lock();
            (s.channel.clone(), s.generation)
        };
        let outcome = self.fetch_release_catalog(&channel).await;
        match outcome {
            Ok(None) => {
                let mut s = self.state.recover_lock();
                if s.generation == generation {
                    s.catalog_ctx = None;
                    s.error = if channel == "beta" {
                        "抢先版通道暂未发布在线主题目录".into()
                    } else {
                        "暂未发布在线主题目录".into()
                    };
                }
                drop(s);
                self.emit_changed();
                Ok(())
            }
            Ok(Some(ctx)) => {
                let checkpoint = self.root.join(format!("catalog-{channel}.json"));
                if no_links(&self.root, &checkpoint).is_ok() {
                    if let Ok(old_raw) = fs::read(&checkpoint) {
                        if let Ok(old_cat) = verify_catalog(&old_raw, &channel) {
                            if ctx.catalog.revision < old_cat.revision
                                || (ctx.catalog.revision == old_cat.revision
                                    && package::verify(&ctx.raw_signed)?
                                        != package::verify(&old_raw)?)
                            {
                                let msg = "主题目录回退或同版本内容冲突".to_owned();
                                let mut s = self.state.recover_lock();
                                if s.generation == generation {
                                    s.error = msg.clone();
                                }
                                return Err(msg);
                            }
                        }
                    }
                    let tmp = checkpoint.with_extension("tmp");
                    let _ = fs::write(&tmp, &ctx.raw_signed)
                        .and_then(|_| fs::rename(&tmp, &checkpoint));
                }
                let mut s = self.state.recover_lock();
                if s.generation == generation {
                    s.catalog_ctx = Some(ctx);
                    s.error.clear();
                }
                drop(s);
                self.emit_changed();
                Ok(())
            }
            Err(err) => {
                let mut s = self.state.recover_lock();
                if s.generation == generation {
                    s.error = err.clone();
                }
                drop(s);
                self.emit_changed();
                Err(err)
            }
        }
    }

    fn resolve_release_download_url(ctx: &CatalogContext, release: &ThemeRelease) -> Result<String, String> {
        if is_trusted_release_url(&release.url) {
            return Ok(release.url.clone());
        }
        if let Some(asset_name) = &release.asset {
            if let Some(found) = ctx.assets.get(asset_name) {
                return Ok(found.clone());
            }
        }
        if let Some(found) = ctx.assets.get(&release.url) {
            return Ok(found.clone());
        }
        if let Some(base_name) = release.url.rsplit('/').next() {
            if let Some(found) = ctx.assets.get(base_name) {
                return Ok(found.clone());
            }
        }
        let candidate = format!(
            "https://github.com/{GITHUB_REPO}/releases/download/{}/{}",
            ctx.release_tag,
            release.url.trim_start_matches('/')
        );
        if is_trusted_release_url(&candidate) {
            Ok(candidate)
        } else {
            Err("主题包下载地址不受信任".into())
        }
    }

    async fn install_or_update(&self, id: &str) -> Result<(), String> {
        if !valid_theme_id(id) {
            return Err("主题包编号无效".into());
        }
        let has_catalog = self
            .state
            .recover_lock()
            .catalog_ctx
            .as_ref()
            .is_some_and(|ctx| ctx.catalog.themes.iter().any(|r| r.manifest.id == id));
        if !has_catalog {
            self.set_active_op(Some(ActiveOp {
                id: id.into(),
                phase: "同步主题目录".into(),
                downloaded: 0,
                total: 0,
            }));
            self.refresh().await?;
        }
        let (release, download_url, raw_signed_catalog, generation) = {
            let s = self.state.recover_lock();
            let ctx = s
                .catalog_ctx
                .as_ref()
                .ok_or("暂未发布在线主题目录")?;
            let r = ctx
                .catalog
                .themes
                .iter()
                .find(|r| r.manifest.id == id)
                .ok_or("主题目录中未找到该外观包")?
                .clone();
            if r.revoked || !r.manifest.compatible(env!("CARGO_PKG_VERSION")) {
                return Err("该主题包已撤回或与当前客户端不兼容".into());
            }
            if let Some(old) = s.registry.installed.get(id) {
                if package::version(&r.manifest.version)?
                    < package::version(&old.release.manifest.version)?
                    || (r.manifest.version == old.release.manifest.version
                        && r.sha256 != old.release.sha256)
                {
                    return Err("不允许降级或同版本替换主题包".into());
                }
            }
            let url = Self::resolve_release_download_url(ctx, &r)?;
            (r, url, ctx.raw_signed.clone(), s.generation)
        };
        self.set_active_op(Some(ActiveOp {
            id: id.into(),
            phase: "下载主题包".into(),
            downloaded: 0,
            total: release.size,
        }));
        let raw = self
            .download_asset(&download_url, LIMIT, Some((id, "下载主题包")))
            .await?;
        self.set_active_op(Some(ActiveOp {
            id: id.into(),
            phase: "校验签名并解包".into(),
            downloaded: raw.len(),
            total: raw.len(),
        }));
        let files = unpack_theme_zip(&raw, &release)?;
        let parent = self.root.join(id);
        let destination = parent.join(&release.manifest.version);
        no_links(&self.root, &destination)?;
        fs::create_dir_all(&parent).map_err(|_| "创建主题目录失败")?;
        let mut created_destination = false;
        if !destination.exists() {
            let staging = parent.join(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
            fs::create_dir(&staging).map_err(|_| "创建主题暂存目录失败")?;
            let write_res = fs::write(staging.join("package.ostp"), &raw)
                .and_then(|_| fs::write(staging.join("catalog-signed.json"), &raw_signed_catalog))
                .map_err(|_| "写入主题归档失败".to_owned())
                .and_then(|_| write_extracted_files(&self.root, &staging, &files))
                .and_then(|_| {
                    fs::rename(&staging, &destination).map_err(|_| "提交主题目录失败".to_owned())
                });
            if let Err(err) = write_res {
                let _ = fs::remove_dir_all(&staging);
                return Err(err);
            }
            created_destination = true;
        }
        let next_active = {
            let mut s = self.state.recover_lock();
            if s.generation != generation {
                if created_destination && no_links(&self.root, &destination).is_ok() {
                    let _ = fs::remove_dir_all(&destination);
                }
                return Err("主题通道已切换，请重试".into());
            }
            let was_enabled = s
                .registry
                .installed
                .get(id)
                .is_some_and(|old| old.enabled);
            let mut next_registry = s.registry.clone();
            next_registry.installed.insert(
                id.to_owned(),
                InstalledTheme {
                    release: release.clone(),
                    enabled: was_enabled,
                },
            );
            let mut next_active = s.active.clone();
            reconcile_selection(&self.root, &mut next_registry, &mut next_active, false);
            if let Err(err) = json_write(&self.root.join("registry.json"), &next_registry) {
                if created_destination && no_links(&self.root, &destination).is_ok() {
                    let _ = fs::remove_dir_all(&destination);
                }
                return Err(err);
            }
            s.registry = next_registry;
            s.active = next_active.clone();
            next_active
        };
        prune_theme_versions(&self.root, id, &release.manifest.version);
        let _ = self.sync_preferences(&next_active);
        Ok(())
    }

    pub async fn action(&self, act: &str, id: &str, value: &Value) -> Result<(), String> {
        match act {
            "refresh" => {
                let _ = self.refresh().await;
                return Ok(());
            }
            "set-channel" => {
                let _op = self.operation.lock().await;
                let channel = value["channel"].as_str().unwrap_or("");
                if !matches!(channel, "stable" | "beta") {
                    return Err("主题通道无效".into());
                }
                fs::write(self.root.join("channel"), channel)
                    .map_err(|_| "保存主题通道失败")?;
                {
                    let mut s = self.state.recover_lock();
                    s.channel = channel.into();
                    s.catalog_ctx = None;
                    s.error.clear();
                    s.generation = s.generation.saturating_add(1);
                }
                drop(_op);
                let _ = self.refresh().await;
                return Ok(());
            }
            _ => {}
        }

        let _op = self
            .operation
            .try_lock()
            .map_err(|_| "另一个主题操作正在执行")?;
        let mut changed_state = false;
        let result: Result<(), String> = match act {
            "install" | "update" => {
                let res = self.install_or_update(id).await;
                self.set_active_op(None);
                changed_state = res.is_ok();
                res
            }
            "enable" => {
                if !valid_theme_id(id) {
                    return Err("主题包编号无效".into());
                }
                let next_active = {
                    let mut s = self.state.recover_lock();
                    let inst = s
                        .registry
                        .installed
                        .get(id)
                        .ok_or("主题包尚未安装")?
                        .clone();
                    let files = verify_installed_on_disk(&self.root, &inst)?;
                    let ver_dir = self.root.join(id).join(&inst.release.manifest.version);
                    if !ver_dir.join("files").is_dir() {
                        write_extracted_files(&self.root, &ver_dir, &files)?;
                    }
                    let mut next_registry = s.registry.clone();
                    let mut next_active = s.active.clone();
                    match inst.release.manifest.category.as_str() {
                        "full-theme" => next_active.theme_pack = id.to_owned(),
                        "palette" => {
                            next_active.palette_pack = id.to_owned();
                            if let Some(pid) = value.get("paletteId").and_then(Value::as_str) {
                                if !pid.is_empty()
                                    && palette_exists_in_installed(&self.root, &inst, pid)
                                {
                                    next_active.palette_id = pid.to_owned();
                                }
                            } else if !palette_exists_in_installed(
                                &self.root,
                                &inst,
                                &next_active.palette_id,
                            ) {
                                next_active.palette_id = read_pack_palettes(&self.root, &inst)
                                    .first()
                                    .and_then(|p| p.get("id").and_then(Value::as_str))
                                    .unwrap_or("")
                                    .to_owned();
                            }
                        }
                        "seasonal-fx" => next_active.seasonal_pack = id.to_owned(),
                        _ => return Err("未知主题包类型".into()),
                    }
                    reconcile_selection(&self.root, &mut next_registry, &mut next_active, false);
                    json_write(&self.root.join("registry.json"), &next_registry)?;
                    s.registry = next_registry;
                    s.active = next_active.clone();
                    next_active
                };
                self.sync_preferences(&next_active)?;
                changed_state = true;
                Ok(())
            }
            "disable" => {
                let next_active = {
                    let mut s = self.state.recover_lock();
                    let mut next_registry = s.registry.clone();
                    let mut next_active = s.active.clone();
                    if id.is_empty() {
                        next_active = ActiveSelection::default();
                    } else {
                        if !valid_theme_id(id) {
                            return Err("主题包编号无效".into());
                        }
                        if next_active.theme_pack == id {
                            next_active.theme_pack.clear();
                        }
                        if next_active.palette_pack == id {
                            next_active.palette_pack.clear();
                            next_active.palette_id.clear();
                        }
                        if next_active.seasonal_pack == id {
                            next_active.seasonal_pack.clear();
                        }
                    }
                    reconcile_selection(&self.root, &mut next_registry, &mut next_active, false);
                    json_write(&self.root.join("registry.json"), &next_registry)?;
                    s.registry = next_registry;
                    s.active = next_active.clone();
                    next_active
                };
                self.sync_preferences(&next_active)?;
                changed_state = true;
                Ok(())
            }
            "remove" => {
                if !valid_theme_id(id) {
                    return Err("主题包编号无效".into());
                }
                let next_active = {
                    let mut s = self.state.recover_lock();
                    let mut next_registry = s.registry.clone();
                    if next_registry.installed.remove(id).is_none() {
                        return Err("主题包尚未安装".into());
                    }
                    let mut next_active = s.active.clone();
                    if next_active.theme_pack == id {
                        next_active.theme_pack.clear();
                    }
                    if next_active.palette_pack == id {
                        next_active.palette_pack.clear();
                        next_active.palette_id.clear();
                    }
                    if next_active.seasonal_pack == id {
                        next_active.seasonal_pack.clear();
                    }
                    reconcile_selection(&self.root, &mut next_registry, &mut next_active, false);
                    json_write(&self.root.join("registry.json"), &next_registry)?;
                    s.registry = next_registry;
                    s.active = next_active.clone();
                    next_active
                };
                let dir = self.root.join(id);
                if no_links(&self.root, &dir).is_ok() && dir.exists() {
                    let _ = fs::remove_dir_all(&dir);
                }
                self.sync_preferences(&next_active)?;
                changed_state = true;
                Ok(())
            }
            "reset" => {
                let next_active = ActiveSelection::default();
                {
                    let mut s = self.state.recover_lock();
                    let mut next_registry = s.registry.clone();
                    let mut active = next_active.clone();
                    reconcile_selection(&self.root, &mut next_registry, &mut active, false);
                    json_write(&self.root.join("registry.json"), &next_registry)?;
                    s.registry = next_registry;
                    s.active = active;
                }
                self.sync_preferences(&next_active)?;
                changed_state = true;
                Ok(())
            }
            "set-palette" => {
                let palette_id = value["paletteId"].as_str().unwrap_or("");
                let pack_id = if !id.is_empty() {
                    Some(id.to_owned())
                } else {
                    value["palettePack"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                };
                let next_active = {
                    let mut s = self.state.recover_lock();
                    let mut next_registry = s.registry.clone();
                    let mut next_active = s.active.clone();
                    if palette_id.is_empty() {
                        next_active.palette_id.clear();
                    } else {
                        if !valid_palette_id(palette_id) {
                            return Err("配色编号无效".into());
                        }
                        if let Some(pid) = pack_id {
                            if !valid_theme_id(&pid) {
                                return Err("配色包编号无效".into());
                            }
                            let inst = next_registry
                                .installed
                                .get(&pid)
                                .ok_or("配色包尚未安装")?;
                            if !palette_exists_in_installed(&self.root, inst, palette_id) {
                                return Err("指定配色不存在".into());
                            }
                            if inst.release.manifest.category == "palette" {
                                next_active.palette_pack = pid;
                            }
                            next_active.palette_id = palette_id.to_owned();
                        } else {
                            let valid_in_active = next_registry
                                .installed
                                .get(&next_active.palette_pack)
                                .is_some_and(|p| {
                                    palette_exists_in_installed(&self.root, p, palette_id)
                                })
                                || next_registry
                                    .installed
                                    .get(&next_active.theme_pack)
                                    .is_some_and(|p| {
                                        palette_exists_in_installed(&self.root, p, palette_id)
                                    });
                            if !valid_in_active {
                                return Err("当前启用主题包不包含该配色".into());
                            }
                            next_active.palette_id = palette_id.to_owned();
                        }
                    }
                    reconcile_selection(&self.root, &mut next_registry, &mut next_active, false);
                    json_write(&self.root.join("registry.json"), &next_registry)?;
                    s.registry = next_registry;
                    s.active = next_active.clone();
                    next_active
                };
                self.sync_preferences(&next_active)?;
                changed_state = true;
                Ok(())
            }
            _ => Err("不支持的外观主题操作".into()),
        };
        drop(_op);
        if changed_state {
            self.emit_changed();
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_store_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut body = Vec::new();
        let mut central = Vec::new();
        for (name, data) in entries {
            let name_bytes = name.as_bytes();
            let crc = crc32fast::hash(data);
            let offset = body.len() as u32;
            let size = data.len() as u32;
            let name_len = name_bytes.len() as u16;
            body.extend_from_slice(&0x04034b50u32.to_le_bytes());
            body.extend_from_slice(&20u16.to_le_bytes());
            body.extend_from_slice(&0u16.to_le_bytes());
            body.extend_from_slice(&0u16.to_le_bytes());
            body.extend_from_slice(&0u16.to_le_bytes());
            body.extend_from_slice(&0u16.to_le_bytes());
            body.extend_from_slice(&crc.to_le_bytes());
            body.extend_from_slice(&size.to_le_bytes());
            body.extend_from_slice(&size.to_le_bytes());
            body.extend_from_slice(&name_len.to_le_bytes());
            body.extend_from_slice(&0u16.to_le_bytes());
            body.extend_from_slice(name_bytes);
            body.extend_from_slice(data);

            central.extend_from_slice(&0x02014b50u32.to_le_bytes());
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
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
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    fn sample_manifest_bytes(extra: &str) -> Vec<u8> {
        format!(
            r#"{{
                "id": "theme-sample",
                "name": "示例主题",
                "author": "Lethe",
                "version": "1.0.0",
                "description": "测试静态主题包",
                "category": "full-theme",
                "apiVersion": 1,
                "engines": {{"min": "0.2.49", "maxExclusive": "1.0.0"}},
                "renderEngines": [],
                "performanceTier": "light",
                "entryCss": "theme.css",
                "files": ["theme.css"{extra}]
            }}"#
        )
        .into_bytes()
    }

    fn make_release(manifest: ThemeManifest, raw: &[u8]) -> ThemeRelease {
        ThemeRelease {
            manifest,
            url: "themes/theme-sample/versions/1.0.0/package.ostp".into(),
            asset: Some("theme-sample-1.0.0.ostp".into()),
            preview_asset: None,
            sha256: package::hash(raw),
            size: raw.len(),
            preview_url: None,
            revoked: false,
        }
    }

    #[test]
    fn default_transparency_is_false_and_safe_path_blocks_scripts_traversal_and_hidden_files() {
        let manifest: ThemeManifest = serde_json::from_slice(&sample_manifest_bytes("")).unwrap();
        assert!(!manifest.requires_window_transparency);
        assert!(manifest.validate().is_ok());

        for ok in ["theme.css", "assets/bg.webp", "fonts/ui.woff2", "preview.png", "icons/mark.svg", "data/p.json", "a.jpg", "b.jpeg"] {
            assert!(safe_theme_path(ok).is_ok(), "应放行静态资源: {ok}");
        }
        for bad in [
            "../evil.css",
            "a/../b.css",
            "/etc/passwd.css",
            ".hidden.css",
            "assets/.secret.png",
            "script.js",
            "mod.mjs",
            "mod.cjs",
            "code.ts",
            "index.html",
            "bin.wasm",
            "a\\b.css",
            "con.css",
            "",
        ] {
            assert!(safe_theme_path(bad).is_err(), "应拒绝非法主题资源: {bad}");
        }

        let state = ThemeState {
            registry: ThemeRegistry::default(),
            catalog_ctx: None,
            channel: "stable".into(),
            error: String::new(),
            transparency_applied: false,
            active: ActiveSelection::default(),
            active_op: None,
            generation: 0,
        };
        assert!(!active_requires_transparency_from_state(&state));
    }

    #[test]
    fn unpack_theme_zip_accepts_valid_pack_and_rejects_js_and_traversal() {
        let manifest_bytes = format!(
            r#"{{
                "id": "theme-sample",
                "name": "示例主题",
                "author": "Lethe",
                "version": "1.0.0",
                "description": "测试静态主题包",
                "category": "full-theme",
                "apiVersion": 1,
                "engines": {{"min": "0.2.49", "maxExclusive": "1.0.0"}},
                "renderEngines": [],
                "performanceTier": "light",
                "entryCss": "theme.css",
                "pluginCss": {{"cn.opsdeck.sample": "plugins/sample.css"}},
                "files": ["theme.css", "plugins/sample.css"]
            }}"#
        )
        .into_bytes();
        let manifest: ThemeManifest = serde_json::from_slice(&manifest_bytes).unwrap();
        let good_raw = build_store_zip(&[
            ("theme.json", &manifest_bytes),
            ("theme.css", b":root { --bg: #111; }"),
            ("plugins/sample.css", b"body { color: #fff; }"),
        ]);
        let good_release = make_release(manifest.clone(), &good_raw);
        let files = unpack_theme_zip(&good_raw, &good_release).expect("合法静态主题包应解包成功");
        assert!(files.contains_key("theme.css"));
        assert!(files.contains_key("plugins/sample.css"));

        let js_raw = build_store_zip(&[
            ("theme.json", &manifest_bytes),
            ("theme.css", b":root {}"),
            ("plugins/sample.css", b"body {}"),
            ("evil.js", b"alert(1)"),
        ]);
        let js_release = make_release(manifest.clone(), &js_raw);
        assert!(unpack_theme_zip(&js_raw, &js_release).is_err());

        let traversal_raw = build_store_zip(&[
            ("theme.json", &manifest_bytes),
            ("theme.css", b":root {}"),
            ("plugins/sample.css", b"body {}"),
            ("../escape.css", b"body {}"),
        ]);
        let traversal_release = make_release(manifest, &traversal_raw);
        assert!(unpack_theme_zip(&traversal_raw, &traversal_release).is_err());

        // 真实校验 themes-v2 下 3 份清单均可被 Rust 严格解析与校验
        for rel in [
            "../../../themes-v2/marry-liquid-glass/theme.json",
            "../../../themes-v2/marry-palettes/theme.json",
            "../../../themes-v2/marry-seasonal-fx/theme.json",
        ] {
            let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..").join(rel.trim_start_matches("../../../"));
            let raw = fs::read(&path).unwrap_or_else(|e| panic!("读取清单失败 {}: {e}", path.display()));
            let parsed: ThemeManifest = serde_json::from_slice(&raw)
                .unwrap_or_else(|e| panic!("解析清单失败 {}: {e}", path.display()));
            parsed.validate().unwrap_or_else(|e| panic!("校验清单失败 {}: {e}", path.display()));
        }
    }
}
