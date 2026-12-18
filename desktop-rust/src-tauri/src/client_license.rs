// 作者：Lethe；创建日期：2026-12-18。
// 桌面端 Ed25519 商业授权令牌校验、本地持久化、离线宽限期判断与本机 Sidecar 引擎同步。
use base64::{engine::general_purpose::{STANDARD as BASE64, URL_SAFE_NO_PAD as BASE64URL}, Engine as _};
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::RwLock,
    time::{SystemTime, UNIX_EPOCH},
};

const LICENSE_PREFIX: &str = "OPS1.";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LicensePayload {
    pub id: String,
    pub subject: String,
    #[serde(default)]
    pub user_id: String,
    pub plan: String,
    #[serde(default)]
    pub entitlements: Vec<String>,
    #[serde(default)]
    pub max_servers: i32,
    #[serde(default)]
    pub max_devices: i32,
    #[serde(default)]
    pub offline: bool,
    #[serde(rename = "iat", default)]
    pub issued_at: i64,
    #[serde(rename = "exp", default)]
    pub expires_at: i64,
    #[serde(default)]
    pub grace_until: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredLicense {
    pub token: String,
    pub public_key: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseStatus {
    pub active: bool,
    pub source: String,
    pub status: String, // none / active / grace / expired / invalid
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan: Option<String>,
    #[serde(default)]
    pub entitlements: Vec<String>,
    #[serde(default)]
    pub max_servers: i32,
    #[serde(default)]
    pub max_devices: i32,
    #[serde(default)]
    pub offline: bool,
    #[serde(default)]
    pub issued_at: i64,
    #[serde(default)]
    pub expires_at: i64,
    #[serde(default)]
    pub grace_until: i64,
    #[serde(default)]
    pub in_grace: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl LicenseStatus {
    pub fn none() -> Self {
        Self {
            active: false,
            source: "none".to_owned(),
            status: "none".to_owned(),
            id: None,
            subject: None,
            plan: None,
            entitlements: Vec::new(),
            max_servers: 0,
            max_devices: 0,
            offline: false,
            issued_at: 0,
            expires_at: 0,
            grace_until: 0,
            in_grace: false,
            error: None,
        }
    }
}

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 解析 PEM 格式的 SPKI Ed25519 公钥并提取 32 字节原始公钥。
fn extract_ed25519_raw_public_key(pem_text: &str) -> Result<Vec<u8>, String> {
    let body: String = pem_text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with("-----"))
        .collect();
    if body.is_empty() {
        return Err("缺少 Ed25519 验签公钥".into());
    }
    let spki = BASE64
        .decode(body)
        .map_err(|_| "Ed25519 公钥 PEM 解码失败".to_owned())?;
    if spki.len() < 32 {
        return Err("Ed25519 公钥长度无效".into());
    }
    Ok(spki[spki.len() - 32..].to_vec())
}

/// 校验 `OPS1.<base64url(payloadJSON)>.<base64url(ed25519Sig)>` 授权令牌签名并解码载荷。
pub fn verify_ops1_token(token: &str, public_key_pem: &str) -> Result<LicensePayload, String> {
    let trimmed = token.trim();
    let rest = trimmed
        .strip_prefix(LICENSE_PREFIX)
        .ok_or_else(|| "授权令牌前缀无效，必须以 OPS1. 开头".to_owned())?;
    let mut parts = rest.split('.');
    let payload_b64 = parts.next().unwrap_or("");
    let sig_b64 = parts.next().unwrap_or("");
    if payload_b64.is_empty() || sig_b64.is_empty() || parts.next().is_some() {
        return Err("授权令牌结构无效".into());
    }
    let raw_pub = extract_ed25519_raw_public_key(public_key_pem)?;
    let sig_bytes = BASE64URL
        .decode(sig_b64)
        .map_err(|_| "授权令牌签名解码失败".to_owned())?;
    if sig_bytes.len() != 64 {
        return Err("授权令牌签名长度无效".into());
    }
    UnparsedPublicKey::new(&ED25519, &raw_pub)
        .verify(payload_b64.as_bytes(), &sig_bytes)
        .map_err(|_| "授权令牌 Ed25519 签名校验失败".to_owned())?;
    let payload_bytes = BASE64URL
        .decode(payload_b64)
        .map_err(|_| "授权令牌载荷解码失败".to_owned())?;
    serde_json::from_slice::<LicensePayload>(&payload_bytes)
        .map_err(|_| "授权令牌载荷 JSON 解析失败".to_owned())
}

pub fn evaluate_token(token: &str, public_key_pem: &str, source: &str, current_unix: i64) -> LicenseStatus {
    match verify_ops1_token(token, public_key_pem) {
        Ok(payload) => {
            let mut active = true;
            let mut in_grace = false;
            let status = if payload.expires_at > 0 && current_unix > payload.expires_at {
                if payload.grace_until > 0 && current_unix <= payload.grace_until {
                    in_grace = true;
                    "grace".to_owned()
                } else {
                    active = false;
                    "expired".to_owned()
                }
            } else {
                "active".to_owned()
            };
            let resolved_source = if !source.trim().is_empty() {
                source.trim().to_owned()
            } else if payload.offline {
                "offline".to_owned()
            } else {
                "cloud".to_owned()
            };
            LicenseStatus {
                active,
                source: resolved_source,
                status,
                id: Some(payload.id),
                subject: Some(payload.subject),
                plan: Some(payload.plan),
                entitlements: payload.entitlements,
                max_servers: payload.max_servers,
                max_devices: payload.max_devices,
                offline: payload.offline,
                issued_at: payload.issued_at,
                expires_at: payload.expires_at,
                grace_until: payload.grace_until,
                in_grace,
                error: None,
            }
        }
        Err(err) => LicenseStatus {
            active: false,
            source: source.to_owned(),
            status: "invalid".to_owned(),
            id: None,
            subject: None,
            plan: None,
            entitlements: Vec::new(),
            max_servers: 0,
            max_devices: 0,
            offline: false,
            issued_at: 0,
            expires_at: 0,
            grace_until: 0,
            in_grace: false,
            error: Some(err),
        },
    }
}

pub struct LicenseManager {
    path: PathBuf,
    stored: RwLock<Option<StoredLicense>>,
}

impl LicenseManager {
    pub fn load(data_dir: &Path) -> Self {
        let path = data_dir.join("license_state.json");
        let stored = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<StoredLicense>(&bytes).ok());
        Self {
            path,
            stored: RwLock::new(stored),
        }
    }

    pub fn stored(&self) -> Option<StoredLicense> {
        self.stored.read().ok().and_then(|g| g.clone())
    }

    pub fn status(&self) -> LicenseStatus {
        let Some(item) = self.stored() else {
            return LicenseStatus::none();
        };
        evaluate_token(&item.token, &item.public_key, &item.source, now_unix())
    }

    /// 验签并持久化授权令牌；若公钥未传则尝试复用上次保存的公钥。
    pub fn sync_token(
        &self,
        token: &str,
        public_key: Option<&str>,
        source: Option<&str>,
    ) -> Result<(StoredLicense, LicenseStatus), String> {
        let existing_key = self
            .stored()
            .map(|s| s.public_key)
            .unwrap_or_default();
        let pub_pem = public_key
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or(existing_key);
        if pub_pem.is_empty() {
            return Err("请提供用于验签的 Ed25519 公钥".into());
        }
        let now = now_unix();
        let src = source.unwrap_or("").trim();
        let status = evaluate_token(token, &pub_pem, src, now);
        if status.status == "invalid" {
            return Err(status.error.unwrap_or_else(|| "授权令牌校验失败".into()));
        }
        if !status.active {
            return Err("授权令牌已过期且超出离线宽限期".into());
        }
        let next = StoredLicense {
            token: token.trim().to_owned(),
            public_key: pub_pem,
            source: status.source.clone(),
            updated_at: now,
        };
        let encoded = serde_json::to_vec_pretty(&next)
            .map_err(|_| "编码授权状态失败".to_owned())?;
        let tmp = self.path.with_extension("tmp");
        std::fs::write(&tmp, encoded)
            .and_then(|_| std::fs::rename(&tmp, &self.path))
            .map_err(|_| "保存本机授权文件失败".to_owned())?;
        if let Ok(mut guard) = self.stored.write() {
            *guard = Some(next.clone());
        }
        Ok((next, status))
    }

    pub fn clear(&self) -> Result<(), String> {
        if self.path.exists() {
            std::fs::remove_file(&self.path).map_err(|_| "清除本机授权文件失败".to_owned())?;
        }
        if let Ok(mut guard) = self.stored.write() {
            *guard = None;
        }
        Ok(())
    }

    /// 将当前已保存的授权令牌推送给本机 Go Sidecar 引擎，使离线及本机直连加速模式同步生效。
    pub async fn push_to_local_engine(
        &self,
        client: &reqwest::Client,
        local_origin: &str,
        local_token: &str,
    ) {
        let url = format!("{}/api/license/activate", local_origin.trim_end_matches('/'));
        if let Some(item) = self.stored() {
            let _ = client
                .post(&url)
                .header("X-AutoShip-Local-Token", local_token)
                .header("X-AutoShip-Request", "1")
                .json(&serde_json::json!({
                    "token": item.token,
                    "publicKey": item.public_key,
                    "source": item.source,
                }))
                .send()
                .await;
        }
    }

    pub async fn clear_local_engine(
        &self,
        client: &reqwest::Client,
        local_origin: &str,
        local_token: &str,
    ) {
        let url = format!("{}/api/license/activate", local_origin.trim_end_matches('/'));
        let _ = client
            .delete(&url)
            .header("X-AutoShip-Local-Token", local_token)
            .header("X-AutoShip-Request", "1")
            .send()
            .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::{
        rand::SystemRandom,
        signature::{Ed25519KeyPair, KeyPair},
    };

    fn make_spki_pem(raw_pub: &[u8]) -> String {
        // 标准 Ed25519 SubjectPublicKeyInfo DER 前缀（12 字节）
        let mut der = vec![0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00];
        der.extend_from_slice(raw_pub);
        format!(
            "-----BEGIN PUBLIC KEY-----\n{}\n-----END PUBLIC KEY-----",
            BASE64.encode(der)
        )
    }

    fn sign_test_token(kp: &Ed25519KeyPair, payload: &LicensePayload) -> String {
        let raw = serde_json::to_vec(payload).unwrap();
        let encoded = BASE64URL.encode(raw);
        let sig = kp.sign(encoded.as_bytes());
        format!("{}{}.{}", LICENSE_PREFIX, encoded, BASE64URL.encode(sig.as_ref()))
    }

    #[test]
    fn verify_active_grace_expired_and_tampered_tokens() {
        let rng = SystemRandom::new();
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
        let kp = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap();
        let pem = make_spki_pem(kp.public_key().as_ref());

        let payload = LicensePayload {
            id: "lic-test-1".into(),
            subject: "测试客户".into(),
            user_id: "u1".into(),
            plan: "pro".into(),
            entitlements: vec!["core.release".into(), "db.workspace".into()],
            max_servers: 100,
            max_devices: 5,
            offline: false,
            issued_at: 1000,
            expires_at: 2000,
            grace_until: 3000,
        };
        let token = sign_test_token(&kp, &payload);

        // 正常有效期内
        let active = evaluate_token(&token, &pem, "cloud", 1500);
        assert!(active.active);
        assert_eq!(active.status, "active");
        assert_eq!(active.plan.as_deref(), Some("pro"));

        // 离线宽限期内
        let grace = evaluate_token(&token, &pem, "cloud", 2500);
        assert!(grace.active);
        assert!(grace.in_grace);
        assert_eq!(grace.status, "grace");

        // 超出宽限期后失效
        let expired = evaluate_token(&token, &pem, "cloud", 3500);
        assert!(!expired.active);
        assert_eq!(expired.status, "expired");

        // 篡改令牌后验签失败
        let tampered = format!("{}X", token);
        let invalid = evaluate_token(&tampered, &pem, "cloud", 1500);
        assert!(!invalid.active);
        assert_eq!(invalid.status, "invalid");
    }
}
