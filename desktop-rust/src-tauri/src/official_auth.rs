// 作者：Lethe；创建日期：2026-12-20。
// 官方桌面授权只保存加密会话；PKCE 验证器和一次性授权码仅驻留内存。
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;
use url::Url;

struct Pending {
    verifier: String,
    state: String,
    device: String,
    url: String,
    code: Option<String>,
    created: Instant,
}

struct State {
    session: Value,
    pending: Option<Pending>,
}

pub struct OfficialAuth {
    root: PathBuf,
    origin: String,
    state: Mutex<State>,
}

impl OfficialAuth {
    pub fn load(root: PathBuf, origin: &str) -> Self {
        let session = crate::plugin_host::secret(
            &root,
            &root.join("official-session.enc"),
            "get",
            &Value::Null,
        )
        .ok()
        .and_then(|v| {
            v.as_str()
                .and_then(|s| serde_json::from_str::<Value>(s).ok())
        })
        .filter(|v| {
            v["officialOrigin"] == origin
                && v["sessionToken"].as_str().is_some_and(|s| !s.is_empty())
        })
        .unwrap_or(Value::Null);
        Self {
            root,
            origin: origin.into(),
            state: Mutex::new(State {
                session,
                pending: None,
            }),
        }
    }

    fn save(&self, session: &Value) -> Result<(), String> {
        crate::plugin_host::secret(
            &self.root,
            &self.root.join("official-session.enc"),
            if session.is_null() { "remove" } else { "set" },
            &json!({"data": session.to_string()}),
        )?;
        Ok(())
    }

    pub async fn snapshot(&self) -> Value {
        let state = self.state.lock().await;
        let pending = state
            .pending
            .as_ref()
            .filter(|p| p.created.elapsed() < Duration::from_secs(600));
        json!({
            "authenticated": !state.session.is_null(),
            "user": state.session["user"], "expiresAt": state.session["expiresAt"],
            "activeWorkspaceId": state.session["activeWorkspaceId"],
            "workspaces": state.session["workspaces"].as_array().cloned().unwrap_or_default(),
            "authorizationUrl": pending.map(|p| &p.url),
            "callback": pending.and_then(|p| p.code.as_ref().map(|code| json!({"code":code,"state":p.state})))
        })
    }

    pub async fn headers(&self) -> reqwest::header::HeaderMap {
        self.headers_and_token().await.0
    }

    pub async fn headers_and_token(&self) -> (reqwest::header::HeaderMap, Option<String>) {
        let state = self.state.lock().await;
        let mut headers = reqwest::header::HeaderMap::new();
        let mut used_token = None;
        if let Some(token) = state.session["sessionToken"].as_str().filter(|s| !s.is_empty()) {
            if let Ok(value) = format!("Bearer {token}").parse() {
                headers.insert(reqwest::header::AUTHORIZATION, value);
                used_token = Some(token.to_owned());
            }
        }
        if let Some(id) = state.session["activeWorkspaceId"]
            .as_str()
            .filter(|s| !s.is_empty())
        {
            if let Ok(value) = id.parse() {
                headers.insert("x-opsdeck-workspace", value);
            }
        }
        (headers, used_token)
    }

    pub async fn begin(&self) -> Result<Value, String> {
        let random = || -> Result<String, String> {
            let mut bytes = [0; 32];
            SystemRandom::new()
                .fill(&mut bytes)
                .map_err(|_| "无法生成安全授权随机数")?;
            Ok(URL_SAFE_NO_PAD.encode(bytes))
        };
        let verifier = random()?;
        let state = random()?;
        let challenge =
            URL_SAFE_NO_PAD.encode(digest::digest(&digest::SHA256, verifier.as_bytes()).as_ref());
        let device = std::env::var("COMPUTERNAME")
            .or_else(|_| std::env::var("HOSTNAME"))
            .unwrap_or_else(|_| "云舵桌面端".into())
            .chars()
            .take(80)
            .collect::<String>();
        let mut url = Url::parse(&format!(
            "{}/desktop/authorize",
            self.origin.trim_end_matches('/')
        ))
        .map_err(|_| "官方云端地址无效")?;
        url.query_pairs_mut()
            .append_pair("code_challenge", &challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("state", &state)
            .append_pair("device_name", &device)
            .append_pair("redirect_uri", "opsdeck://auth/callback");
        let url = url.to_string();
        self.state.lock().await.pending = Some(Pending {
            verifier,
            state,
            device,
            url: url.clone(),
            code: None,
            created: Instant::now(),
        });
        Ok(json!({"authorizationUrl":url}))
    }

    pub async fn callback(&self, raw: &str) -> Result<Value, String> {
        let (code, state) = parse_callback(raw)?;
        let mut guard = self.state.lock().await;
        let pending = guard.pending.as_mut().ok_or("请先在桌面端发起授权")?;
        if pending.created.elapsed() >= Duration::from_secs(600) || pending.state != state {
            return Err("授权状态不匹配或已超时，请重新登录".into());
        }
        pending.code = Some(code.clone());
        Ok(json!({"code":code,"state":state}))
    }

    pub async fn exchange(
        &self,
        client: &reqwest::Client,
        relay_port: Option<u16>,
        input: &Value,
    ) -> Result<(), String> {
        let (verifier, pending_state, code) = {
            let guard = self.state.lock().await;
            let pending = guard.pending.as_ref().ok_or("请先发起浏览器授权")?;
            if pending.created.elapsed() >= Duration::from_secs(600) {
                return Err("授权已超时，请重新登录".into());
            }
            let raw = input["code"].as_str().unwrap_or("").trim();
            let (code, state) = if raw.starts_with("opsdeck:") {
                parse_callback(raw)?
            } else {
                (
                    raw.to_owned(),
                    input["state"].as_str().unwrap_or("").to_owned(),
                )
            };
            if state.is_empty() || state != pending.state || code.is_empty() || code.len() > 4096 {
                return Err("授权码或授权状态无效".into());
            }
            (pending.verifier.clone(), pending.state.clone(), code)
        };
        let raw_url = format!("{}/api/auth/desktop/token", self.origin.trim_end_matches('/'));
        let (url, host_hdr) = relay_port
            .and_then(|port| crate::relay::rewrite_url_for_relay(&raw_url, port))
            .map(|(u, h)| (u, Some(h)))
            .unwrap_or((raw_url, None));
        let mut req = client
            .post(url)
            .timeout(Duration::from_secs(20))
            .header("X-AutoShip-Request", "1")
            .header("X-OpsDeck-Client", "desktop")
            // 服务端 decode() 启用了 DisallowUnknownFields()，且 deviceName 已在 approve 阶段绑定到授权码，换票仅传约定字段。
            .json(&json!({"code":code,"codeVerifier":verifier}));
        if let Some(host) = host_hdr {
            req = req.header(reqwest::header::HOST, host);
        }
        let response = req
            .send()
            .await
            .map_err(|_| "无法连接官方云端，请稍后重试")?;
        let success = response.status().is_success();
        let session: Value = response.json().await.map_err(|_| "官方授权响应无效")?;
        if !success {
            let mut guard = self.state.lock().await;
            if let Some(p) = guard.pending.as_mut() {
                if p.verifier == verifier && p.state == pending_state {
                    p.code = None;
                }
            }
            let message = session["error"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("授权码无效、已使用或已过期，请重新授权");
            return Err(message.to_owned());
        }
        let token = session["sessionToken"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or("官方授权缺少会话令牌")?;
        if format!("Bearer {token}")
            .parse::<reqwest::header::HeaderValue>()
            .is_err()
            || !session["user"].is_object()
            || !session["workspaces"].is_array()
        {
            return Err("官方会话或工作空间响应无效".into());
        }
        // 只保留协议约定字段，防止意外持久化服务端返回的密码等额外材料。
        let mut user = serde_json::Map::new();
        for key in [
            "id", "username", "name", "email", "avatar", "role", "plan", "isSuper",
        ] {
            if let Some(value) = session["user"].get(key) {
                user.insert(key.into(), value.clone());
            }
        }
        let session = json!({"officialOrigin":self.origin,"sessionToken":session["sessionToken"],
            "expiresAt":session["expiresAt"],"user":user,
            "workspaces":session["workspaces"],"activeWorkspaceId":""});
        let mut guard = self.state.lock().await;
        if !guard
            .pending
            .as_ref()
            .is_some_and(|p| p.verifier == verifier && p.state == pending_state)
        {
            return Err("授权状态已变更，请重新登录".into());
        }
        self.save(&session)?;
        guard.session = session;
        guard.pending = None;
        Ok(())
    }

    pub async fn refresh(
        &self,
        client: &reqwest::Client,
        relay_port: Option<u16>,
    ) -> Result<(), String> {
        let token = {
            let guard = self.state.lock().await;
            guard.session["sessionToken"]
                .as_str()
                .ok_or("请先登录官方云端")?
                .to_owned()
        };
        let raw_url = format!("{}/api/workspaces", self.origin.trim_end_matches('/'));
        let (url, host_hdr) = relay_port
            .and_then(|port| crate::relay::rewrite_url_for_relay(&raw_url, port))
            .map(|(u, h)| (u, Some(h)))
            .unwrap_or((raw_url, None));
        let mut req = client
            .get(url)
            .bearer_auth(&token)
            .timeout(Duration::from_secs(20));
        if let Some(host) = host_hdr {
            req = req.header(reqwest::header::HOST, host);
        }
        let response = req.send().await.map_err(|_| "刷新工作空间失败")?;
        if !response.status().is_success() {
            return Err("无法读取工作空间，请重新登录或稍后重试".into());
        }
        let result: Value = response.json().await.map_err(|_| "工作空间响应无效")?;
        if !result["workspaces"].is_array() {
            return Err("工作空间列表无效".into());
        }
        let mut guard = self.state.lock().await;
        if guard.session["sessionToken"].as_str() != Some(token.as_str()) {
            return Err("会话状态已改变，请重试".into());
        }
        let mut session = guard.session.clone();
        session["workspaces"] = result["workspaces"].clone();
        if !has_workspace(
            &session,
            session["activeWorkspaceId"].as_str().unwrap_or(""),
        ) {
            session["activeWorkspaceId"] = json!("");
        }
        self.save(&session)?;
        guard.session = session;
        Ok(())
    }

    pub async fn select(&self, id: &str) -> Result<(), String> {
        let mut guard = self.state.lock().await;
        if !has_workspace(&guard.session, id) || id.parse::<reqwest::header::HeaderValue>().is_err()
        {
            return Err("请选择已加入的工作空间".into());
        }
        let mut session = guard.session.clone();
        session["activeWorkspaceId"] = json!(id);
        self.save(&session)?;
        guard.session = session;
        Ok(())
    }

    pub async fn cancel(&self) {
        self.state.lock().await.pending = None;
    }
    pub async fn clear(&self) -> Result<(), String> {
        let mut guard = self.state.lock().await;
        self.save(&Value::Null)?;
        guard.session = Value::Null;
        guard.pending = None;
        Ok(())
    }

    /// 仅当请求发起时携带的令牌仍是当前有效会话令牌时才清除，防止迟到的 401 误踢新登录会话。
    pub async fn clear_if_token(&self, expected_token: &str) -> Result<bool, String> {
        if expected_token.is_empty() {
            return Ok(false);
        }
        let mut guard = self.state.lock().await;
        let current = guard.session["sessionToken"].as_str().unwrap_or("");
        if current != expected_token {
            return Ok(false);
        }
        self.save(&Value::Null)?;
        guard.session = Value::Null;
        guard.pending = None;
        Ok(true)
    }
}

fn has_workspace(session: &Value, id: &str) -> bool {
    !id.is_empty()
        && session["workspaces"]
            .as_array()
            .is_some_and(|list| list.iter().any(|w| w["id"].as_str() == Some(id)))
}

fn parse_callback(raw: &str) -> Result<(String, String), String> {
    let url = Url::parse(raw).map_err(|_| "授权回调地址无效")?;
    if url.scheme() != "opsdeck"
        || url.host_str() != Some("auth")
        || url.path() != "/callback"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
    {
        return Err("授权回调地址不受信任".into());
    }
    let values = |key: &str| -> Result<String, String> {
        let values: Vec<_> = url
            .query_pairs()
            .filter(|(k, _)| k == key)
            .map(|(_, v)| v.into_owned())
            .collect();
        if values.len() != 1 || values[0].is_empty() || values[0].len() > 4096 {
            return Err("授权回调参数无效".into());
        }
        Ok(values[0].clone())
    };
    Ok((values("code")?, values("state")?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn clear_if_token_preserves_newer_session() {
        let root = std::env::temp_dir().join(format!("opsdeck-auth-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let auth = OfficialAuth {
            root: root.clone(),
            origin: "https://opsdeck.example".into(),
            state: Mutex::new(State {
                session: json!({
                    "officialOrigin": "https://opsdeck.example",
                    "sessionToken": "token-new",
                    "activeWorkspaceId": "ws-1",
                }),
                pending: None,
            }),
        };

        // 迟到的旧令牌 401 不能清掉新会话
        assert!(!auth.clear_if_token("token-old").await.unwrap());
        let (headers, used) = auth.headers_and_token().await;
        assert_eq!(used.as_deref(), Some("token-new"));
        assert_eq!(
            headers.get(reqwest::header::AUTHORIZATION).and_then(|v| v.to_str().ok()),
            Some("Bearer token-new")
        );

        // 空令牌不能误清会话
        assert!(!auth.clear_if_token("").await.unwrap());

        // 当前有效令牌失效时应正常清除
        assert!(auth.clear_if_token("token-new").await.unwrap());
        let (_, after) = auth.headers_and_token().await;
        assert!(after.is_none());

        let _ = std::fs::remove_dir_all(&root);
    }
}
