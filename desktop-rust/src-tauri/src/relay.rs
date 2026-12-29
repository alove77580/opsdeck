// 作者：Lethe；创建日期：2026-12-18。
// 云舵桌面端官方中继发现、并发端到端测速、自建中继组合与故障切换引擎。
// 官网域名（opsdeck.itzkb.cn）仅用于发现官方中继池列表，不作为内置直连测速/业务通道。
use serde::{Deserialize, Serialize};
use std::{
    net::{IpAddr, SocketAddr},
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::RwLock;
use url::Url;

pub const OFFICIAL_POOL_GROUP_ID: &str = "official_pool";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayNodeInfo {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub used_bytes: u64,
    #[serde(default)]
    pub quota_bytes: u64,
    #[serde(default)]
    pub version: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RelayDiscoveryResponse {
    #[serde(default)]
    schema_version: u32,
    #[serde(default)]
    origin_host: String,
    #[serde(default)]
    nodes: Vec<RelayNodeInfo>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomRelayEntry {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

fn default_strategy() -> String {
    "auto".into()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayConfig {
    #[serde(default = "default_strategy")]
    pub strategy: String, // "auto"（自动择优）| "order"（按顺序优先）
    #[serde(default = "default_true")]
    pub official_pool_enabled: bool,
    #[serde(default)]
    pub group_order: Vec<String>, // 包含 "official_pool" 及各自定义中继 id
    #[serde(default)]
    pub custom_relays: Vec<CustomRelayEntry>,
}

impl Default for RelayConfig {
    fn default() -> Self {
        Self {
            strategy: "auto".into(),
            official_pool_enabled: true,
            group_order: vec![OFFICIAL_POOL_GROUP_ID.into()],
            custom_relays: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayProbeResult {
    pub id: String,
    pub group_id: String,
    pub name: String,
    #[serde(skip_serializing)]
    pub host: String,
    #[serde(skip_serializing)]
    pub port: u16,
    pub online: bool,
    pub milliseconds: u128,
    pub is_relay: bool,
    pub is_custom: bool,
    pub selected: bool,
    pub version: String,
    pub used_bytes: u64,
    pub quota_bytes: u64,
}

#[derive(Clone)]
pub struct ActiveRelay {
    pub id: String,
    pub group_id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub addr: SocketAddr,
    pub latency_ms: u128,
    pub is_custom: bool,
    pub client: reqwest::Client,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveRelaySummary {
    pub id: String,
    pub group_id: String,
    pub name: String,
    #[serde(skip_serializing)]
    pub host: String,
    #[serde(skip_serializing)]
    pub port: u16,
    pub latency_ms: u128,
    pub is_custom: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelaySnapshot {
    pub strategy: String,
    pub official_pool_enabled: bool,
    pub group_order: Vec<String>,
    pub custom_relays: Vec<CustomRelayEntry>,
    pub official_nodes: Vec<RelayProbeResult>,
    pub custom_probes: Vec<RelayProbeResult>,
    pub active_relay: Option<ActiveRelaySummary>,
    pub probed_at: Option<u64>,
}

#[derive(Default)]
struct RelayPoolInner {
    config_loaded: bool,
    config: RelayConfig,
    active: Option<ActiveRelay>,
    official_nodes: Vec<RelayProbeResult>,
    custom_probes: Vec<RelayProbeResult>,
    probed_at: Option<u64>,
}

#[derive(Clone, Default)]
pub struct RelayPool {
    inner: Arc<RwLock<RelayPoolInner>>,
}

impl RelayPool {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn load_config_if_needed(&self, data_dir: &Path) -> RelayConfig {
        let mut guard = self.inner.write().await;
        if !guard.config_loaded {
            let path = data_dir.join("relay-config.json");
            let mut cfg = std::fs::read(&path)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<RelayConfig>(&bytes).ok())
                .unwrap_or_default();
            normalize_relay_config(&mut cfg);
            guard.config = cfg;
            guard.config_loaded = true;
        }
        guard.config.clone()
    }

    pub async fn update_config(
        &self,
        data_dir: &Path,
        mut next: RelayConfig,
    ) -> Result<RelayConfig, String> {
        // 先校验原始策略与自定义节点，避免非法策略或超限节点被静默改写/截断。
        for item in &mut next.custom_relays {
            item.name = item.name.trim().to_owned();
            item.host = item.host.trim().to_owned();
        }
        validate_relay_config(&next)?;
        if next.custom_relays.len() > 8 {
            return Err("自建中继数量不能超过 8 个".into());
        }
        normalize_relay_config(&mut next);
        let path = data_dir.join("relay-config.json");
        let bytes =
            serde_json::to_vec_pretty(&next).map_err(|_| "无法编码中继配置".to_owned())?;
        let tmp = data_dir.join(format!("relay-config.{}.tmp", uuid::Uuid::new_v4().simple()));
        if let Err(_) = std::fs::write(&tmp, bytes).and_then(|_| std::fs::rename(&tmp, &path)) {
            let _ = std::fs::remove_file(&tmp);
            return Err("无法保存中继配置".to_owned());
        }
        let mut guard = self.inner.write().await;
        if let Some(active) = &guard.active {
            let still_allowed = if active.is_custom {
                next.custom_relays.iter().any(|c| {
                    c.id == active.id
                        && c.enabled
                        && c.host.eq_ignore_ascii_case(&active.host)
                        && c.port == active.port
                })
            } else {
                next.official_pool_enabled
            };
            if !still_allowed {
                guard.active = None;
            }
        }
        guard.config = next.clone();
        guard.config_loaded = true;
        Ok(next)
    }

    pub async fn active_client_and_port(&self) -> Option<(reqwest::Client, u16)> {
        self.inner
            .read()
            .await
            .active
            .as_ref()
            .map(|item| (item.client.clone(), item.port))
    }

    pub async fn active_addr(&self) -> Option<SocketAddr> {
        self.inner.read().await.active.as_ref().map(|item| item.addr)
    }

    pub async fn active_summary(&self) -> Option<ActiveRelaySummary> {
        self.inner
            .read()
            .await
            .active
            .as_ref()
            .map(|item| ActiveRelaySummary {
                id: item.id.clone(),
                group_id: item.group_id.clone(),
                name: item.name.clone(),
                host: item.host.clone(),
                port: item.port,
                latency_ms: item.latency_ms,
                is_custom: item.is_custom,
            })
    }

    pub async fn snapshot(&self, data_dir: &Path) -> RelaySnapshot {
        let _ = self.load_config_if_needed(data_dir).await;
        let guard = self.inner.read().await;
        RelaySnapshot {
            strategy: guard.config.strategy.clone(),
            official_pool_enabled: guard.config.official_pool_enabled,
            group_order: guard.config.group_order.clone(),
            custom_relays: guard.config.custom_relays.clone(),
            official_nodes: guard.official_nodes.clone(),
            custom_probes: guard.custom_probes.clone(),
            active_relay: guard.active.as_ref().map(|item| ActiveRelaySummary {
                id: item.id.clone(),
                group_id: item.group_id.clone(),
                name: item.name.clone(),
                host: item.host.clone(),
                port: item.port,
                latency_ms: item.latency_ms,
                is_custom: item.is_custom,
            }),
            probed_at: guard.probed_at,
        }
    }

    pub async fn clear_active(&self) {
        self.inner.write().await.active = None;
    }

    /// 官网域名仅用于发现官方中继池，并发对官方中继池与已启用自建中继执行端到端 TLS 测速，
    /// 按用户策略（自动择优 / 按顺序优先）选出主连中继。
    pub async fn discover_and_select(
        &self,
        base_client: &reqwest::Client,
        official_origin: &str,
        data_dir: &Path,
    ) -> RelaySnapshot {
        let cfg = self.load_config_if_needed(data_dir).await;
        let Some(official_host) = parse_https_host(official_origin) else {
            return self.snapshot(data_dir).await;
        };
        let cache_path = data_dir.join("relay-nodes-cache.json");
        let official_list = fetch_or_load_nodes(base_client, official_origin, &cache_path).await;
        let base_health_url = format!("{}/healthz", official_origin.trim_end_matches('/'));

        let mut tasks = Vec::new();

        // 1. 并发测速官方中继池中的所有在线节点
        for node in official_list {
            let host_clone = official_host.clone();
            let health_url = base_health_url.clone();
            tasks.push(tokio::spawn(async move {
                let start = Instant::now();
                let resolved = resolve_relay_addr(&node.host, node.port).await;
                let ok = match (
                    resolved,
                    rewrite_url_for_relay(&health_url, node.port),
                ) {
                    (Some(addr), Some((relay_url, host_hdr))) => {
                        match build_relay_client(&host_clone, addr) {
                            Ok(client) => {
                                probe_healthz_with_host(
                                    &client,
                                    &relay_url,
                                    Some(&host_hdr),
                                    Duration::from_millis(2500),
                                )
                                .await
                            }
                            Err(_) => false,
                        }
                    }
                    _ => false,
                };
                let ms = start.elapsed().as_millis();
                let probe = RelayProbeResult {
                    id: node.id.clone(),
                    group_id: OFFICIAL_POOL_GROUP_ID.into(),
                    name: node.name.clone(),
                    host: node.host.clone(),
                    port: node.port,
                    online: ok,
                    milliseconds: ms,
                    is_relay: true,
                    is_custom: false,
                    selected: false,
                    version: node.version.clone(),
                    used_bytes: node.used_bytes,
                    quota_bytes: node.quota_bytes,
                };
                (probe, if ok { resolved } else { None })
            }));
        }

        // 2. 并发测速用户自定义中继节点
        for custom in &cfg.custom_relays {
            let entry = custom.clone();
            let host_clone = official_host.clone();
            let health_url = base_health_url.clone();
            tasks.push(tokio::spawn(async move {
                let start = Instant::now();
                let resolved = resolve_relay_addr(&entry.host, entry.port).await;
                let ok = match (
                    resolved,
                    rewrite_url_for_relay(&health_url, entry.port),
                ) {
                    (Some(addr), Some((relay_url, host_hdr))) => {
                        match build_relay_client(&host_clone, addr) {
                            Ok(client) => {
                                probe_healthz_with_host(
                                    &client,
                                    &relay_url,
                                    Some(&host_hdr),
                                    Duration::from_millis(2500),
                                )
                                .await
                            }
                            Err(_) => false,
                        }
                    }
                    _ => false,
                };
                let ms = start.elapsed().as_millis();
                let probe = RelayProbeResult {
                    id: entry.id.clone(),
                    group_id: entry.id.clone(),
                    name: entry.name.clone(),
                    host: entry.host.clone(),
                    port: entry.port,
                    online: ok,
                    milliseconds: ms,
                    is_relay: true,
                    is_custom: true,
                    selected: false,
                    version: String::new(),
                    used_bytes: 0,
                    quota_bytes: 0,
                };
                (probe, if ok { resolved } else { None })
            }));
        }

        let mut official_probes = Vec::new();
        let mut custom_probes = Vec::new();
        let mut resolved_addrs: std::collections::HashMap<String, SocketAddr> =
            std::collections::HashMap::new();

        for task in tasks {
            if let Ok((probe, addr_opt)) = task.await {
                if let Some(addr) = addr_opt {
                    resolved_addrs.insert(probe.id.clone(), addr);
                }
                if probe.is_custom {
                    custom_probes.push(probe);
                } else {
                    official_probes.push(probe);
                }
            }
        }

        let winner_id = choose_route_by_policy(&cfg, &official_probes, &custom_probes);

        let mut next_active = None;
        if let Some(ref win) = winner_id {
            if let Some(probe) = official_probes
                .iter()
                .chain(custom_probes.iter())
                .find(|p| p.id == *win)
            {
                if let Some(&addr) = resolved_addrs.get(&probe.id) {
                    if let Ok(client) = build_relay_client(&official_host, addr) {
                        next_active = Some(ActiveRelay {
                            id: probe.id.clone(),
                            group_id: probe.group_id.clone(),
                            name: probe.name.clone(),
                            host: probe.host.clone(),
                            port: probe.port,
                            addr,
                            latency_ms: probe.milliseconds,
                            is_custom: probe.is_custom,
                            client,
                        });
                    }
                }
            }
        }

        for p in &mut official_probes {
            p.selected = winner_id.as_deref() == Some(p.id.as_str());
        }
        for p in &mut custom_probes {
            p.selected = winner_id.as_deref() == Some(p.id.as_str());
        }

        official_probes.sort_by(|a, b| {
            b.selected
                .cmp(&a.selected)
                .then_with(|| b.online.cmp(&a.online))
                .then_with(|| a.milliseconds.cmp(&b.milliseconds))
        });

        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .ok();

        {
            let mut guard = self.inner.write().await;
            guard.active = next_active;
            guard.official_nodes = official_probes;
            guard.custom_probes = custom_probes;
            guard.probed_at = now_ms;
        }
        self.snapshot(data_dir).await
    }
}

pub fn normalize_relay_config(cfg: &mut RelayConfig) {
    if !matches!(cfg.strategy.as_str(), "auto" | "order") {
        cfg.strategy = "auto".into();
    }
    let mut valid_custom = Vec::new();
    for mut item in cfg.custom_relays.drain(..) {
        item.name = item.name.trim().to_owned();
        item.host = item.host.trim().to_owned();
        if item.id.trim().is_empty() {
            item.id = format!("custom_{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
        }
        if !valid_custom.iter().any(|x: &CustomRelayEntry| x.id == item.id) {
            valid_custom.push(item);
        }
        if valid_custom.len() >= 8 {
            break;
        }
    }
    cfg.custom_relays = valid_custom;

    let mut order = Vec::new();
    for gid in &cfg.group_order {
        let exists = gid == OFFICIAL_POOL_GROUP_ID
            || cfg.custom_relays.iter().any(|c| c.id == *gid);
        if exists && !order.contains(gid) {
            order.push(gid.clone());
        }
    }
    if !order.iter().any(|g| g == OFFICIAL_POOL_GROUP_ID) {
        order.push(OFFICIAL_POOL_GROUP_ID.into());
    }
    for c in &cfg.custom_relays {
        if !order.contains(&c.id) {
            order.push(c.id.clone());
        }
    }
    cfg.group_order = order;
}

pub fn validate_relay_config(cfg: &RelayConfig) -> Result<(), String> {
    if !matches!(cfg.strategy.as_str(), "auto" | "order") {
        return Err("路由策略必须为 auto 或 order".into());
    }
    for item in &cfg.custom_relays {
        if item.name.is_empty() || item.name.chars().count() > 40 {
            return Err("自建中继名称不能为空且不超过 40 个字符".into());
        }
        if item.port < 1024 {
            return Err("自建中继端口需在 1024-65535 之间".into());
        }
        if !is_valid_relay_host(&item.host) {
            return Err(format!("自建中继地址无效（拒绝内网或本机地址）：{}", item.host));
        }
    }
    Ok(())
}

/// 按用户策略选出最优/主选在线中继节点（不含 EdgeOne 域名直连）。
pub fn choose_route_by_policy(
    cfg: &RelayConfig,
    official_probes: &[RelayProbeResult],
    custom_probes: &[RelayProbeResult],
) -> Option<String> {
    let custom_enabled = |id: &str| {
        cfg.custom_relays
            .iter()
            .find(|c| c.id == id)
            .is_some_and(|c| c.enabled)
    };

    if cfg.strategy == "order" {
        for gid in &cfg.group_order {
            if gid == OFFICIAL_POOL_GROUP_ID {
                if !cfg.official_pool_enabled {
                    continue;
                }
                if let Some(best) = official_probes
                    .iter()
                    .filter(|p| p.online)
                    .min_by_key(|p| p.milliseconds)
                {
                    return Some(best.id.clone());
                }
            } else if custom_enabled(gid) {
                if let Some(found) = custom_probes
                    .iter()
                    .find(|p| p.id == *gid && p.online)
                {
                    return Some(found.id.clone());
                }
            }
        }
        return None;
    }

    // auto：在所有已启用且在线的节点中选延迟最低者
    let mut candidates: Vec<&RelayProbeResult> = Vec::new();
    if cfg.official_pool_enabled {
        candidates.extend(official_probes.iter().filter(|p| p.online));
    }
    candidates.extend(
        custom_probes
            .iter()
            .filter(|p| p.online && custom_enabled(&p.id)),
    );
    candidates
        .into_iter()
        .min_by_key(|p| p.milliseconds)
        .map(|p| p.id.clone())
}

fn parse_https_host(origin: &str) -> Option<String> {
    let url = Url::parse(origin).ok()?;
    if url.scheme() != "https" {
        return None;
    }
    url.host_str().map(|h| h.to_ascii_lowercase())
}

fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let octets = v4.octets();
            let is_cgnat = octets[0] == 100 && (64..=127).contains(&octets[1]);
            let is_benchmark = octets[0] == 198 && (18..=19).contains(&octets[1]);
            let is_this_net = octets[0] == 0;
            let is_reserved = octets[0] >= 240;
            !v4.is_private()
                && !v4.is_loopback()
                && !v4.is_link_local()
                && !v4.is_broadcast()
                && !v4.is_documentation()
                && !v4.is_unspecified()
                && !v4.is_multicast()
                && !is_cgnat
                && !is_benchmark
                && !is_this_net
                && !is_reserved
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_public_ip(IpAddr::V4(mapped));
            }
            !v6.is_loopback()
                && !v6.is_unspecified()
                && !v6.is_multicast()
                && !v6.is_unique_local()
                && !v6.is_unicast_link_local()
        }
    }
}

fn is_valid_relay_host(host: &str) -> bool {
    let host = host.trim();
    if host.is_empty()
        || host.len() > 128
        || host.eq_ignore_ascii_case("localhost")
        || host.to_ascii_lowercase().ends_with(".local")
        || host.to_ascii_lowercase().ends_with(".internal")
        || host.contains('/')
        || host.contains('%')
        || host.contains(' ')
    {
        return false;
    }
    let bare = host
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(host);
    if let Ok(ip) = bare.parse::<IpAddr>() {
        return is_public_ip(ip);
    }
    if host.contains(':') || host.contains('[') || host.contains(']') {
        return false;
    }
    host.contains('.')
}

/// 严格过滤中继候选列表，拒绝内网/本机地址、特权端口与非在线节点，防止 SSRF。
pub fn filter_valid_relay_nodes(nodes: Vec<RelayNodeInfo>) -> Vec<RelayNodeInfo> {
    let mut out = Vec::new();
    for node in nodes {
        if node.id.trim().is_empty()
            || node.name.trim().is_empty()
            || node.port < 1024
            || (!node.status.is_empty() && node.status != "online")
            || !is_valid_relay_host(&node.host)
        {
            continue;
        }
        if out.iter().any(|existing: &RelayNodeInfo| existing.id == node.id) {
            continue;
        }
        out.push(node);
        if out.len() >= 24 {
            break;
        }
    }
    out
}

async fn resolve_relay_addr(host: &str, port: u16) -> Option<SocketAddr> {
    if let Ok(ip) = host.parse::<IpAddr>() {
        return is_public_ip(ip).then_some(SocketAddr::new(ip, port));
    }
    let addrs = tokio::net::lookup_host((host, port)).await.ok()?;
    for addr in addrs {
        if is_public_ip(addr.ip()) {
            return Some(addr);
        }
    }
    None
}

fn build_relay_client(
    official_host: &str,
    relay_addr: SocketAddr,
) -> Result<reqwest::Client, reqwest::Error> {
    reqwest::Client::builder()
        .resolve(official_host, relay_addr)
        .connect_timeout(Duration::from_secs(6))
        .redirect(reqwest::redirect::Policy::none())
        .build()
}

/// 将官方 HTTPS URL 改写为显式携带中继高位端口的地址，同时返回原始 Host 头（不带高位端口），
/// 确保 reqwest 精确拨号至中继端口且上游 Nginx/OpenResty 仍按官方域名匹配虚拟主机。
pub fn rewrite_url_for_relay(raw_url: &str, relay_port: u16) -> Option<(String, String)> {
    let mut url = Url::parse(raw_url).ok()?;
    if url.scheme() != "https" {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    url.set_port(Some(relay_port)).ok()?;
    Some((url.into(), host))
}

async fn probe_healthz_with_host(
    client: &reqwest::Client,
    url: &str,
    host_header: Option<&str>,
    timeout: Duration,
) -> bool {
    let mut req = client.get(url).timeout(timeout);
    if let Some(host) = host_header {
        req = req.header(reqwest::header::HOST, host);
    }
    let Ok(resp) = req.send().await else {
        return false;
    };
    if !resp.status().is_success() {
        return false;
    }
    resp.json::<serde_json::Value>()
        .await
        .ok()
        .and_then(|v| v.get("status").and_then(|s| s.as_str()).map(str::to_owned))
        .as_deref()
        == Some("ok")
}

async fn fetch_or_load_nodes(
    client: &reqwest::Client,
    official_origin: &str,
    cache_path: &PathBuf,
) -> Vec<RelayNodeInfo> {
    let url = format!("{}/api/relay/nodes", official_origin.trim_end_matches('/'));
    if let Ok(resp) = client.get(&url).timeout(Duration::from_secs(5)).send().await {
        if resp.status().is_success() {
            if let Ok(parsed) = resp.json::<RelayDiscoveryResponse>().await {
                let valid = filter_valid_relay_nodes(parsed.nodes);
                if let Ok(bytes) = serde_json::to_vec(&valid) {
                    let tmp = cache_path.with_file_name(format!(
                        "relay-nodes.{}.tmp",
                        uuid::Uuid::new_v4().simple()
                    ));
                    if std::fs::write(&tmp, bytes).is_ok() {
                        if std::fs::rename(&tmp, cache_path).is_err() {
                            let _ = std::fs::remove_file(&tmp);
                        }
                    } else {
                        let _ = std::fs::remove_file(&tmp);
                    }
                }
                return valid;
            }
        }
    }
    std::fs::read(cache_path)
        .ok()
        .and_then(|raw| serde_json::from_slice::<Vec<RelayNodeInfo>>(&raw).ok())
        .map(filter_valid_relay_nodes)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_probe(id: &str, group_id: &str, ms: u128, online: bool, is_custom: bool) -> RelayProbeResult {
        RelayProbeResult {
            id: id.into(),
            group_id: group_id.into(),
            name: id.into(),
            host: "154.219.119.227".into(),
            port: 28443,
            online,
            milliseconds: ms,
            is_relay: true,
            is_custom,
            selected: false,
            version: "1.0.0".into(),
            used_bytes: 0,
            quota_bytes: 0,
        }
    }

    #[test]
    fn filters_private_and_invalid_relay_nodes() {
        let input = vec![
            RelayNodeInfo {
                id: "r1".into(),
                name: "香港2".into(),
                host: "154.219.119.227".into(),
                port: 28443,
                status: "online".into(),
                used_bytes: 0,
                quota_bytes: 0,
                version: "1.0.0".into(),
            },
            RelayNodeInfo {
                id: "r2".into(),
                name: "内网非法".into(),
                host: "192.168.1.10".into(),
                port: 18443,
                status: "online".into(),
                used_bytes: 0,
                quota_bytes: 0,
                version: "1.0.0".into(),
            },
            RelayNodeInfo {
                id: "r3".into(),
                name: "排空节点".into(),
                host: "43.132.10.21".into(),
                port: 18443,
                status: "draining".into(),
                used_bytes: 0,
                quota_bytes: 0,
                version: "1.0.0".into(),
            },
        ];
        let valid = filter_valid_relay_nodes(input);
        assert_eq!(valid.len(), 1);
        assert_eq!(valid[0].id, "r1");
    }

    #[test]
    fn route_policy_supports_auto_and_order_failover() {
        let mut cfg = RelayConfig {
            strategy: "order".into(),
            official_pool_enabled: true,
            group_order: vec!["custom_1".into(), OFFICIAL_POOL_GROUP_ID.into()],
            custom_relays: vec![CustomRelayEntry {
                id: "custom_1".into(),
                name: "自建香港".into(),
                host: "154.219.119.227".into(),
                port: 28443,
                enabled: true,
            }],
        };
        let official = vec![sample_probe("rly_hk2", OFFICIAL_POOL_GROUP_ID, 42, true, false)];
        let custom_online = vec![sample_probe("custom_1", "custom_1", 110, true, true)];
        let custom_offline = vec![sample_probe("custom_1", "custom_1", 999, false, true)];

        // 按顺序优先：custom_1 在线则即便延迟略高也优先走主选
        assert_eq!(
            choose_route_by_policy(&cfg, &official, &custom_online).as_deref(),
            Some("custom_1")
        );
        // 主选离线时自动故障切换到备选官方中继池
        assert_eq!(
            choose_route_by_policy(&cfg, &official, &custom_offline).as_deref(),
            Some("rly_hk2")
        );
        // 切到自动择优：按延迟最低选 rly_hk2
        cfg.strategy = "auto".into();
        assert_eq!(
            choose_route_by_policy(&cfg, &official, &custom_online).as_deref(),
            Some("rly_hk2")
        );
    }

    #[test]
    fn rewrites_official_https_url_to_explicit_relay_port() {
        let (url, host) =
            rewrite_url_for_relay("https://opsdeck.itzkb.cn/api/me?x=1", 28443).unwrap();
        assert_eq!(url, "https://opsdeck.itzkb.cn:28443/api/me?x=1");
        assert_eq!(host, "opsdeck.itzkb.cn");
    }

    #[test]
    fn validates_special_ip_ranges_and_ipv6_hosts() {
        assert!(!is_public_ip("100.64.0.1".parse().unwrap()));
        assert!(!is_public_ip("198.18.0.1".parse().unwrap()));
        assert!(!is_public_ip("0.1.2.3".parse().unwrap()));
        assert!(!is_public_ip("240.0.0.1".parse().unwrap()));
        assert!(!is_public_ip("::ffff:127.0.0.1".parse().unwrap()));
        assert!(!is_public_ip("::ffff:100.64.0.1".parse().unwrap()));
        assert!(is_public_ip("2606:4700:4700::1111".parse().unwrap()));
        assert!(is_valid_relay_host("2606:4700:4700::1111"));
        assert!(is_valid_relay_host("[2606:4700:4700::1111]"));
        assert!(!is_valid_relay_host("fe80::1%eth0"));
        assert!(!is_valid_relay_host("bad:host"));
    }
}
