// 作者：Lethe；创建日期：2026-12-18。
// 云舵桌面端官方中继发现、并发端到端测速择优与故障自动回退。
use serde::{Deserialize, Serialize};
use std::{
    net::{IpAddr, SocketAddr},
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::RwLock;
use url::Url;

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

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayProbeResult {
    pub id: String,
    pub name: String,
    pub online: bool,
    pub milliseconds: u128,
    pub is_relay: bool,
    pub selected: bool,
}

#[derive(Clone)]
pub struct ActiveRelay {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub addr: SocketAddr,
    pub latency_ms: u128,
    pub client: reqwest::Client,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveRelaySummary {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub latency_ms: u128,
}

#[derive(Default)]
struct RelayPoolInner {
    active: Option<ActiveRelay>,
    last_probes: Vec<RelayProbeResult>,
}

#[derive(Clone, Default)]
pub struct RelayPool {
    inner: Arc<RwLock<RelayPoolInner>>,
}

impl RelayPool {
    pub fn new() -> Self {
        Self::default()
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
                name: item.name.clone(),
                host: item.host.clone(),
                port: item.port,
                latency_ms: item.latency_ms,
            })
    }

    pub async fn clear_active(&self) {
        self.inner.write().await.active = None;
    }

    /// 拉取官网中继发现列表（支持本地缓存兜底），并发对直连与各中继执行端到端 TLS 测速并择优切换。
    pub async fn discover_and_select(
        &self,
        base_client: &reqwest::Client,
        official_origin: &str,
        data_dir: &Path,
    ) -> Vec<RelayProbeResult> {
        let Some(official_host) = parse_https_host(official_origin) else {
            return Vec::new();
        };
        let cache_path = data_dir.join("relay-nodes-cache.json");
        let nodes = fetch_or_load_nodes(base_client, official_origin, &cache_path).await;

        let mut tasks = Vec::new();

        // 1. 并发测速官方直连
        {
            let client = base_client.clone();
            let health_url = format!("{}/healthz", official_origin.trim_end_matches('/'));
            tasks.push(tokio::spawn(async move {
                let start = Instant::now();
                let ok = probe_healthz(&client, &health_url, Duration::from_millis(2500)).await;
                (
                    RelayProbeResult {
                        id: "direct".into(),
                        name: "官方云端直连".into(),
                        online: ok,
                        milliseconds: start.elapsed().as_millis(),
                        is_relay: false,
                        selected: false,
                    },
                    None::<(RelayNodeInfo, SocketAddr)>,
                )
            }));
        }

        // 2. 并发测速每个候选官方中继（真实端到端 TLS 校验官方域名证书，显式走中继高位端口）
        for node in nodes {
            let host_clone = official_host.clone();
            let base_health_url = format!("{}/healthz", official_origin.trim_end_matches('/'));
            tasks.push(tokio::spawn(async move {
                let start = Instant::now();
                let resolved = resolve_relay_addr(&node.host, node.port).await;
                let Some(addr) = resolved else {
                    return (
                        RelayProbeResult {
                            id: node.id,
                            name: format!("中继 · {}", node.name),
                            online: false,
                            milliseconds: start.elapsed().as_millis(),
                            is_relay: true,
                            selected: false,
                        },
                        None,
                    );
                };
                let ok = match (
                    build_relay_client(&host_clone, addr),
                    rewrite_url_for_relay(&base_health_url, node.port),
                ) {
                    (Ok(client), Some((relay_url, host_hdr))) => {
                        probe_healthz_with_host(
                            &client,
                            &relay_url,
                            Some(&host_hdr),
                            Duration::from_millis(2500),
                        )
                        .await
                    }
                    _ => false,
                };
                (
                    RelayProbeResult {
                        id: node.id.clone(),
                        name: format!("中继 · {}", node.name),
                        online: ok,
                        milliseconds: start.elapsed().as_millis(),
                        is_relay: true,
                        selected: false,
                    },
                    if ok { Some((node, addr)) } else { None },
                )
            }));
        }

        let mut probes = Vec::new();
        let mut relay_candidates = Vec::new();
        for task in tasks {
            if let Ok((probe, relay_opt)) = task.await {
                if let Some((node, addr)) = relay_opt {
                    relay_candidates.push((node, addr, probe.milliseconds));
                }
                probes.push(probe);
            }
        }

        let best_id = choose_best_route(&probes);
        let mut next_active = None;
        if let Some(ref winner) = best_id {
            if let Some((node, addr, ms)) = relay_candidates
                .into_iter()
                .find(|(n, _, _)| n.id == *winner)
            {
                if let Ok(client) = build_relay_client(&official_host, addr) {
                    next_active = Some(ActiveRelay {
                        id: node.id,
                        name: node.name,
                        host: node.host,
                        port: node.port,
                        addr,
                        latency_ms: ms,
                        client,
                    });
                }
            }
        }

        for probe in &mut probes {
            if let Some(ref winner) = best_id {
                probe.selected = probe.id == *winner;
            }
        }
        probes.sort_by(|a, b| {
            b.selected
                .cmp(&a.selected)
                .then_with(|| b.online.cmp(&a.online))
                .then_with(|| a.milliseconds.cmp(&b.milliseconds))
        });

        let mut guard = self.inner.write().await;
        guard.active = next_active;
        guard.last_probes = probes.clone();
        probes
    }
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
            !v4.is_private()
                && !v4.is_loopback()
                && !v4.is_link_local()
                && !v4.is_broadcast()
                && !v4.is_documentation()
                && !v4.is_unspecified()
                && !v4.is_multicast()
        }
        IpAddr::V6(v6) => {
            !v6.is_loopback()
                && !v6.is_unspecified()
                && !v6.is_multicast()
                && !v6.is_unique_local()
                && !v6.is_unicast_link_local()
        }
    }
}

/// 严格过滤中继候选列表，拒绝内网/本机地址、特权端口与非在线节点，防止 SSRF。
pub fn filter_valid_relay_nodes(nodes: Vec<RelayNodeInfo>) -> Vec<RelayNodeInfo> {
    let mut out = Vec::new();
    for node in nodes {
        if node.id.trim().is_empty()
            || node.name.trim().is_empty()
            || node.port < 1024
            || (!node.status.is_empty() && node.status != "online")
        {
            continue;
        }
        let host = node.host.trim();
        if host.is_empty()
            || host.len() > 128
            || host.eq_ignore_ascii_case("localhost")
            || host.to_ascii_lowercase().ends_with(".local")
            || host.to_ascii_lowercase().ends_with(".internal")
            || host.contains('/')
            || host.contains(':')
            || host.contains(' ')
        {
            continue;
        }
        if let Ok(ip) = host.parse::<IpAddr>() {
            if !is_public_ip(ip) {
                continue;
            }
        }
        if out.iter().any(|existing: &RelayNodeInfo| existing.id == node.id) {
            continue;
        }
        out.push(node);
        if out.len() >= 12 {
            break;
        }
    }
    out
}

/// 在所有在线候选中选出延迟最低的线路（包括官方直连与各中继节点）。
pub fn choose_best_route(probes: &[RelayProbeResult]) -> Option<String> {
    probes
        .iter()
        .filter(|p| p.online)
        .min_by_key(|p| p.milliseconds)
        .map(|p| p.id.clone())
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

fn build_relay_client(official_host: &str, relay_addr: SocketAddr) -> Result<reqwest::Client, reqwest::Error> {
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

async fn probe_healthz(client: &reqwest::Client, url: &str, timeout: Duration) -> bool {
    probe_healthz_with_host(client, url, None, timeout).await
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
    if let Ok(resp) = client.get(&url).timeout(Duration::from_secs(4)).send().await {
        if resp.status().is_success() {
            if let Ok(parsed) = resp.json::<RelayDiscoveryResponse>().await {
                let valid = filter_valid_relay_nodes(parsed.nodes);
                if let Ok(bytes) = serde_json::to_vec(&valid) {
                    let tmp = cache_path.with_extension("tmp");
                    if std::fs::write(&tmp, bytes).is_ok() {
                        let _ = std::fs::rename(&tmp, cache_path);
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

    #[test]
    fn filters_private_and_invalid_relay_nodes() {
        let input = vec![
            RelayNodeInfo {
                id: "r1".into(),
                name: "香港 · CMI".into(),
                host: "43.132.10.20".into(),
                port: 18443,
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
                name: "本机非法".into(),
                host: "127.0.0.1".into(),
                port: 18443,
                status: "online".into(),
                used_bytes: 0,
                quota_bytes: 0,
                version: "1.0.0".into(),
            },
            RelayNodeInfo {
                id: "r4".into(),
                name: "排空节点".into(),
                host: "43.132.10.21".into(),
                port: 18443,
                status: "draining".into(),
                used_bytes: 0,
                quota_bytes: 0,
                version: "1.0.0".into(),
            },
            RelayNodeInfo {
                id: "r5".into(),
                name: "特权端口".into(),
                host: "43.132.10.22".into(),
                port: 443,
                status: "online".into(),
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
    fn chooses_lowest_latency_online_route() {
        let probes = vec![
            RelayProbeResult {
                id: "direct".into(),
                name: "官方云端直连".into(),
                online: true,
                milliseconds: 1280,
                is_relay: false,
                selected: false,
            },
            RelayProbeResult {
                id: "rly_hk".into(),
                name: "中继 · 香港".into(),
                online: true,
                milliseconds: 42,
                is_relay: true,
                selected: false,
            },
            RelayProbeResult {
                id: "rly_dead".into(),
                name: "中继 · 离线".into(),
                online: false,
                milliseconds: 5,
                is_relay: true,
                selected: false,
            },
        ];
        assert_eq!(choose_best_route(&probes).as_deref(), Some("rly_hk"));
    }

    #[test]
    fn rewrites_official_https_url_to_explicit_relay_port() {
        let (url, host) =
            rewrite_url_for_relay("https://opsdeck.itzkb.cn/api/me?x=1", 28443).unwrap();
        assert_eq!(url, "https://opsdeck.itzkb.cn:28443/api/me?x=1");
        assert_eq!(host, "opsdeck.itzkb.cn");
    }
}
