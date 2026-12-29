// 作者：Lethe；创建日期：2026-12-18。
// 桌面端 Ed25519 商业授权令牌校验、本地持久化、离线宽限期判断与本机 Sidecar 引擎同步。
use base64::{
    engine::general_purpose::{STANDARD as BASE64, URL_SAFE_NO_PAD as BASE64URL},
    Engine as _,
};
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
    const PREFIX: [u8; 12] = [
        0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
    ];
    if spki.len() != 44 || !spki.starts_with(&PREFIX) {
        return Err("Ed25519 公钥格式无效".into());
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

pub fn evaluate_token(
    token: &str,
    public_key_pem: &str,
    source: &str,
    current_unix: i64,
) -> LicenseStatus {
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
    issuer_path: PathBuf,
    stored: RwLock<(Option<StoredLicense>, Option<StoredLicense>)>,
}

impl LicenseManager {
    pub fn load(data_dir: &Path) -> Self {
        let path = data_dir.join("license_state.json");
        let legacy: Option<StoredLicense> = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<StoredLicense>(&bytes).ok());
        let read_slot = |name: &str| {
            std::fs::read(data_dir.join(name))
                .ok()
                .and_then(|bytes| serde_json::from_slice::<StoredLicense>(&bytes).ok())
        };
        let mut cloud = read_slot("cloud_license_state.json");
        let mut offline = read_slot("offline_license_state.json");
        if let Some(old) = legacy {
            // 老文件只迁移数据，仍须通过独立可信公钥复验，不能从老令牌建立信任。
            if verify_ops1_token(&old.token, &old.public_key).is_ok_and(|p| p.offline) {
                if offline.is_none() {
                    offline = Some(old);
                }
            } else if cloud.is_none() {
                cloud = Some(old);
            }
        }
        Self {
            path,
            issuer_path: data_dir.join("license-issuer.pem"),
            stored: RwLock::new((cloud, offline)),
        }
    }

    /// 可信公钥仅来自编译期配置或 Rust 网关通过发行方 HTTPS 获取的独立文件。
    pub fn trusted_key(&self) -> Result<String, String> {
        if let Some(pem) = option_env!("OPSDECK_LICENSE_PUBLIC_KEY") {
            extract_ed25519_raw_public_key(pem)?;
            return Ok(pem.to_owned());
        }
        let pem = std::fs::read_to_string(&self.issuer_path)
            .map_err(|_| "尚未建立发行方信任，请先联网同步一次授权".to_owned())?;
        extract_ed25519_raw_public_key(&pem)?;
        Ok(pem)
    }

    /// 只能由固定发行方 HTTPS 响应调用，严禁将网页传入的公钥交给此方法。
    pub fn trust_issuer_key(&self, pem: &str) -> Result<(), String> {
        let raw = extract_ed25519_raw_public_key(pem)?;
        if let Some(pinned) = option_env!("OPSDECK_LICENSE_PUBLIC_KEY") {
            if raw != extract_ed25519_raw_public_key(pinned)? {
                return Err("发行方公钥与内置公钥不一致".into());
            }
        }
        let _guard = self
            .stored
            .write()
            .map_err(|_| "授权状态暂不可用".to_owned())?;
        let tmp = self.issuer_path.with_extension("tmp");
        std::fs::write(&tmp, pem)
            .and_then(|_| std::fs::rename(tmp, &self.issuer_path))
            .map_err(|_| "保存可信发行方公钥失败".into())
    }

    fn evaluate_stored(&self, item: &StoredLicense) -> LicenseStatus {
        match self.trusted_key() {
            Ok(key) => evaluate_token(&item.token, &key, &item.source, now_unix()),
            Err(err) => LicenseStatus {
                status: "invalid".into(),
                error: Some(err),
                ..LicenseStatus::none()
            },
        }
    }

    pub fn stored(&self) -> Option<StoredLicense> {
        let guard = self.stored.read().ok()?;
        // 有效企业离线授权优先；云端刷新只更新自己的槽位。
        guard
            .1
            .as_ref()
            .filter(|item| self.evaluate_stored(item).active)
            .cloned()
            .or_else(|| guard.0.clone())
            .or_else(|| guard.1.clone())
    }

    pub fn status(&self) -> LicenseStatus {
        let Some(item) = self.stored() else {
            return LicenseStatus::none();
        };
        self.evaluate_stored(&item)
    }

    /// 使用可信公钥验签并分开保存云端与离线授权，传入公钥仅用于一致性检查。
    pub fn sync_token(
        &self,
        token: &str,
        public_key: Option<&str>,
        source: Option<&str>,
    ) -> Result<(StoredLicense, LicenseStatus), String> {
        let pub_pem = self.trusted_key()?;
        self.trust_issuer_key(&pub_pem)?;
        if let Some(provided) = public_key.filter(|s| !s.trim().is_empty()) {
            if extract_ed25519_raw_public_key(provided)?
                != extract_ed25519_raw_public_key(&pub_pem)?
            {
                return Err("授权公钥不属于可信发行方".into());
            }
        }
        let now = now_unix();
        let payload = verify_ops1_token(token, &pub_pem)?;
        let src = if payload.offline { "offline" } else { "cloud" };
        if source.is_some_and(|s| !s.is_empty() && s != src) {
            return Err("授权类型与签名载荷不一致".into());
        }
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
        let encoded =
            serde_json::to_vec_pretty(&next).map_err(|_| "编码授权状态失败".to_owned())?;
        let path = self.path.with_file_name(if payload.offline {
            "offline_license_state.json"
        } else {
            "cloud_license_state.json"
        });
        let tmp = path.with_extension("tmp");
        let mut guard = self
            .stored
            .write()
            .map_err(|_| "授权状态暂不可用".to_owned())?;
        std::fs::write(&tmp, encoded)
            .and_then(|_| std::fs::rename(&tmp, &path))
            .map_err(|_| "保存本机授权文件失败".to_owned())?;
        if payload.offline {
            guard.1 = Some(next);
        } else {
            guard.0 = Some(next);
        }
        drop(guard);
        let effective = self.stored().ok_or("授权状态暂不可用")?;
        Ok((effective, self.status()))
    }

    pub fn clear(&self) -> Result<(), String> {
        let mut guard = self
            .stored
            .write()
            .map_err(|_| "授权状态暂不可用".to_owned())?;
        for path in [
            self.path.clone(),
            self.path.with_file_name("cloud_license_state.json"),
            self.path.with_file_name("offline_license_state.json"),
        ] {
            if path.exists() {
                std::fs::remove_file(path).map_err(|_| "清除本机授权文件失败".to_owned())?;
            }
        }
        *guard = (None, None);
        Ok(())
    }

    /// 退出账号只清理云端授权，保留企业离线激活状态。
    pub fn clear_cloud(&self) -> Result<(), String> {
        let mut guard = self
            .stored
            .write()
            .map_err(|_| "授权状态暂不可用".to_owned())?;
        let path = self.path.with_file_name("cloud_license_state.json");
        // 旧离线存档尚未写入独立槽时，先落盘，避免删除旧文件后重启丢失授权。
        let offline_path = self.path.with_file_name("offline_license_state.json");
        if !offline_path.exists() {
            if let Some(offline) = guard.1.as_ref() {
                let encoded = serde_json::to_vec_pretty(offline)
                    .map_err(|_| "编码离线授权失败".to_owned())?;
                let tmp = offline_path.with_extension("tmp");
                std::fs::write(&tmp, encoded)
                    .and_then(|_| std::fs::rename(tmp, &offline_path))
                    .map_err(|_| "迁移离线授权失败".to_owned())?;
            }
        }
        if path.exists() {
            std::fs::remove_file(path).map_err(|_| "清除云端授权失败".to_owned())?;
        }
        if self.path.exists() {
            std::fs::remove_file(&self.path).map_err(|_| "清除旧授权文件失败".to_owned())?;
        }
        guard.0 = None;
        Ok(())
    }

    pub fn require_entitlement(&self, entitlement: &str) -> Result<(), String> {
        let status = self.status();
        if status.active && status.entitlements.iter().any(|e| e == entitlement) {
            Ok(())
        } else {
            Err("当前授权未包含官方插件权益，请升级套餐或导入有效企业授权".into())
        }
    }

    /// 将当前已保存的授权令牌推送给本机 Go Sidecar 引擎，使离线及本机直连加速模式同步生效。
    pub async fn push_to_local_engine(
        &self,
        client: &reqwest::Client,
        local_origin: &str,
        local_token: &str,
    ) -> Result<(), String> {
        let url = format!(
            "{}/api/license/activate",
            local_origin.trim_end_matches('/')
        );
        if let Some(item) = self.stored() {
            let response = client
                .post(&url)
                .timeout(std::time::Duration::from_secs(10))
                .header("X-AutoShip-Local-Token", local_token)
                .header("X-AutoShip-Request", "1")
                .json(&serde_json::json!({
                    "token": item.token,
                    "publicKey": item.public_key,
                    "source": item.source,
                }))
                .send()
                .await
                .map_err(|_| "同步本机引擎授权失败".to_owned())?;
            if !response.status().is_success() {
                return Err("本机引擎拒绝授权，请检查可信公钥配置".into());
            }
        }
        Ok(())
    }

    pub async fn clear_local_engine(
        &self,
        client: &reqwest::Client,
        local_origin: &str,
        local_token: &str,
    ) {
        let url = format!(
            "{}/api/license/activate",
            local_origin.trim_end_matches('/')
        );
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
        let mut der = vec![
            0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
        ];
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
        format!(
            "{}{}.{}",
            LICENSE_PREFIX,
            encoded,
            BASE64URL.encode(sig.as_ref())
        )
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
