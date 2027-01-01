// 作者：Lethe；创建日期：2026-12-11。
// 静态插件包的纯校验层：验签、兼容性、路径和无压缩 ZIP 均在写盘前核实。
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use ring::{
    digest::{digest, SHA256},
    signature::{UnparsedPublicKey, ED25519},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

pub const LIMIT: usize = 32 * 1024 * 1024;
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub id: String,
    pub name: String,
    pub author: String,
    pub version: String,
    pub description: String,
    pub api_version: u32,
    pub data_version: u32,
    pub engines: Engines,
    pub platforms: Vec<String>,
    pub architectures: Vec<String>,
    pub permissions: Vec<String>,
    pub contributes: Contributions,
    #[serde(default)]
    pub http_origins: Vec<String>,
    #[serde(default)]
    pub release_notes: String,
    #[serde(default)]
    pub background: Option<String>,
    #[serde(default)]
    pub session_paths: Vec<String>,
    #[serde(default)]
    pub configurable_http: bool,
    #[serde(default)]
    pub lan_native_background: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Engines {
    pub min: String,
    pub max_exclusive: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Contributions {
    pub windows: Vec<Window>,
    #[serde(default)]
    pub settings: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Window {
    pub id: String,
    pub title: String,
    pub page: String,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub floating: bool,
    #[serde(default)]
    pub popup: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Release {
    pub manifest: Manifest,
    pub url: String,
    pub sha256: String,
    pub size: usize,
    #[serde(default)]
    pub revoked: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub schema_version: u32,
    pub revision: u64,
    pub channel: String,
    pub plugins: Vec<Release>,
}
pub fn version(text: &str) -> Result<(u64, u64, u64), String> {
    let parts: Vec<_> = text.split('.').collect();
    if parts.len() != 3
        || parts.iter().any(|p| {
            p.is_empty()
                || !p.bytes().all(|c| c.is_ascii_digit())
                || p.len() > 1 && p.starts_with('0')
        })
    {
        return Err("插件版本无效".into());
    }
    Ok((
        parts[0].parse().map_err(|_| "插件版本无效")?,
        parts[1].parse().map_err(|_| "插件版本无效")?,
        parts[2].parse().map_err(|_| "插件版本无效")?,
    ))
}
pub fn safe_path(text: &str) -> Result<(), String> {
    if text.is_empty()
        || text.len() > 200
        || !text
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.-/@".contains(&c))
    {
        return Err("插件路径无效".into());
    }
    for part in text.split('/') {
        let stem = part.split('.').next().unwrap_or("").to_ascii_lowercase();
        if part.is_empty()
            || part == "."
            || part == ".."
            || part.ends_with('.')
            || ["con", "prn", "aux", "nul"].contains(&stem.as_str())
            || (stem.len() == 4
                && (stem.starts_with("com") || stem.starts_with("lpt"))
                && stem.as_bytes()[3].is_ascii_digit())
        {
            return Err("插件路径包含保留名称".into());
        }
    }
    Ok(())
}
pub fn valid_id(id: &str) -> bool {
    id.len() <= 100
        && id.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && id.contains('.')
        && id.split(['.', '-']).all(|s| {
            !s.is_empty()
                && s.bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        })
}
impl Manifest {
    pub fn validate(&self) -> Result<(), String> {
        if !valid_id(&self.id)
            || self.api_version != 2
            || self.data_version != 1
            || self.name.is_empty()
            || self.name.len() > 240
            || self.description.len() > 6000
            || self.permissions.iter().any(|p| {
                ![
                    "windows",
                    "storage",
                    "http",
                    "session",
                    "secrets",
                    "tray",
                    "notifications",
                    "background",
                    "localSystem",
                    "lan",
                    "packs",
                    "cloud",
                ]
                .contains(&p.as_str())
            })
            || self.permissions.iter().collect::<HashSet<_>>().len() != self.permissions.len()
            || self.contributes.windows.is_empty()
            || self.contributes.windows.len() > 16
            || !self.permissions.iter().any(|p| p == "windows")
        {
            return Err("插件清单或权限不受支持".into());
        }
        version(&self.version)?;
        if version(&self.engines.min)? >= version(&self.engines.max_exclusive)? {
            return Err("插件兼容区间无效".into());
        }
        let mut ids = HashSet::new();
        for w in &self.contributes.windows {
            safe_path(&w.page)?;
            if !ids.insert(&w.id)
                || w.id.is_empty()
                || w.id.len() > 40
                || !w
                    .id
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
                || !w.page.ends_with(".html")
                || !w.width.is_finite()
                || !w.height.is_finite()
                || !(200.0..=4000.0).contains(&w.width)
                || !(32.0..=4000.0).contains(&w.height)
            {
                return Err("插件窗口声明无效".into());
            }
        }
        if let Some(page) = &self.background {
            safe_path(page)?;
            if !page.ends_with(".html") || !self.permissions.iter().any(|p| p == "background") {
                return Err("插件后台入口无效".into());
            }
        }
        if self.lan_native_background && !self.permissions.iter().any(|p| p == "lan") {
            return Err("原生局域网后台必须声明 lan 权限".into());
        }
        if self
            .contributes
            .settings
            .as_ref()
            .is_some_and(|id| !ids.contains(id))
        {
            return Err("插件设置窗口不存在".into());
        }
        if self.session_paths.len() > 20
            || self.session_paths.iter().any(|p| {
                !p.starts_with("/api/")
                    || p.contains("..")
                    || p.contains(['\\', '?', '#', '%'])
                    || p.strip_suffix('*').unwrap_or(p).contains('*')
            })
        {
            return Err("宿主会话路径声明无效".into());
        }
        if self.http_origins.len() > 20 {
            return Err("网络来源过多".into());
        }
        for origin in &self.http_origins {
            let url = url::Url::parse(origin).map_err(|_| "网络来源无效")?;
            if !["http", "https"].contains(&url.scheme())
                || url.origin().ascii_serialization() != *origin
                || !url.username().is_empty()
                || url.password().is_some()
            {
                return Err("网络来源无效".into());
            }
        }
        Ok(())
    }
    pub fn compatible(&self, host: &str) -> bool {
        let platform = if cfg!(target_os = "windows") {
            "win32"
        } else if cfg!(target_os = "macos") {
            "darwin"
        } else {
            "linux"
        };
        let arch = if cfg!(target_arch = "x86_64") {
            "x64"
        } else {
            "arm64"
        };
        self.validate().is_ok()
            && self.platforms.iter().any(|p| p == platform)
            && self.architectures.iter().any(|p| p == arch)
            && matches!((version(host),version(&self.engines.min),version(&self.engines.max_exclusive)),(Ok(h),Ok(min),Ok(max)) if h>=min && h<max)
    }
}
pub fn hash(bytes: &[u8]) -> String {
    digest(&SHA256, bytes)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
pub fn verify(raw: &[u8]) -> Result<Value, String> {
    if raw.len() > 4 * 1024 * 1024 {
        return Err("签名目录过大".into());
    }
    let env: Value = serde_json::from_slice(raw).map_err(|_| "插件签名格式无效")?;
    let payload = BASE64
        .decode(env["payload"].as_str().ok_or("缺少签名载荷")?)
        .map_err(|_| "签名载荷无效")?;
    let signature = BASE64
        .decode(env["signature"].as_str().ok_or("缺少签名")?)
        .map_err(|_| "插件签名无效")?;
    let pem = include_str!("../../../scripts/plugin-public.pem");
    let key = BASE64
        .decode(
            pem.lines()
                .filter(|l| !l.starts_with('-'))
                .collect::<String>(),
        )
        .map_err(|_| "插件公钥无效")?;
    if key.len() != 44 {
        return Err("插件公钥格式无效".into());
    }
    UnparsedPublicKey::new(&ED25519, &key[12..])
        .verify(&payload, &signature)
        .map_err(|_| "插件签名校验失败")?;
    serde_json::from_slice(&payload).map_err(|_| "签名内容无效".into())
}
pub fn catalog(raw: &[u8], channel: &str) -> Result<Catalog, String> {
    let cat: Catalog = serde_json::from_value(verify(raw)?).map_err(|_| "插件市场格式无效")?;
    if cat.schema_version != 1 || cat.channel != channel || cat.plugins.len() > 128 {
        return Err("插件市场通道无效".into());
    }
    let mut ids = HashSet::new();
    for r in &cat.plugins {
        r.manifest.validate()?;
        if !ids.insert(&r.manifest.id)
            || r.url
                != format!(
                    "plugins/{}/versions/{}/package.opsp",
                    r.manifest.id, r.manifest.version
                )
            || r.size > LIMIT
            || r.size < 22
            || r.sha256.len() != 64
            || !r
                .sha256
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
        {
            return Err("插件市场条目无效".into());
        }
    }
    Ok(cat)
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
/// 仅在本地导入定位签名清单前安全解析 `.opsp` 包内清单；不授予信任，安装前仍须通过 Ed25519 `release.json` 验签与 `unpack` 复核。
pub fn inspect_manifest(raw: &[u8]) -> Result<Manifest, String> {
    let synthetic = Release {
        manifest: Manifest {
            id: "temp.inspect".into(),
            name: "temp".into(),
            author: String::new(),
            version: "0.0.1".into(),
            description: String::new(),
            api_version: 2,
            data_version: 1,
            engines: Engines {
                min: "0.0.0".into(),
                max_exclusive: "99.0.0".into(),
            },
            platforms: Vec::new(),
            architectures: Vec::new(),
            permissions: vec!["windows".into()],
            contributes: Contributions {
                windows: Vec::new(),
                settings: None,
            },
            http_origins: Vec::new(),
            release_notes: String::new(),
            background: None,
            session_paths: Vec::new(),
            configurable_http: false,
            lan_native_background: false,
        },
        url: String::new(),
        sha256: hash(raw),
        size: raw.len(),
        revoked: false,
    };
    let files = unpack_checked(raw, &synthetic, false)?;
    let value: Value = serde_json::from_slice(files.get("plugin.json").ok_or("插件清单缺失")?)
        .map_err(|_| "插件清单无效")?;
    if value.get("entry").is_some() {
        return Err("不支持可执行插件入口".into());
    }
    let manifest: Manifest = serde_json::from_value(value).map_err(|_| "插件清单无效")?;
    manifest.validate()?;
    Ok(manifest)
}
pub fn unpack(raw: &[u8], release: &Release) -> Result<BTreeMap<String, Vec<u8>>, String> {
    unpack_checked(raw, release, true)
}
fn unpack_checked(
    raw: &[u8],
    release: &Release,
    verify_manifest: bool,
) -> Result<BTreeMap<String, Vec<u8>>, String> {
    if raw.len() != release.size
        || raw.len() > LIMIT
        || raw.len() < 22
        || hash(raw) != release.sha256
    {
        return Err("插件包大小或摘要不符".into());
    }
    let end = raw.len() - 22;
    if u32_at(raw, end)? != 0x06054b50
        || u16_at(raw, end + 4)? != 0
        || u16_at(raw, end + 6)? != 0
        || u16_at(raw, end + 20)? != 0
    {
        return Err("ZIP 尾部无效".into());
    }
    let count = u16_at(raw, end + 10)?;
    let start = u32_at(raw, end + 16)?;
    let cd_size = u32_at(raw, end + 12)?;
    if count > 512
        || count == 0
        || count != u16_at(raw, end + 8)?
        || start.checked_add(cd_size) != Some(end)
    {
        return Err("ZIP 索引无效".into());
    }
    let mut cursor = start;
    let mut offset: usize = 0;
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
            return Err("ZIP 属性不受支持".into());
        }
        let name = std::str::from_utf8(&raw[header_end..next])
            .map_err(|_| "ZIP 文件名无效")?
            .to_owned();
        safe_path(&name)?;
        if !names.insert(name.to_ascii_lowercase())
            || raw[offset + 30..data_start] != raw[header_end..next]
        {
            return Err("ZIP 文件重名或路径冲突".into());
        }
        let data = &raw[data_start..data_end];
        let crc = crc32fast::hash(data) as usize;
        if crc != u32_at(raw, cursor + 16)? || crc != u32_at(raw, offset + 14)? {
            return Err("ZIP 文件校验失败".into());
        }
        files.insert(name, data.to_vec());
        offset = data_end;
        cursor = next;
    }
    if cursor != end || offset != start {
        return Err("ZIP 内容不完整".into());
    }
    for name in &names {
        if names
            .iter()
            .any(|other| other.starts_with(&format!("{name}/")))
        {
            return Err("ZIP 文件目录冲突".into());
        }
    }
    let value: Value = serde_json::from_slice(files.get("plugin.json").ok_or("插件清单缺失")?)
        .map_err(|_| "插件清单无效")?;
    if value.get("entry").is_some() {
        return Err("不支持可执行插件入口".into());
    }
    let manifest: Manifest = serde_json::from_value(value).map_err(|_| "插件清单无效")?;
    manifest.validate()?;
    if verify_manifest
        && (serde_json::to_value(&manifest).ok() != serde_json::to_value(&release.manifest).ok()
            || manifest
                .contributes
                .windows
                .iter()
                .any(|w| !files.contains_key(&w.page))
            || manifest
                .background
                .as_ref()
                .is_some_and(|page| !files.contains_key(page)))
    {
        return Err("插件包与市场清单不一致".into());
    }
    Ok(files)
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
            // Local file header
            body.extend_from_slice(&0x04034b50u32.to_le_bytes());
            body.extend_from_slice(&20u16.to_le_bytes()); // version needed
            body.extend_from_slice(&0u16.to_le_bytes()); // flags
            body.extend_from_slice(&0u16.to_le_bytes()); // method = store
            body.extend_from_slice(&0u16.to_le_bytes()); // mod time
            body.extend_from_slice(&0u16.to_le_bytes()); // mod date
            body.extend_from_slice(&crc.to_le_bytes());
            body.extend_from_slice(&size.to_le_bytes());
            body.extend_from_slice(&size.to_le_bytes());
            body.extend_from_slice(&name_len.to_le_bytes());
            body.extend_from_slice(&0u16.to_le_bytes()); // extra len
            body.extend_from_slice(name_bytes);
            body.extend_from_slice(data);
            // Central directory header
            central.extend_from_slice(&0x02014b50u32.to_le_bytes());
            central.extend_from_slice(&20u16.to_le_bytes()); // version made
            central.extend_from_slice(&20u16.to_le_bytes()); // version needed
            central.extend_from_slice(&0u16.to_le_bytes()); // flags
            central.extend_from_slice(&0u16.to_le_bytes()); // method = store
            central.extend_from_slice(&0u16.to_le_bytes()); // mod time
            central.extend_from_slice(&0u16.to_le_bytes()); // mod date
            central.extend_from_slice(&crc.to_le_bytes());
            central.extend_from_slice(&size.to_le_bytes());
            central.extend_from_slice(&size.to_le_bytes());
            central.extend_from_slice(&name_len.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes()); // extra len
            central.extend_from_slice(&0u16.to_le_bytes()); // comment len
            central.extend_from_slice(&0u16.to_le_bytes()); // disk
            central.extend_from_slice(&0u16.to_le_bytes()); // internal attr
            central.extend_from_slice(&0u32.to_le_bytes()); // external attr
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

    fn sample_manifest_json(extra: &str) -> Vec<u8> {
        format!(
            r#"{{
                "id": "cn.opsdeck.sample",
                "name": "示例插件",
                "author": "Lethe",
                "version": "1.0.0",
                "description": "测试用插件",
                "apiVersion": 2,
                "dataVersion": 1,
                "engines": {{"min": "0.1.0", "maxExclusive": "9.0.0"}},
                "platforms": ["windows"],
                "architectures": ["x64"],
                "permissions": ["windows"],
                "contributes": {{
                    "windows": [{{"id": "main", "title": "主窗口", "page": "index.html", "width": 640, "height": 480}}]
                }}{extra}
            }}"#
        )
        .into_bytes()
    }

    #[test]
    fn safe_path_and_version_reject_invalid_inputs() {
        assert!(safe_path("assets/index.html").is_ok());
        assert!(safe_path("assets/main/native/6f/6f01cf7f@b47c0@40c10.png").is_ok());
        assert!(safe_path("assets/ui@2x.png").is_ok());
        for bad in ["", "../secret", "a/../b", "/abs/path", "a\\b", "a/./b", "中文.js"] {
            assert!(safe_path(bad).is_err(), "应拒绝非法路径: {bad}");
        }
        assert_eq!(version("1.2.3").unwrap(), (1, 2, 3));
        for bad in ["1.2", "01.2.3", "1.2.3-beta", "a.b.c"] {
            assert!(version(bad).is_err(), "应拒绝非法版本: {bad}");
        }
    }

    #[test]
    fn zip_bounds_helpers_guard_against_overflow() {
        let buf = [1u8, 2, 3, 4];
        assert!(u16_at(&buf, usize::MAX).is_err());
        assert!(u32_at(&buf, usize::MAX - 1).is_err());
        assert!(u16_at(&buf, 3).is_err());
        assert!(u32_at(&buf, 1).is_err());
        assert_eq!(u16_at(&buf, 0).unwrap(), 0x0201);
        assert_eq!(u32_at(&buf, 0).unwrap(), 0x04030201);
    }

    #[test]
    fn unpack_accepts_valid_package_and_rejects_tampering() {
        let manifest_bytes = sample_manifest_json("");
        let manifest: Manifest = serde_json::from_slice(&manifest_bytes).unwrap();
        let raw = build_store_zip(&[("plugin.json", &manifest_bytes), ("index.html", b"<h1>ok</h1>")]);
        let release = Release {
            manifest,
            url: "plugins/cn.opsdeck.sample/versions/1.0.0/package.opsp".into(),
            sha256: hash(&raw),
            size: raw.len(),
            revoked: false,
        };
        let files = unpack(&raw, &release).expect("合法静态插件包应解包成功");
        assert!(files.contains_key("index.html"));
        assert_eq!(inspect_manifest(&raw).unwrap().id, "cn.opsdeck.sample");

        // 篡改内容字节必须失败
        let mut tampered = raw.clone();
        let last_html = tampered.windows(2).position(|w| w == b"ok").unwrap();
        tampered[last_html] = b'X';
        assert!(unpack(&tampered, &release).is_err());
        // 即使重算哈希，CRC 校验也必须拦下篡改
        assert!(inspect_manifest(&tampered).is_err());
    }

    #[test]
    fn inspect_manifest_rejects_entry_traversal_and_path_collision() {
        let with_entry = sample_manifest_json(r#","entry":"main.js""#);
        let raw_entry = build_store_zip(&[("plugin.json", &with_entry), ("index.html", b"ok")]);
        assert!(inspect_manifest(&raw_entry).is_err());

        let manifest_bytes = sample_manifest_json("");
        let raw_traversal = build_store_zip(&[
            ("plugin.json", &manifest_bytes),
            ("../evil.txt", b"boom"),
            ("index.html", b"ok"),
        ]);
        assert!(inspect_manifest(&raw_traversal).is_err());

        let raw_collision = build_store_zip(&[
            ("plugin.json", &manifest_bytes),
            ("index.html", b"ok"),
            ("asset", b"file"),
            ("asset/child.txt", b"dir"),
        ]);
        assert!(inspect_manifest(&raw_collision).is_err());
    }

    #[test]
    fn session_paths_handle_trailing_multibyte_utf8_without_panic() {
        let manifest_bytes = sample_manifest_json(r#","sessionPaths":["/api/中文"]"#);
        let manifest: Manifest = serde_json::from_slice(&manifest_bytes).unwrap();
        assert!(manifest.validate().is_ok());

        let wildcard_bytes = sample_manifest_json(r#","sessionPaths":["/api/a*b"]"#);
        let wildcard_manifest: Manifest = serde_json::from_slice(&wildcard_bytes).unwrap();
        assert!(wildcard_manifest.validate().is_err());
    }

    #[test]
    fn lan_permission_and_native_background_validation() {
        let legacy: Manifest = serde_json::from_slice(&sample_manifest_json("")).unwrap();
        assert!(!legacy.lan_native_background);
        assert!(legacy.validate().is_ok());

        let missing_lan = sample_manifest_json(r#","lanNativeBackground":true"#);
        let missing_manifest: Manifest = serde_json::from_slice(&missing_lan).unwrap();
        assert!(missing_manifest.lan_native_background);
        assert!(missing_manifest.validate().is_err());

        let with_lan = r#"{
            "id": "cn.opsdeck.lan-test",
            "name": "局域网测试插件",
            "author": "Lethe",
            "version": "1.0.0",
            "description": "测试 lan 权限与原生后台",
            "apiVersion": 2,
            "dataVersion": 1,
            "engines": {"min": "0.1.0", "maxExclusive": "9.0.0"},
            "platforms": ["windows"],
            "architectures": ["x64"],
            "permissions": ["windows", "lan"],
            "lanNativeBackground": true,
            "contributes": {
                "windows": [{"id": "main", "title": "主窗口", "page": "index.html", "width": 640, "height": 480}]
            }
        }"#;
        let ok_manifest: Manifest = serde_json::from_str(with_lan).unwrap();
        assert!(ok_manifest.lan_native_background);
        assert!(ok_manifest.validate().is_ok());
    }

    #[test]
    fn window_popup_defaults_false_and_deserializes_true() {
        let legacy: Manifest = serde_json::from_slice(&sample_manifest_json("")).unwrap();
        assert!(!legacy.contributes.windows[0].popup);

        let popup_json = r#"{
            "id": "cn.opsdeck.popup-test",
            "name": "弹窗测试",
            "author": "Lethe",
            "version": "1.0.0",
            "description": "测试 popup 窗口",
            "apiVersion": 2,
            "dataVersion": 1,
            "engines": {"min": "0.1.0", "maxExclusive": "9.0.0"},
            "platforms": ["windows"],
            "architectures": ["x64"],
            "permissions": ["windows", "lan"],
            "contributes": {
                "windows": [
                    {"id": "main", "title": "主窗口", "page": "index.html", "width": 640, "height": 480},
                    {"id": "invite", "title": "联机邀请", "page": "invite.html", "width": 320, "height": 140, "popup": true}
                ]
            }
        }"#;
        let popup_manifest: Manifest = serde_json::from_str(popup_json).unwrap();
        assert!(popup_manifest.validate().is_ok());
        assert!(!popup_manifest.contributes.windows[0].popup);
        assert!(popup_manifest.contributes.windows[1].popup);
    }
}
