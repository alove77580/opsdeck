// 作者：Lethe；创建日期：2026-12-18。
// 分发请求使用独立无会话客户端，公共加速线路永远不携带公司 Cookie 和本机令牌。
use futures_util::StreamExt;
use serde_json::Value;
use std::time::Duration;

pub fn client() -> reqwest::Client {
    // 总下载时长不设硬上限，避免慢速大安装包被中断；首包与分片卡顿由 read_with_progress 单独超时控制。
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 5 || attempt.url().scheme() != "https" {
                attempt.stop()
            } else {
                attempt.follow()
            }
        }))
        .build()
        .expect("创建公共分发客户端失败")
}

pub async fn read(client: &reqwest::Client, url: &str, limit: usize) -> Result<Vec<u8>, String> {
    read_with_progress(client, url, limit, Duration::from_secs(12), Duration::from_secs(12), |_, _| {}).await
}

pub async fn read_with_timeout(
    client: &reqwest::Client,
    url: &str,
    limit: usize,
    timeout: Duration,
) -> Result<Vec<u8>, String> {
    read_with_progress(client, url, limit, timeout, timeout, |_, _| {}).await
}

pub async fn read_with_progress<F>(
    client: &reqwest::Client,
    url: &str,
    limit: usize,
    header_timeout: Duration,
    chunk_timeout: Duration,
    mut on_progress: F,
) -> Result<Vec<u8>, String>
where
    F: FnMut(usize, usize) + Send,
{
    let response = tokio::time::timeout(header_timeout, client.get(url).send())
        .await
        .map_err(|_| "发布源响应超时")?
        .map_err(|_| "发布源暂时不可用")?;
    read_response_with_progress(response, limit, chunk_timeout, &mut on_progress).await
}

pub async fn read_response(response: reqwest::Response, limit: usize) -> Result<Vec<u8>, String> {
    let mut noop = |_, _| {};
    read_response_with_progress(response, limit, Duration::from_secs(15), &mut noop).await
}

async fn read_response_with_progress(
    response: reqwest::Response,
    limit: usize,
    chunk_timeout: Duration,
    on_progress: &mut (dyn FnMut(usize, usize) + Send),
) -> Result<Vec<u8>, String> {
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err("NOT_FOUND".into());
    }
    if !response.status().is_success()
        || response.content_length().is_some_and(|n| n > limit as u64)
    {
        return Err("发布文件不可用或超过大小限制".into());
    }
    let total = response
        .content_length()
        .and_then(|n| usize::try_from(n).ok())
        .unwrap_or(0);
    on_progress(0, total);
    let mut stream = response.bytes_stream();
    let mut raw = Vec::new();
    while let Some(item) = tokio::time::timeout(chunk_timeout, stream.next())
        .await
        .map_err(|_| "发布文件下载超时")?
    {
        let chunk = item.map_err(|_| "发布文件下载中断")?;
        if raw.len() + chunk.len() > limit {
            return Err("发布文件超过大小限制".into());
        }
        raw.extend_from_slice(&chunk);
        on_progress(raw.len(), total);
    }
    Ok(raw)
}

// 服务端只解析已发布附件路径；旧飞牛不支持此接口时自动退回原地址。
pub async fn urls(client: &reqwest::Client, origin: &str, path: &str) -> Vec<String> {
    let mut result = Vec::new();
    if let Ok(mut endpoint) = url::Url::parse(&format!(
        "{}/api/distribution/resolve",
        origin.trim_end_matches('/')
    )) {
        endpoint.query_pairs_mut().append_pair("path", path);
        if let Ok(raw) = read(client, endpoint.as_str(), 16384).await {
            if let Ok(value) = serde_json::from_slice::<Value>(&raw) {
                if let Some(items) = value["downloadUrls"].as_array() {
                    for item in items.iter().take(9).filter_map(Value::as_str) {
                        if valid_public_url(item) && !result.iter().any(|u| u == item) {
                            result.push(item.to_owned());
                        }
                    }
                }
            }
        }
    }
    let fallback = format!("{}{}", origin.trim_end_matches('/'), path);
    if !result.contains(&fallback) {
        result.push(fallback);
    }
    result
}

fn valid_public_url(value: &str) -> bool {
    let Ok(url) = url::Url::parse(value) else {
        return false;
    };
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.fragment().is_none()
        && url.query().is_none()
        && url
            .host_str()
            .is_some_and(|host| host != "localhost" && host.parse::<std::net::IpAddr>().is_err())
        && (url.host_str() == Some("github.com") || url.path().starts_with("/https://github.com/"))
        && value.contains("/releases/download/")
}
