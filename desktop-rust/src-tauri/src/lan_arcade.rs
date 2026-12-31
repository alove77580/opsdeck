// 作者：Lethe；创建日期：2026-12-30。
// 摸鱼局域网原生联机引擎：零 WebView 后台 UDP 自动发现、HTTP 信令与房间 WebSocket 转发。
// 注意：所有局域网 HTTP 请求均显式禁用代理（.no_proxy()），避免本机系统代理劫持内网地址。
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        ConnectInfo, DefaultBodyLimit, Query, State,
    },
    http::StatusCode,
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use ring::digest::{digest, SHA256};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    fmt::Write as _,
    fs,
    net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket as StdUdpSocket},
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;
use tokio::{
    net::{TcpListener, UdpSocket},
    sync::{broadcast, mpsc, oneshot, watch, Mutex},
    task::JoinHandle,
};
use tokio_tungstenite::tungstenite::Message as WsClientMessage;
use uuid::Uuid;

pub const DISCOVERY_PORT: u16 = 43990;
pub const SIGNAL_PORT: u16 = 43991;
const DISCOVERY_MAGIC: &str = "OPSD_LAN_ARCADE";
const DISCOVERY_VER: u32 = 1;
const MAX_UDP_PACKET_BYTES: usize = 4096;
const MAX_HTTP_BODY_BYTES: usize = 64 * 1024;
const MAX_WS_MESSAGE_BYTES: usize = 256 * 1024;
const PEER_STALE_MS: u64 = 10_000;
const ANNOUNCE_INTERVAL_SECS: u64 = 3;
const INVITE_TIMEOUT_MS: u64 = 30_000;
const DISCONNECT_GRACE_SECS: u64 = 20 * 60;
const MATCH_RECONNECT_TTL_MS: u64 = DISCONNECT_GRACE_SECS * 1000;
const HIGH_FREQ_MIN_INTERVAL: Duration = Duration::from_millis(25);
const WS_OUTBOX_CAPACITY: usize = 128;
const HTTP_RATE_LIMIT_MAX_PER_SEC: u32 = 30;
const HTTP_RATE_LIMIT_WINDOW: Duration = Duration::from_secs(1);
const RECONNECT_BACKOFF_MS: &[u64] = &[500, 1000, 2000, 3000];
const MAX_ACTION_LOG_LEN: usize = 20_000;
const MAX_ACTION_LOG_BYTES: usize = 4 * 1024 * 1024;
const MAX_SAVED_MATCHES: usize = 30;
const DISK_FLUSH_THROTTLE_MS: u64 = 300;

const PROFILE_FILE_NAME: &str = "lan-arcade-profile.json";
const MATCHES_DIR_NAME: &str = "lan-arcade-matches";
const LEDGER_FILE_NAME: &str = "lan-arcade-ledger.json";
const BLOCKLIST_FILE_NAME: &str = "lan-arcade-blocklist.json";
const NICK_HASH_SALT: &str = "opsdeck_arcade_nick_v1:";
const DEBT_LIMIT: i64 = -2000;
const MAX_LOAN_AMOUNT: i64 = 2000;
const MAX_BALANCE: i64 = 1_000_000_000;
const MAX_LOANS: usize = 60;
const MS_PER_DAY: u64 = 86_400_000;

const BLOCKED_NICK_HASHES: &[&str] = &[
    "8345c4d71c2e1f2d780463e8d1360365660d47fe56049748883d70bdf151a27b",
    "adad0a9d7a09b606492c820a1b4664dad9aef988109f82d90f4bb9081a5a5052",
    "7bf17f1d78c35e14485d617dc61215f7979f619b56ca920d63beec4fc3659782",
    "1cbd7729c63f824e2f74311916a24b535ca37db271ef182c31eb84ef9c95ed29",
    "40469719e8b001fc3b2f1ed60c14305ab540e3f43288df0ac59b662c546f9c3f",
    "ac6d8f619536d74bb3e47f214c12b05a9ce7eba0e729dba78a3e0310c64e8dfe",
    "54e1ececeb6dd192f6b505f0d2d0d9fd84575c0a6437d69349a5aa9a31b2215a",
    "7731906ae716b85f08f51911d3dabdcdb393dbf6a8264d7bba50682a24e6adf8",
    "c5d501a6ed48645f13c3fb5edd74b42b76b88e579680bc3a31ae40e84a403b30",
    "9d2187d39fe497c8bdc5d00df2a719a053dc9ceb96eca00f13b326e7dd4a1b10",
    "78dc1e1f96016d740c62b2d40438182f5bd2f4efeb0f3811b1480d4b95df76cc",
    "5106c4cd2e50c2f75a1d6f72aaa67e600f1f937c1ed69a804d7b18546331de0d",
    "4f18ed7a5ccd188f13157b47b9b622a89dcecdf0e94f749f707a85ad519d7dfa",
    "3608f17786fec24503cfa3300b8f2e2213eb9cb75443911ccee9c1cd3566ef5b",
    "8772f0db34411e9f47cf2207a20dfcb0a2f275675df7c1171ebfb38dcd50d05a",
    "e48c04c903308dfadccfda4a8f5c649a69de270b75f01ab5b16db1cfe0e733e3",
    "e878ffac6f293be066f59da765465ae46ac72d95dc222e84c346239aa9ac7b38",
    "d25444c2ef352505bbaac7685ab263bfd086c3dbdf7e87a6895bad0b1c460ec7",
    "d7e90f4ca82e80bd65d9912283ded36a70ec6308d9048427b58e6b9eaec77cd1",
];

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoanRecord {
    pub loan_id: String,
    pub borrower_peer_id: String,
    pub borrower_name: String,
    pub lender_peer_id: String,
    pub lender_name: String,
    pub principal: i64,
    pub interest_rate: u8,
    pub total_due: i64,
    pub remaining: i64,
    pub repay_mode: String,
    #[serde(default)]
    pub repay_days: Option<u32>,
    #[serde(default)]
    pub repay_rounds: Option<u32>,
    #[serde(default)]
    pub rounds_elapsed: u32,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub last_completed_match: String,
    #[serde(default, skip_serializing_if = "is_zero_i64")]
    pub paid_total: i64,
    pub created_at: u64,
    #[serde(default)]
    pub repay_due_at: Option<u64>,
    pub status: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub pending_sync: bool,
    pub updated_at: u64,
    // 独立随机凭据和幂等记录随借款持久化；空字段兼容旧账本校验和。
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub auth_token: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub received_operations: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pending_operations: Vec<Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EconomyLedgerFile {
    balance: i64,
    #[serde(default)]
    loans: Vec<LoanRecord>,
    #[serde(default)]
    checksum: String,
    #[serde(default)]
    updated_at: u64,
}

impl Default for EconomyLedgerFile {
    fn default() -> Self {
        Self {
            balance: 0,
            loans: Vec::new(),
            checksum: String::new(),
            updated_at: 0,
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoanRequestPayload {
    #[serde(default)]
    auth_token: String,
    loan_id: String,
    borrower_peer_id: String,
    #[serde(default)]
    borrower_name: String,
    amount: i64,
    #[serde(default)]
    note: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoanDecisionPayload {
    operation_id: String,
    #[serde(default)]
    auth_token: String,
    loan_id: String,
    #[serde(default)]
    lender_peer_id: Option<String>,
    decision: String,
    #[serde(default)]
    amount: Option<i64>,
    #[serde(default)]
    repay_mode: Option<String>,
    #[serde(default)]
    repay_days: Option<u32>,
    #[serde(default)]
    repay_rounds: Option<u32>,
    #[serde(default)]
    interest_rate: Option<u8>,
    #[serde(default)]
    repay_due_at: Option<u64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoanRepayPayload {
    operation_id: String,
    #[serde(default)]
    auth_token: String,
    loan_id: String,
    #[serde(default)]
    paid_total: Option<i64>,
    #[serde(default)]
    rounds_elapsed: Option<u32>,
    #[serde(default)]
    sender_peer_id: Option<String>,
    #[serde(default)]
    action: Option<String>,
    #[serde(default)]
    extra_days: Option<u32>,
    #[serde(default)]
    repay_days: Option<u32>,
    #[serde(default)]
    extra_rounds: Option<u32>,
    #[serde(default)]
    repay_due_at: Option<u64>,
    #[serde(default)]
    repay_rounds: Option<u32>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoanSyncPayload {
    loan_id: String,
    #[serde(default)]
    auth_token: String,
    peer_id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedProfile {
    peer_id: String,
    nickname: String,
    #[serde(default)]
    muted: bool,
    #[serde(default)]
    firewall_hint_dismissed: bool,
    #[serde(default = "default_true")]
    background_enabled: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerInfo {
    pub peer_id: String,
    pub nickname: String,
    pub device_name: String,
    pub ip: String,
    pub signal_port: u16,
    pub status: String,
    pub game_key: String,
    pub room_id: String,
    pub last_seen_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manual: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomMember {
    pub peer_id: String,
    pub nickname: String,
    pub device_name: String,
    pub seat: u8,
    pub role: String,
    pub connected: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_ai: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ready: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutgoingInvite {
    pub invite_id: String,
    pub peer_id: String,
    pub peer_name: String,
    pub device_name: String,
    #[serde(default, skip_serializing)]
    pub peer_ip: Option<String>,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub created_at: u64,
    pub expires_at: u64,
}

/// 观战成员信息（严格只读，不占对局座位）。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomSpectator {
    pub peer_id: String,
    pub nickname: String,
    pub device_name: String,
    pub connected: bool,
    #[serde(default)]
    pub joined_at: u64,
}

/// 玩家或房主闪退/断线后 20 分钟重连等待状态。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReconnectWaitState {
    pub disconnected_peer_ids: Vec<String>,
    pub disconnected_names: Vec<String>,
    pub expires_at: u64,
}

/// 房主权威全员伪装控制状态；由房主 Rust 进程按局维护单调递增序号，避免 WebView 重载丢失或乱序回退。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BossControlState {
    pub round_id: u64,
    pub control_seq: u64,
    pub paused: bool,
    pub ts: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomSnapshot {
    pub room_id: String,
    pub room_code: String,
    pub room_token: String,
    pub game_key: String,
    pub game_title: String,
    pub max_players: u8,
    pub host_peer_id: String,
    pub host_ip: String,
    pub host_port: u16,
    pub my_role: String,
    pub my_seat: u8,
    pub phase: String,
    #[serde(default)]
    pub round_id: u64,
    pub fill_with_ai: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub boss_control: Option<BossControlState>,
    #[serde(default)]
    pub spectators: Vec<RoomSpectator>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paused_for_reconnect: Option<ReconnectWaitState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_spectate: Option<bool>,
    pub members: Vec<RoomMember>,
    pub invites: Vec<OutgoingInvite>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IncomingInvite {
    pub invite_id: String,
    pub room_id: String,
    pub room_code: String,
    pub game_key: String,
    pub game_title: String,
    pub max_players: u8,
    pub current_players: u8,
    pub host_peer_id: String,
    pub host_name: String,
    pub host_device: String,
    pub host_ip: String,
    pub host_port: u16,
    pub expires_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub theme: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub muted: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingJoin {
    pub room_id: String,
    pub room_code: String,
    pub room_token: String,
    pub game_key: String,
    pub game_title: String,
    pub max_players: u8,
    pub host_peer_id: String,
    pub host_name: String,
    pub host_device: String,
    pub host_ip: String,
    pub host_port: u16,
    pub seat: u8,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiscoveryPacket {
    magic: String,
    ver: u32,
    kind: String, // "announce" | "bye"
    peer_id: String,
    #[serde(default)]
    nickname: String,
    #[serde(default)]
    device_name: String,
    #[serde(default)]
    signal_port: u16,
    #[serde(default)]
    status: String,
    #[serde(default)]
    game_key: String,
    #[serde(default)]
    room_id: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InviteRequestPayload {
    invite_id: String,
    room_id: String,
    #[serde(default)]
    room_code: String,
    #[serde(default)]
    game_key: String,
    #[serde(default)]
    game_title: String,
    #[serde(default = "default_max_players")]
    max_players: u8,
    #[serde(default)]
    current_players: u8,
    host_peer_id: String,
    #[serde(default)]
    host_name: String,
    #[serde(default)]
    host_device: String,
    host_port: u16,
    #[serde(default)]
    expires_at: u64,
}

fn default_max_players() -> u8 {
    2
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InviteReplyPayload {
    invite_id: String,
    room_id: String,
    peer_id: String,
    #[serde(default)]
    nickname: String,
    #[serde(default)]
    device_name: String,
    decision: String, // "accept" | "decline" | "dnd"
    #[serde(default)]
    reason: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InviteCancelPayload {
    invite_id: String,
    #[serde(default)]
    room_id: String,
    #[serde(default)]
    reason: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpectateRequestPayload {
    peer_id: String,
    #[serde(default)]
    nickname: String,
    #[serde(default)]
    device_name: String,
    #[serde(default)]
    room_id: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpectateLeavePayload {
    room_id: String,
    peer_id: String,
    token: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RoomWsQuery {
    room_id: String,
    token: String,
    peer_id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    device: String,
    #[serde(default)]
    round_id: u64,
    #[serde(default)]
    last_seq: u64,
    #[serde(default)]
    role: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MemberAuth {
    token: String,
    bound_ip: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoggedGameAction {
    round_id: u64,
    seq: u64,
    msg_json: String,
    #[serde(default)]
    byte_len: usize,
}

/// 磁盘持久化对局记录（用于闪退后 20 分钟重连恢复与历史战局记录查看）。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedMatchRecord {
    room_id: String,
    room_code: String,
    room_token: String,
    game_key: String,
    game_title: String,
    max_players: u8,
    fill_with_ai: bool,
    host_peer_id: String,
    host_ip: String,
    host_port: u16,
    my_role: String,
    my_seat: u8,
    round_id: u64,
    phase: String, // "playing" | "waiting_reconnect" | "completed" | "aborted"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    status_reason: Option<String>,
    started_at: u64,
    updated_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ended_at: Option<u64>,
    reconnect_expires_at: u64,
    members: Vec<RoomMember>,
    #[serde(default)]
    member_auth_backup: HashMap<String, MemberAuth>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    boss_control: Option<BossControlState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    init_data: Option<Value>,
    #[serde(default)]
    action_log: Vec<LoggedGameAction>,
    #[serde(default)]
    action_log_truncated: bool,
    #[serde(default)]
    next_action_seq: u64,
    #[serde(default)]
    last_received_seq: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchRecordSummary {
    pub room_id: String,
    pub room_code: String,
    pub game_key: String,
    pub game_title: String,
    pub my_role: String,
    pub my_seat: u8,
    pub host_peer_id: String,
    pub round_id: u64,
    pub phase: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_reason: Option<String>,
    pub started_at: u64,
    pub updated_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<u64>,
    pub reconnect_expires_at: u64,
    pub recoverable: bool,
    pub action_count: usize,
    pub player_names: Vec<String>,
}

struct RoomState {
    snapshot: RoomSnapshot,
    // 房主维护每位在线成员的 WS 下行通道、即时断线信号与连接代际，用于拥堵强断与 20 分钟断线宽限精准判定。
    member_senders: HashMap<String, mpsc::Sender<String>>,
    member_disconnect: HashMap<String, oneshot::Sender<()>>,
    member_conn_gen: HashMap<String, u64>,
    // 房主为每位已获准入座的真人访客颁发独立 WS 凭证并绑定来源 IP，严禁远端冒用房主或其他成员。
    member_auth: HashMap<String, MemberAuth>,
    // 观战者独立只读通道与来源 IP 绑定凭证，严禁观战者发言操控对局。
    spectator_senders: HashMap<String, mpsc::Sender<String>>,
    spectator_disconnect: HashMap<String, oneshot::Sender<()>>,
    spectator_conn_gen: HashMap<String, u64>,
    spectator_auth: HashMap<String, MemberAuth>,
    // 记录每个离线真人玩家的 20 分钟重连截止时间戳（毫秒）。
    member_disconnect_deadlines: HashMap<String, u64>,
    // 记录待决邀请对应的目标 IP 与端口，方便取消或解散房间时通知对方关窗。
    invite_targets: HashMap<String, (String, u16)>,
    // 当前局号、初始化数据与有界动作重放日志，用于断线跨局恢复或不可恢复时安全中止。
    round_id: u64,
    active_init_data: Option<Value>,
    active_start_ts: Option<u64>,
    next_action_seq: u64,
    last_received_seq: u64,
    action_log: VecDeque<LoggedGameAction>,
    action_log_bytes: usize,
    action_log_truncated: bool,
    force_full_resync: bool,
    match_started_at: u64,
    last_disk_flush_ms: u64,
    // 访客端 / 观战端 WS 客户端上行发送通道与后台任务句柄。
    guest_tx: Option<mpsc::Sender<String>>,
    guest_task: Option<JoinHandle<()>>,
    next_conn_gen: u64,
}

impl RoomState {
    fn new_host(snapshot: RoomSnapshot) -> Self {
        let round_id = snapshot.round_id;
        Self {
            snapshot,
            member_senders: HashMap::new(),
            member_disconnect: HashMap::new(),
            member_conn_gen: HashMap::new(),
            member_auth: HashMap::new(),
            spectator_senders: HashMap::new(),
            spectator_disconnect: HashMap::new(),
            spectator_conn_gen: HashMap::new(),
            spectator_auth: HashMap::new(),
            member_disconnect_deadlines: HashMap::new(),
            invite_targets: HashMap::new(),
            round_id,
            active_init_data: None,
            active_start_ts: None,
            next_action_seq: 1,
            last_received_seq: 0,
            action_log: VecDeque::new(),
            action_log_bytes: 0,
            action_log_truncated: false,
            force_full_resync: false,
            match_started_at: 0,
            last_disk_flush_ms: 0,
            guest_tx: None,
            guest_task: None,
            next_conn_gen: 1,
        }
    }

    fn new_guest(snapshot: RoomSnapshot) -> Self {
        let round_id = snapshot.round_id;
        Self {
            snapshot,
            member_senders: HashMap::new(),
            member_disconnect: HashMap::new(),
            member_conn_gen: HashMap::new(),
            member_auth: HashMap::new(),
            spectator_senders: HashMap::new(),
            spectator_disconnect: HashMap::new(),
            spectator_conn_gen: HashMap::new(),
            spectator_auth: HashMap::new(),
            member_disconnect_deadlines: HashMap::new(),
            invite_targets: HashMap::new(),
            round_id,
            active_init_data: None,
            active_start_ts: None,
            next_action_seq: 1,
            last_received_seq: 0,
            action_log: VecDeque::new(),
            action_log_bytes: 0,
            action_log_truncated: false,
            force_full_resync: false,
            match_started_at: 0,
            last_disk_flush_ms: 0,
            guest_tx: None,
            guest_task: None,
            next_conn_gen: 1,
        }
    }

    fn new_spectator(snapshot: RoomSnapshot) -> Self {
        Self::new_guest(snapshot)
    }

    fn recompute_reconnect_wait(&mut self) {
        if self.snapshot.phase != "playing" || self.snapshot.game_key == "lounge" {
            self.snapshot.paused_for_reconnect = None;
            return;
        }
        let mut ids = Vec::new();
        let mut names = Vec::new();
        let mut earliest: u64 = 0;
        for m in &self.snapshot.members {
            if m.is_ai.unwrap_or(false) || m.connected {
                continue;
            }
            ids.push(m.peer_id.clone());
            names.push(m.nickname.clone());
            if let Some(&dl) = self.member_disconnect_deadlines.get(&m.peer_id) {
                if earliest == 0 || dl < earliest {
                    earliest = dl;
                }
            }
        }
        if ids.is_empty() {
            self.snapshot.paused_for_reconnect = None;
        } else {
            let expires_at = if earliest > 0 {
                earliest
            } else {
                now_ms().saturating_add(MATCH_RECONNECT_TTL_MS)
            };
            self.snapshot.paused_for_reconnect = Some(ReconnectWaitState {
                disconnected_peer_ids: ids,
                disconnected_names: names,
                expires_at,
            });
        }
    }

    fn to_persisted_record(
        &self,
        phase_override: Option<&str>,
        status_reason: Option<String>,
        expires_at: u64,
        ended_at: Option<u64>,
        now: u64,
    ) -> PersistedMatchRecord {
        let phase = phase_override.unwrap_or_else(|| {
            if self.snapshot.paused_for_reconnect.is_some() {
                "waiting_reconnect"
            } else {
                &self.snapshot.phase
            }
        });
        let started_at = if self.match_started_at > 0 {
            self.match_started_at
        } else {
            self.active_start_ts.unwrap_or(now)
        };
        PersistedMatchRecord {
            room_id: self.snapshot.room_id.clone(),
            room_code: self.snapshot.room_code.clone(),
            room_token: self.snapshot.room_token.clone(),
            game_key: self.snapshot.game_key.clone(),
            game_title: self.snapshot.game_title.clone(),
            max_players: self.snapshot.max_players,
            fill_with_ai: self.snapshot.fill_with_ai,
            host_peer_id: self.snapshot.host_peer_id.clone(),
            host_ip: self.snapshot.host_ip.clone(),
            host_port: self.snapshot.host_port,
            my_role: self.snapshot.my_role.clone(),
            my_seat: self.snapshot.my_seat,
            round_id: self.round_id,
            phase: phase.to_owned(),
            status_reason,
            started_at,
            updated_at: now,
            ended_at,
            reconnect_expires_at: expires_at,
            members: self.snapshot.members.clone(),
            member_auth_backup: if self.snapshot.my_role == "host" {
                self.member_auth.clone()
            } else {
                HashMap::new()
            },
            boss_control: self.snapshot.boss_control.clone(),
            init_data: self.active_init_data.clone(),
            action_log: self.action_log.iter().cloned().collect(),
            action_log_truncated: self.action_log_truncated,
            next_action_seq: self.next_action_seq,
            last_received_seq: self.last_received_seq,
        }
    }

    fn reset_round_buffer(&mut self) {
        self.active_init_data = None;
        self.active_start_ts = None;
        self.next_action_seq = 1;
        self.last_received_seq = 0;
        self.action_log.clear();
        self.action_log_bytes = 0;
        self.action_log_truncated = false;
        self.force_full_resync = false;
        self.snapshot.boss_control = None;
    }

    // 生成本局下一条房主权威伪装控制基线（作者：Lethe）。
    fn next_boss_control(&mut self, paused: bool, ts: u64) -> BossControlState {
        let prev_seq = self
            .snapshot
            .boss_control
            .as_ref()
            .filter(|c| c.round_id == self.round_id)
            .map(|c| c.control_seq)
            .unwrap_or(0);
        let ctrl = BossControlState {
            round_id: self.round_id,
            control_seq: prev_seq.saturating_add(1),
            paused,
            ts,
        };
        self.snapshot.boss_control = Some(ctrl.clone());
        ctrl
    }

    fn record_action(&mut self, round_id: u64, seq: u64, msg_json: String) {
        let byte_len = msg_json.len();
        self.action_log_bytes = self.action_log_bytes.saturating_add(byte_len);
        self.action_log.push_back(LoggedGameAction {
            round_id,
            seq,
            msg_json,
            byte_len,
        });
        while self.action_log.len() > MAX_ACTION_LOG_LEN
            || self.action_log_bytes > MAX_ACTION_LOG_BYTES
        {
            if let Some(oldest) = self.action_log.pop_front() {
                self.action_log_bytes = self.action_log_bytes.saturating_sub(oldest.byte_len);
                self.action_log_truncated = true;
            } else {
                break;
            }
        }
    }

    fn can_replay_from(&self, last_seq: u64) -> bool {
        if last_seq >= self.next_action_seq {
            return false;
        }
        if last_seq == self.next_action_seq.saturating_sub(1) {
            return true;
        }
        if last_seq == 0 {
            return !self.action_log_truncated;
        }
        self.action_log
            .front()
            .map(|entry| entry.round_id == self.round_id && entry.seq <= last_seq + 1)
            .unwrap_or(false)
    }

    fn collect_replay_after(&self, last_seq: u64) -> Vec<String> {
        self.action_log
            .iter()
            .filter(|entry| entry.round_id == self.round_id && entry.seq > last_seq)
            .map(|entry| entry.msg_json.clone())
            .collect()
    }

    /// 全量恢复（配合 recovered game_start）时附加 replayed: true，确保访客重放不跳过自身历史动作。
    /// 作者：Lethe；创建日期：2026-12-30。
    fn collect_replay_after_replayed(&self, last_seq: u64) -> Vec<String> {
        self.action_log
            .iter()
            .filter(|entry| entry.round_id == self.round_id && entry.seq > last_seq)
            .filter_map(|entry| {
                let mut parsed: Value = serde_json::from_str(&entry.msg_json).ok()?;
                if let Some(obj) = parsed.as_object_mut() {
                    obj.insert("replayed".to_owned(), json!(true));
                }
                serde_json::to_string(&parsed).ok()
            })
            .collect()
    }

    fn build_game_start_for_peer(&self, peer_id: &str, recovered: bool) -> String {
        let viewer = viewer_room_snapshot(&self.snapshot, peer_id);
        let init_data = self.active_init_data.clone().unwrap_or(Value::Null);
        let ts = self.active_start_ts.unwrap_or_else(now_ms);
        json!({
            "type": "game_start",
            "roomId": viewer.room_id,
            "roundId": self.round_id,
            "recovered": recovered,
            "gameKey": viewer.game_key,
            "fillWithAi": viewer.fill_with_ai,
            "initData": init_data,
            "room": viewer,
            "ts": ts,
        })
        .to_string()
    }

    fn build_game_end_for_peer(&self, peer_id: &str, reason: &str, ts: u64) -> String {
        let viewer = viewer_room_snapshot(&self.snapshot, peer_id);
        json!({
            "type": "game_end",
            "roomId": viewer.room_id,
            "roundId": self.round_id,
            "reason": reason,
            "room": viewer,
            "ts": ts,
        })
        .to_string()
    }

    fn abort_unrecoverable_round(
        &mut self,
        reason: &str,
        ts: u64,
        exclude_peer: Option<&str>,
    ) -> (RoomSnapshot, Value) {
        self.snapshot.phase = "lobby".to_owned();
        self.snapshot.members.retain(|m| !m.is_ai.unwrap_or(false));
        self.reset_round_buffer();
        let snap = self.snapshot.clone();
        let end_payload = json!({
            "type": "game_end",
            "roomId": snap.room_id,
            "roundId": self.round_id,
            "reason": reason,
            "room": snap,
            "ts": ts,
        });
        for (pid, tx) in &self.member_senders {
            if exclude_peer == Some(pid.as_str()) {
                continue;
            }
            let _ = tx.try_send(self.build_game_end_for_peer(pid, reason, ts));
        }
        self.broadcast_room_state(exclude_peer);
        (snap, end_payload)
    }

    fn real_member_count(&self) -> usize {
        self.snapshot
            .members
            .iter()
            .filter(|m| !m.is_ai.unwrap_or(false))
            .count()
    }

    fn connected_real_count(&self) -> usize {
        self.snapshot
            .members
            .iter()
            .filter(|m| !m.is_ai.unwrap_or(false) && m.connected)
            .count()
    }

    fn find_free_seat(&self) -> Option<u8> {
        let taken: HashSet<u8> = self
            .snapshot
            .members
            .iter()
            .filter(|m| !m.is_ai.unwrap_or(false))
            .map(|m| m.seat)
            .collect();
        (1..self.snapshot.max_players).find(|s| !taken.contains(s))
    }

    fn broadcast_raw(&self, msg: &str, exclude_peer: Option<&str>) {
        for (pid, tx) in &self.member_senders {
            if exclude_peer == Some(pid.as_str()) {
                continue;
            }
            let _ = tx.try_send(msg.to_owned());
        }
        for (pid, tx) in &self.spectator_senders {
            if exclude_peer == Some(pid.as_str()) {
                continue;
            }
            let _ = tx.try_send(msg.to_owned());
        }
    }

    // 带拥堵反馈的广播：返回队列已满的成员 ID，供关键控制消息做异步可靠补发（作者：Lethe）。
    fn broadcast_raw_checked(&self, msg: &str, exclude_peer: Option<&str>) -> Vec<String> {
        let mut congested = Vec::new();
        for (pid, tx) in &self.member_senders {
            if exclude_peer == Some(pid.as_str()) {
                continue;
            }
            if let Err(mpsc::error::TrySendError::Full(_)) = tx.try_send(msg.to_owned()) {
                congested.push(pid.clone());
            }
        }
        for (pid, tx) in &self.spectator_senders {
            if exclude_peer == Some(pid.as_str()) {
                continue;
            }
            let _ = tx.try_send(msg.to_owned());
        }
        congested
    }

    fn broadcast_room_state(&self, exclude_peer: Option<&str>) {
        for (pid, tx) in &self.member_senders {
            if exclude_peer == Some(pid.as_str()) {
                continue;
            }
            let viewer = viewer_room_snapshot(&self.snapshot, pid);
            let msg = json!({ "type": "room_state", "room": viewer }).to_string();
            let _ = tx.try_send(msg);
        }
        for (pid, tx) in &self.spectator_senders {
            if exclude_peer == Some(pid.as_str()) {
                continue;
            }
            let viewer = spectator_room_snapshot(&self.snapshot);
            let msg = json!({ "type": "room_state", "room": viewer }).to_string();
            let _ = tx.try_send(msg);
        }
    }

    fn broadcast_game_start(&self, init_data: &Value, ts: u64) {
        for (pid, tx) in &self.member_senders {
            let viewer = viewer_room_snapshot(&self.snapshot, pid);
            let msg = json!({
                "type": "game_start",
                "roomId": viewer.room_id,
                "roundId": self.round_id,
                "gameKey": viewer.game_key,
                "fillWithAi": viewer.fill_with_ai,
                "initData": init_data,
                "room": viewer,
                "ts": ts,
            })
            .to_string();
            let _ = tx.try_send(msg);
        }
        for tx in self.spectator_senders.values() {
            let viewer = spectator_room_snapshot(&self.snapshot);
            let msg = json!({
                "type": "game_start",
                "roomId": viewer.room_id,
                "roundId": self.round_id,
                "spectator": true,
                "gameKey": viewer.game_key,
                "fillWithAi": viewer.fill_with_ai,
                "initData": init_data,
                "room": viewer,
                "ts": ts,
            })
            .to_string();
            let _ = tx.try_send(msg);
        }
    }

    fn broadcast_game_end(&self, reason: &str, ts: u64) {
        for (pid, tx) in &self.member_senders {
            let msg = self.build_game_end_for_peer(pid, reason, ts);
            let _ = tx.try_send(msg);
        }
        for tx in self.spectator_senders.values() {
            let viewer = spectator_room_snapshot(&self.snapshot);
            let msg = json!({
                "type": "game_end",
                "roomId": viewer.room_id,
                "roundId": self.round_id,
                "reason": reason,
                "room": viewer,
                "ts": ts,
            })
            .to_string();
            let _ = tx.try_send(msg);
        }
    }

    fn send_to_peer(&self, peer_id: &str, msg: &str) {
        if let Some(tx) = self.member_senders.get(peer_id) {
            let _ = tx.try_send(msg.to_owned());
        } else if let Some(tx) = self.spectator_senders.get(peer_id) {
            let _ = tx.try_send(msg.to_owned());
        }
    }

    fn abort_guest(&mut self) {
        self.guest_tx = None;
        if let Some(task) = self.guest_task.take() {
            task.abort();
        }
    }
}

struct RateLimiter {
    last_sent: HashMap<(String, String, Option<String>), Instant>,
}

impl RateLimiter {
    fn new() -> Self {
        Self {
            last_sent: HashMap::new(),
        }
    }

    fn allow(&mut self, sender_key: &str, action_type: &str, target_key: Option<String>) -> bool {
        if !matches!(action_type, "pvp_state" | "draw_stroke") {
            return true;
        }
        let now = Instant::now();
        let key = (sender_key.to_owned(), action_type.to_owned(), target_key);
        if let Some(prev) = self.last_sent.get(&key) {
            if now.duration_since(*prev) < HIGH_FREQ_MIN_INTERVAL {
                return false;
            }
        }
        if self.last_sent.len() > 256 {
            self.last_sent
                .retain(|_, ts| now.duration_since(*ts) < Duration::from_secs(10));
        }
        self.last_sent.insert(key, now);
        true
    }

    fn clear(&mut self) {
        self.last_sent.clear();
    }
}

struct HttpRateLimiter {
    windows: HashMap<IpAddr, (Instant, u32)>,
    last_cleanup: Instant,
}

impl HttpRateLimiter {
    fn new() -> Self {
        Self {
            windows: HashMap::new(),
            last_cleanup: Instant::now(),
        }
    }

    fn allow(&mut self, ip: IpAddr) -> bool {
        let ip = ip.to_canonical();
        let now = Instant::now();
        if self.windows.len() > 256
            || now.duration_since(self.last_cleanup) >= Duration::from_secs(30)
        {
            self.windows
                .retain(|_, (start, _)| now.duration_since(*start) < Duration::from_secs(10));
            self.last_cleanup = now;
        }
        let entry = self.windows.entry(ip).or_insert((now, 0));
        if now.duration_since(entry.0) >= HTTP_RATE_LIMIT_WINDOW {
            *entry = (now, 1);
            return true;
        }
        if entry.1 >= HTTP_RATE_LIMIT_MAX_PER_SEC {
            return false;
        }
        entry.1 += 1;
        true
    }

    fn clear(&mut self) {
        self.windows.clear();
        self.last_cleanup = Instant::now();
    }
}

struct EngineState {
    profile: PersistedProfile,
    ledger: EconomyLedgerFile,
    device_name: String,
    status: String, // "idle" | "in_game" | "dnd" | "stealth"
    game_key: String,
    theme: String,
    plugin_id: String,
    plugin_enabled: bool,
    running: bool,
    signal_port: u16,
    local_ips: Vec<Ipv4Addr>,
    peers: BTreeMap<String, PeerInfo>,
    room: Option<RoomState>,
    current_invite: Option<IncomingInvite>,
    pending_join: Option<PendingJoin>,
    rate_limiter: RateLimiter,
    shutdown_tx: Option<watch::Sender<bool>>,
    udp_sock: Option<Arc<UdpSocket>>,
    tasks: Vec<JoinHandle<()>>,
}

struct Inner {
    app: Option<tauri::AppHandle>,
    profile_path: PathBuf,
    matches_dir: PathBuf,
    ledger_path: PathBuf,
    extra_blocklist: Vec<String>,
    http_client: reqwest::Client,
    events: broadcast::Sender<Value>,
    state: Mutex<EngineState>,
    http_rate_limiter: Mutex<HttpRateLimiter>,
    // 串行化启停操作，避免并发切换开关引发端口抢占或重复发 bye。
    lifecycle_lock: Mutex<()>,
    loan_flush_lock: Mutex<()>,
}

#[derive(Clone)]
pub struct LanArcade(Arc<Inner>);

enum SpectatorReauthResult {
    Token(String),
    Rejected(u16),
    Transient(String),
}

impl LanArcade {
    /// 初始化局域网联机引擎并托管至 Tauri 状态容器。
    pub fn init(app: &tauri::AppHandle, data_dir: PathBuf) -> LanArcade {
        let _ = fs::create_dir_all(&data_dir);
        let profile_path = data_dir.join(PROFILE_FILE_NAME);
        let profile = load_or_create_profile(&profile_path);
        let instance = Self::build_internal(Some(app.clone()), profile_path, profile);
        app.manage(instance.clone());
        instance
    }

    #[cfg(test)]
    pub fn new_for_test(data_dir: PathBuf, nickname: &str) -> LanArcade {
        let _ = fs::create_dir_all(&data_dir);
        let profile_path = data_dir.join(PROFILE_FILE_NAME);
        let profile = PersistedProfile {
            peer_id: Uuid::new_v4().to_string(),
            nickname: nickname.to_owned(),
            muted: false,
            firewall_hint_dismissed: false,
            background_enabled: true,
        };
        Self::build_internal(None, profile_path, profile)
    }

    fn build_internal(
        app: Option<tauri::AppHandle>,
        profile_path: PathBuf,
        profile: PersistedProfile,
    ) -> LanArcade {
        let data_dir = profile_path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));
        let matches_dir = data_dir.join(MATCHES_DIR_NAME);
        let ledger_path = data_dir.join(LEDGER_FILE_NAME);
        let extra_blocklist = load_extra_blocklist(&data_dir);
        let ledger = load_ledger(&ledger_path);
        let _ = fs::create_dir_all(&matches_dir);
        let (events, _) = broadcast::channel(256);
        let http_client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(5))
            .build()
            .expect("failed to build lan arcade no-proxy http client");
        let device_name = detect_device_name();
        let state = EngineState {
            profile,
            ledger,
            device_name,
            status: "idle".to_owned(),
            game_key: String::new(),
            theme: "dark".to_owned(),
            plugin_id: String::new(),
            plugin_enabled: false,
            running: false,
            signal_port: SIGNAL_PORT,
            local_ips: Vec::new(),
            peers: BTreeMap::new(),
            room: None,
            current_invite: None,
            pending_join: None,
            rate_limiter: RateLimiter::new(),
            shutdown_tx: None,
            udp_sock: None,
            tasks: Vec::new(),
        };
        LanArcade(Arc::new(Inner {
            app,
            profile_path,
            matches_dir,
            ledger_path,
            extra_blocklist,
            http_client,
            events,
            state: Mutex::new(state),
            http_rate_limiter: Mutex::new(HttpRateLimiter::new()),
            lifecycle_lock: Mutex::new(()),
            loan_flush_lock: Mutex::new(()),
        }))
    }

    /// 订阅本机 `/lan-ws` 桥接事件，消息格式为 `{"event": "...", "data": ...}`。
    pub fn subscribe(&self) -> broadcast::Receiver<Value> {
        self.0.events.subscribe()
    }

    fn emit(&self, event: &str, data: Value) {
        let _ = self.0.events.send(json!({ "event": event, "data": data }));
    }

    async fn check_http_rate_limit(&self, ip: IpAddr) -> bool {
        self.0.http_rate_limiter.lock().await.allow(ip)
    }

    fn notify_tray_changed(&self) {
        if let Some(app) = &self.0.app {
            if let Some(runtime) = app.try_state::<crate::dynamic_plugins::DynamicPlugins>() {
                runtime.notify_tray_changed();
            }
        }
    }

    fn close_invite_window(&self, plugin_id: &str) {
        if plugin_id.is_empty() {
            return;
        }
        if let Some(app) = &self.0.app {
            if let Some(runtime) = app.try_state::<crate::dynamic_plugins::DynamicPlugins>() {
                runtime.close_window(plugin_id, "invite");
            }
        }
    }

    fn spawn_close_invite_window_delayed(&self, plugin_id: String, delay: Duration) {
        if plugin_id.is_empty() {
            return;
        }
        let Some(app) = self.0.app.clone() else {
            return;
        };
        let engine = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(delay).await;
            let still_empty = { engine.0.state.lock().await.current_invite.is_none() };
            if !still_empty {
                return;
            }
            if let Some(runtime) = app.try_state::<crate::dynamic_plugins::DynamicPlugins>() {
                runtime.close_window(&plugin_id, "invite");
            }
        });
    }

    fn spawn_open_window(&self, plugin_id: String, window_id: &'static str) {
        if plugin_id.is_empty() {
            return;
        }
        let Some(app) = self.0.app.clone() else {
            return;
        };
        tauri::async_runtime::spawn(async move {
            if let Some(runtime) = app.try_state::<crate::dynamic_plugins::DynamicPlugins>() {
                let _ = runtime.open(&plugin_id, window_id).await;
            }
        });
    }

    /// 根据插件启停与后台驻留开关，控制原生 UDP + HTTP/WS 服务生命周期。
    pub async fn set_plugin_context(&self, plugin_id: String, enabled: bool, bg_enabled: bool) {
        let _guard = self.0.lifecycle_lock.lock().await;
        let should_run = enabled && bg_enabled && !plugin_id.is_empty();
        let (already_running, prev_plugin_id) = {
            let mut st = self.0.state.lock().await;
            let prev = st.plugin_id.clone();
            st.plugin_id = plugin_id.clone();
            st.plugin_enabled = enabled;
            // 始终与动态插件侧传入的权威后台驻留开关保持一致，避免快照展示陈旧值。
            if st.profile.background_enabled != bg_enabled {
                st.profile.background_enabled = bg_enabled;
                save_profile(&self.0.profile_path, &st.profile);
            }
            (st.running, prev)
        };

        if should_run {
            if !already_running {
                self.start_services_locked().await;
            } else if prev_plugin_id != plugin_id {
                self.notify_tray_changed();
            }
        } else if already_running {
            self.stop_services_locked().await;
        } else {
            self.notify_tray_changed();
        }
    }

    /// 应用退出清理：广播 bye、关闭房间与邀请、回收监听任务。
    pub async fn shutdown(&self) {
        let _guard = self.0.lifecycle_lock.lock().await;
        self.stop_services_locked().await;
    }

    /// 供云舵托盘展示的精简状态卡片；未在后台运行时返回 None。
    pub async fn tray_summary(&self) -> Option<Value> {
        let st = self.0.state.lock().await;
        if !st.running || st.plugin_id.is_empty() {
            return None;
        }
        let now = now_ms();
        let online_count = st
            .peers
            .values()
            .filter(|p| p.manual.unwrap_or(false) || now.saturating_sub(p.last_seen_ms) <= PEER_STALE_MS)
            .count();
        let (status_label, tray_status) = match st.status.as_str() {
            "in_game" => ("游戏中", "对局中"),
            "dnd" | "stealth" => ("勿扰", "勿扰"),
            _ => ("空闲", "待命"),
        };
        Some(json!({
            "id": st.plugin_id,
            "title": "摸鱼局域网",
            "detail": format!("在线 {} 人 · {}", online_count, status_label),
            "status": tray_status,
            "command": "open"
        }))
    }

    /// 返回与 `lan.getState` 完全一致的状态快照（附带仍在 20 分钟重连期内的对局列表）。
    pub async fn snapshot(&self) -> Value {
        let mut out = {
            let st = self.0.state.lock().await;
            build_snapshot(&st, &self.0.extra_blocklist)
        };
        let recoverable: Vec<MatchRecordSummary> =
            list_match_summaries(&self.0.matches_dir, now_ms())
                .into_iter()
                .filter(|r| r.recoverable)
                .collect();
        if let Some(obj) = out.as_object_mut() {
            obj.insert("recoverableMatches".to_owned(), json!(recoverable));
        }
        out
    }

    /// 插件窗口销毁联动：避免关闭主窗后状态卡在 in_game，或在房主对局中关闭主窗时及时解散房间。
    pub fn on_plugin_window_destroyed(&self, plugin_id: &str, window_id: &str) {
        let engine = self.clone();
        let plugin_id = plugin_id.to_owned();
        let window_id = window_id.to_owned();
        tauri::async_runtime::spawn(async move {
            match window_id.as_str() {
                "main" => {
                    let (matches_plugin, need_leave, need_reset_idle, persist_disconnect) = {
                        let mut st = engine.0.state.lock().await;
                        let matches = st.plugin_id.is_empty() || st.plugin_id == plugin_id;
                        let my_id = st.profile.peer_id.clone();
                        if !matches {
                            (false, false, false, None)
                        } else if let Some(room) = &mut st.room {
                            let is_spectator = room.snapshot.my_role == "spectator";
                            let is_playing = room.snapshot.phase == "playing"
                                && room.snapshot.game_key != "lounge";
                            if is_spectator {
                                (true, true, st.status == "in_game", None)
                            } else if is_playing {
                                // 主窗口崩溃/关闭但对局尚未结束：保留房间与席位 20 分钟并立即落盘快照，绝不强行解散对局。
                                let now = now_ms();
                                let expires_at = now.saturating_add(MATCH_RECONNECT_TTL_MS);
                                if room.snapshot.my_role == "host" {
                                    if let Some(m) = room
                                        .snapshot
                                        .members
                                        .iter_mut()
                                        .find(|m| m.peer_id == my_id)
                                    {
                                        m.connected = false;
                                    }
                                    room.member_disconnect_deadlines.insert(my_id, expires_at);
                                    room.recompute_reconnect_wait();
                                    room.broadcast_room_state(None);
                                }
                                let rec = room.to_persisted_record(
                                    Some("waiting_reconnect"),
                                    Some("window_closed".to_owned()),
                                    expires_at,
                                    None,
                                    now,
                                );
                                room.last_disk_flush_ms = now;
                                let snap = room.snapshot.clone();
                                (true, false, false, Some((rec, snap)))
                            } else {
                                (true, false, st.status == "in_game", None)
                            }
                        } else {
                            (true, false, st.status == "in_game", None)
                        }
                    };
                    if !matches_plugin {
                        return;
                    }
                    if let Some((rec, snap)) = persist_disconnect {
                        save_match_record_file(&engine.0.matches_dir, &rec);
                        engine.emit("room_state", json!({ "room": snap }));
                        let full = engine.snapshot().await;
                        engine.emit("state", full);
                        engine.notify_tray_changed();
                    } else if need_leave {
                        let _ = engine.leave_room_internal().await;
                    } else if need_reset_idle {
                        let packet = {
                            let mut st = engine.0.state.lock().await;
                            if st.status == "in_game" {
                                st.status = "idle".to_owned();
                                st.game_key.clear();
                            }
                            build_self_packet(&st, "announce")
                        };
                        engine.send_udp_packet(&packet).await;
                        let snap = engine.snapshot().await;
                        engine.emit("state", snap);
                        engine.notify_tray_changed();
                    }
                }
                "invite" => {
                    // 若用户直接点右上角关闭邀请弹窗且未作答，静默回传 decline 避免双方长时间占态。
                    let pending = {
                        let mut st = engine.0.state.lock().await;
                        if !st.plugin_id.is_empty() && st.plugin_id != plugin_id {
                            None
                        } else {
                            st.current_invite.take().map(|inv| {
                                (
                                    inv,
                                    st.profile.peer_id.clone(),
                                    st.profile.nickname.clone(),
                                    st.device_name.clone(),
                                )
                            })
                        }
                    };
                    if let Some((inv, peer_id, nickname, device_name)) = pending {
                        engine.emit(
                            "invite_closed",
                            json!({ "inviteId": inv.invite_id, "reason": "window_closed" }),
                        );
                        engine
                            .post_invite_reply_best_effort(
                                &inv.host_ip,
                                inv.host_port,
                                json!({
                                    "inviteId": inv.invite_id,
                                    "roomId": inv.room_id,
                                    "peerId": peer_id,
                                    "nickname": nickname,
                                    "deviceName": device_name,
                                    "decision": "decline",
                                    "reason": "closed",
                                }),
                            )
                            .await;
                    }
                }
                _ => {}
            }
        });
    }

    /// 处理插件宿主 IPC 调用（17 个方法）；`invite` 弹窗仅允许调用安全子集。
    pub async fn handle_host_call(
        &self,
        method: &str,
        value: &Value,
        is_invite_window: bool,
    ) -> Result<Value, String> {
        if is_invite_window
            && !matches!(method, "lan.getInvite" | "lan.replyInvite" | "lan.getState")
        {
            return Err("邀请弹窗无权调用该局域网接口".to_owned());
        }

        match method {
            "lan.getState" => Ok(self.snapshot().await),
            "lan.getInvite" => {
                let st = self.0.state.lock().await;
                Ok(json!({ "invite": st.current_invite }))
            }
            "lan.setProfile" => self.cmd_set_profile(value).await,
            "lan.refreshPeers" => self.cmd_refresh_peers().await,
            "lan.probePeer" => self.cmd_probe_peer(value).await,
            "lan.createRoom" => self.cmd_create_room(value).await,
            "lan.leaveRoom" => self.leave_room_internal().await,
            "lan.invitePeer" => self.cmd_invite_peer(value).await,
            "lan.cancelInvite" => self.cmd_cancel_invite(value).await,
            "lan.replyInvite" => self.cmd_reply_invite(value).await,
            "lan.consumePendingJoin" => self.cmd_consume_pending_join().await,
            "lan.fillWithAi" => self.cmd_fill_with_ai(value).await,
            "lan.startGame" => self.cmd_start_game(value).await,
            "lan.sendAction" => self.cmd_send_action(value).await,
            "lan.endGame" => self.cmd_end_game(value).await,
            "lan.resyncRound" => self.cmd_resync_round(value).await,
            "lan.spectateRoom" => self.cmd_spectate_room(value).await,
            "lan.getPeerRoomInfo" => self.cmd_get_peer_room_info(value).await,
            "lan.listMatchRecords" => self.cmd_list_match_records().await,
            "lan.resumeMatch" => self.cmd_resume_match(value).await,
            "lan.deleteMatchRecord" => self.cmd_delete_match_record(value).await,
            "lan.setBackgroundEnabled" => self.cmd_set_background_enabled(value).await,
            "lan.dismissFirewallHint" => self.cmd_dismiss_firewall_hint().await,
            "lan.getEconomyLedger" => self.cmd_get_economy_ledger().await,
            "lan.syncEconomyBalance" => self.cmd_sync_economy_balance(value).await,
            "lan.requestLoan" => self.cmd_request_loan(value).await,
            "lan.decideLoan" => self.cmd_decide_loan(value).await,
            "lan.repayLoan" => self.cmd_repay_loan(value).await,
            "lan.forgiveLoan" => self.cmd_forgive_loan(value).await,
            "lan.extendLoan" => self.cmd_extend_loan(value).await,
            _ => Err(format!("不支持的局域网方法：{method}")),
        }
    }

    async fn start_services_locked(&self) {
        let local_ips = discover_local_ipv4_addrs().await;
        let (shutdown_tx, shutdown_rx) = watch::channel(false);

        // 绑定 HTTP/WS 信令端口：优先 43991，冲突则回退随机空闲端口。
        let listener = match TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], SIGNAL_PORT))).await {
            Ok(l) => l,
            Err(_) => match TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], 0))).await {
                Ok(l) => l,
                Err(_) => return,
            },
        };
        let signal_port = listener
            .local_addr()
            .map(|a| a.port())
            .unwrap_or(SIGNAL_PORT);

        let router = self.build_router();
        let mut http_shutdown = shutdown_rx.clone();
        let http_task = tokio::spawn(async move {
            let service = router.into_make_service_with_connect_info::<SocketAddr>();
            let _ = axum::serve(listener, service)
                .with_graceful_shutdown(async move {
                    while !*http_shutdown.borrow() {
                        if http_shutdown.changed().await.is_err() {
                            break;
                        }
                    }
                })
                .await;
        });

        // 绑定 UDP 自动发现端口：失败时优雅降级（仍可使用手动直连 probePeer）。
        let udp_sock = bind_discovery_socket(DISCOVERY_PORT).map(Arc::new);
        let mut tasks = vec![http_task];

        {
            let mut st = self.0.state.lock().await;
            st.running = true;
            st.signal_port = signal_port;
            st.local_ips = local_ips;
            st.shutdown_tx = Some(shutdown_tx);
            st.udp_sock = udp_sock.clone();
        }

        if let Some(sock) = udp_sock {
            let engine_recv = self.clone();
            let sock_recv = sock.clone();
            let mut recv_shutdown = shutdown_rx.clone();
            tasks.push(tokio::spawn(async move {
                let mut buf = [0u8; MAX_UDP_PACKET_BYTES + 1];
                loop {
                    tokio::select! {
                        _ = recv_shutdown.changed() => {
                            if *recv_shutdown.borrow() {
                                break;
                            }
                        }
                        res = sock_recv.recv_from(&mut buf) => {
                            match res {
                                Ok((len, src)) => {
                                    engine_recv.handle_udp_datagram(&buf[..len], src).await;
                                }
                                Err(_) => {
                                    tokio::time::sleep(Duration::from_millis(200)).await;
                                }
                            }
                        }
                    }
                }
            }));

            let engine_tx = self.clone();
            let mut tx_shutdown = shutdown_rx;
            tasks.push(tokio::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_secs(ANNOUNCE_INTERVAL_SECS));
                loop {
                    tokio::select! {
                        _ = tx_shutdown.changed() => {
                            if *tx_shutdown.borrow() {
                                break;
                            }
                        }
                        _ = ticker.tick() => {
                            engine_tx.prune_stale_peers().await;
                            let packet = {
                                let st = engine_tx.0.state.lock().await;
                                if !st.running {
                                    continue;
                                }
                                build_self_packet(&st, "announce")
                            };
                            engine_tx.send_udp_packet(&packet).await;
                        }
                    }
                }
            }));
        } else {
            // UDP 不可用时仍保留节点过期清理任务。
            let engine_prune = self.clone();
            let mut prune_shutdown = shutdown_rx;
            tasks.push(tokio::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_secs(ANNOUNCE_INTERVAL_SECS));
                loop {
                    tokio::select! {
                        _ = prune_shutdown.changed() => {
                            if *prune_shutdown.borrow() {
                                break;
                            }
                        }
                        _ = ticker.tick() => {
                            engine_prune.prune_stale_peers().await;
                        }
                    }
                }
            }));
        }

        let engine_loans = self.clone();
        tasks.push(tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(10));
            loop {
                ticker.tick().await;
                if !engine_loans.0.state.lock().await.running { break; }
                engine_loans.flush_loan_operations().await;
            }
        }));
        {
            let mut st = self.0.state.lock().await;
            st.tasks = tasks;
        }
        let snap = self.snapshot().await;
        self.emit("state", snap);
        self.notify_tray_changed();
    }

    async fn stop_services_locked(&self) {
        let (bye_packet, udp_sock, shutdown_tx, tasks, plugin_id, had_invite) = {
            let mut st = self.0.state.lock().await;
            if !st.running && st.shutdown_tx.is_none() && st.room.is_none() {
                return;
            }
            let bye = build_self_packet(&st, "bye");
            let sock = st.udp_sock.take();
            let tx = st.shutdown_tx.take();
            let tasks = std::mem::take(&mut st.tasks);
            let plugin_id = st.plugin_id.clone();
            let had_invite = st.current_invite.take().is_some();
            st.running = false;
            st.peers.clear();
            st.pending_join = None;
            st.rate_limiter.clear();
            if st.status == "in_game" {
                st.status = "idle".to_owned();
                st.game_key.clear();
            }
            (bye, sock, tx, tasks, plugin_id, had_invite)
        };

        // 先尝试解散房间与取消未决邀请，再发送 bye 广播。
        let _ = self.leave_room_internal().await;
        self.0.http_rate_limiter.lock().await.clear();
        if had_invite {
            self.emit("invite_closed", json!({ "reason": "stopped" }));
            self.close_invite_window(&plugin_id);
        }
        if let Some(sock) = udp_sock {
            let ips = { self.0.state.lock().await.local_ips.clone() };
            send_udp_broadcast_raw(&sock, &ips, &bye_packet).await;
        }
        if let Some(tx) = shutdown_tx {
            let _ = tx.send(true);
        }
        for handle in tasks {
            handle.abort();
        }
        let snap = self.snapshot().await;
        self.emit("state", snap);
        self.notify_tray_changed();
    }

    fn build_router(&self) -> Router {
        Router::new()
            .route("/lan/info", get(http_lan_info))
            .route("/lan/invite", post(http_lan_invite))
            .route("/lan/invite-reply", post(http_lan_invite_reply))
            .route("/lan/invite-cancel", post(http_lan_invite_cancel))
            .route("/lan/spectate", post(http_lan_spectate))
            .route("/lan/spectate-leave", post(http_lan_spectate_leave))
            .route("/lan/loan/request", post(http_lan_loan_request))
            .route("/lan/loan/decision", post(http_lan_loan_decision))
            .route("/lan/loan/repay", post(http_lan_loan_repay))
            .route("/lan/loan/sync", post(http_lan_loan_sync))
            .route("/lan/room-ws", get(http_lan_room_ws))
            .layer(DefaultBodyLimit::max(MAX_HTTP_BODY_BYTES))
            .with_state(self.clone())
    }

    async fn handle_udp_datagram(&self, bytes: &[u8], src: SocketAddr) {
        if !is_lan_ip(src.ip()) {
            return;
        }
        let my_peer_id = { self.0.state.lock().await.profile.peer_id.clone() };
        let Some(packet) = parse_udp_packet(bytes, &my_peer_id) else {
            return;
        };
        let src_ip = src.ip().to_canonical().to_string();
        let (changed, peers_list) = {
            let mut st = self.0.state.lock().await;
            if !st.running {
                return;
            }
            if packet.kind == "bye" {
                let removed = st.peers.remove(&packet.peer_id).is_some();
                (removed, st.peers.values().cloned().collect::<Vec<_>>())
            } else {
                let port = if packet.signal_port == 0 {
                    SIGNAL_PORT
                } else {
                    packet.signal_port
                };
                let peer = PeerInfo {
                    peer_id: packet.peer_id.clone(),
                    nickname: sanitize_nickname(&packet.nickname),
                    device_name: sanitize_short(&packet.device_name, 48),
                    ip: src_ip,
                    signal_port: port,
                    status: normalize_status(&packet.status).to_owned(),
                    game_key: sanitize_short(&packet.game_key, 48),
                    room_id: sanitize_short(&packet.room_id, 64),
                    last_seen_ms: now_ms(),
                    manual: None,
                };
                let changed = match st.peers.get(&packet.peer_id) {
                    Some(prev) => {
                        prev.nickname != peer.nickname
                            || prev.status != peer.status
                            || prev.game_key != peer.game_key
                            || prev.room_id != peer.room_id
                            || prev.ip != peer.ip
                            || prev.signal_port != peer.signal_port
                    }
                    None => true,
                };
                st.peers.insert(packet.peer_id, peer);
                (changed, st.peers.values().cloned().collect::<Vec<_>>())
            }
        };
        if changed {
            self.emit("peers", json!({ "peers": peers_list }));
            self.notify_tray_changed();
        }
    }

    async fn prune_stale_peers(&self) {
        let now = now_ms();
        let (removed, peers_list) = {
            let mut st = self.0.state.lock().await;
            let before = st.peers.len();
            st.peers.retain(|_, p| {
                p.manual.unwrap_or(false) || now.saturating_sub(p.last_seen_ms) <= PEER_STALE_MS
            });
            (
                st.peers.len() != before,
                st.peers.values().cloned().collect::<Vec<_>>(),
            )
        };
        if removed {
            self.emit("peers", json!({ "peers": peers_list }));
            self.notify_tray_changed();
        }
    }

    async fn send_udp_packet(&self, packet: &DiscoveryPacket) {
        let (sock, ips) = {
            let st = self.0.state.lock().await;
            (st.udp_sock.clone(), st.local_ips.clone())
        };
        if let Some(sock) = sock {
            send_udp_broadcast_raw(&sock, &ips, packet).await;
        }
    }

    async fn cmd_set_profile(&self, value: &Value) -> Result<Value, String> {
        let validated_nick = match value.get("nickname").and_then(Value::as_str) {
            Some(nick) => Some(validate_nickname(nick, &self.0.extra_blocklist)?),
            None => None,
        };
        let mut silent_reply: Option<(IncomingInvite, String, String, String, String, Option<String>)> = None;
        let (plugin_id, packet, snap, self_peer, muted, theme) = {
            let mut st = self.0.state.lock().await;
            let mut persist = false;
            if let Some(clean) = validated_nick {
                if clean != st.profile.nickname {
                    st.profile.nickname = clean;
                    persist = true;
                }
            }
            if let Some(muted) = value.get("muted").and_then(Value::as_bool) {
                if st.profile.muted != muted {
                    st.profile.muted = muted;
                    persist = true;
                }
                // 热同步当前已打开的邀请弹窗静音状态。
                if let Some(inv) = &mut st.current_invite {
                    inv.muted = Some(muted);
                }
            }
            if let Some(theme) = value.get("theme").and_then(Value::as_str) {
                st.theme = if theme == "light" { "light" } else { "dark" }.to_owned();
            }
            if let Some(game_key) = value.get("gameKey").and_then(Value::as_str) {
                st.game_key = sanitize_short(game_key, 48);
            }
            if let Some(raw_status) = value.get("status").and_then(Value::as_str) {
                if matches!(raw_status, "idle" | "in_game" | "dnd" | "stealth") {
                    st.status = raw_status.to_owned();
                    if matches!(raw_status, "dnd" | "stealth" | "in_game") {
                        if let Some(inv) = st.current_invite.take() {
                            let (decision, reason) = match raw_status {
                                "dnd" => ("dnd", Some("dnd".to_owned())),
                                "stealth" => ("decline", Some("stealth".to_owned())),
                                _ => ("decline", Some("busy".to_owned())),
                            };
                            silent_reply = Some((
                                inv,
                                st.profile.peer_id.clone(),
                                st.profile.nickname.clone(),
                                st.device_name.clone(),
                                decision.to_owned(),
                                reason,
                            ));
                        }
                    }
                }
            }
            if persist {
                save_profile(&self.0.profile_path, &st.profile);
            }
            // 同步自己在房间成员列表中的昵称。
            let my_id = st.profile.peer_id.clone();
            let my_nick = st.profile.nickname.clone();
            if let Some(room) = &mut st.room {
                if let Some(m) = room.snapshot.members.iter_mut().find(|m| m.peer_id == my_id) {
                    m.nickname = my_nick;
                }
            }
            let self_peer = build_self_peer(&st);
            let muted = st.profile.muted;
            let theme = st.theme.clone();
            (
                st.plugin_id.clone(),
                build_self_packet(&st, "announce"),
                build_snapshot(&st, &self.0.extra_blocklist),
                self_peer,
                muted,
                theme,
            )
        };

        if let Some((inv, peer_id, nickname, device_name, decision, reason)) = silent_reply {
            self.emit(
                "invite_closed",
                json!({ "inviteId": inv.invite_id, "reason": reason.clone().unwrap_or_else(|| "busy".to_owned()) }),
            );
            self.close_invite_window(&plugin_id);
            let mut body = json!({
                "inviteId": inv.invite_id,
                "roomId": inv.room_id,
                "peerId": peer_id,
                "nickname": nickname,
                "deviceName": device_name,
                "decision": decision,
            });
            if let Some(r) = reason {
                body["reason"] = json!(r);
            }
            self.post_invite_reply_best_effort(&inv.host_ip, inv.host_port, body)
                .await;
        }

        self.send_udp_packet(&packet).await;
        self.emit("state", snap);
        self.notify_tray_changed();
        Ok(json!({
            "ok": true,
            "selfPeer": self_peer,
            "muted": muted,
            "theme": theme,
        }))
    }

    async fn cmd_refresh_peers(&self) -> Result<Value, String> {
        let local_ips = discover_local_ipv4_addrs().await;
        let (packet, peers) = {
            let mut st = self.0.state.lock().await;
            st.local_ips = local_ips;
            let now = now_ms();
            st.peers.retain(|_, p| {
                p.manual.unwrap_or(false) || now.saturating_sub(p.last_seen_ms) <= PEER_STALE_MS
            });
            (
                build_self_packet(&st, "announce"),
                st.peers.values().cloned().collect::<Vec<_>>(),
            )
        };
        self.send_udp_packet(&packet).await;
        self.emit("peers", json!({ "peers": peers }));
        self.notify_tray_changed();
        Ok(json!({ "peers": peers }))
    }

    async fn cmd_probe_peer(&self, value: &Value) -> Result<Value, String> {
        let raw_host = value
            .get("host")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "请输入对方局域网 IP 地址".to_owned())?;
        let port = value
            .get("port")
            .and_then(Value::as_u64)
            .filter(|p| *p >= 1 && *p <= 65535)
            .map(|p| p as u16)
            .unwrap_or(SIGNAL_PORT);

        let parsed_ip: IpAddr = raw_host
            .parse()
            .map_err(|_| "请输入有效的局域网 IPv4 或 IPv6 地址".to_owned())?;
        if !is_lan_ip(parsed_ip) {
            return Err("仅允许探测局域网或本机地址".to_owned());
        }
        let ip_str = parsed_ip.to_canonical().to_string();
        let url = format_http_url(&ip_str, port, "/lan/info");
        let resp = self
            .0
            .http_client
            .get(url)
            .send()
            .await
            .map_err(|_| "无法连接对方信令端口，请检查防火墙或 IP 是否正确".to_owned())?;
        if !resp.status().is_success() {
            return Err(format!("探测失败（HTTP {}）", resp.status().as_u16()));
        }
        let mut info: PeerInfo = resp
            .json()
            .await
            .map_err(|_| "对方返回的节点信息格式无效".to_owned())?;
        let my_peer_id = { self.0.state.lock().await.profile.peer_id.clone() };
        if info.peer_id == my_peer_id {
            return Err("不能添加自己作为联机对手".to_owned());
        }
        info.ip = ip_str;
        info.signal_port = if info.signal_port == 0 {
            port
        } else {
            info.signal_port
        };
        info.nickname = sanitize_nickname(&info.nickname);
        info.device_name = sanitize_short(&info.device_name, 48);
        info.status = normalize_status(&info.status).to_owned();
        info.last_seen_ms = now_ms();
        info.manual = Some(true);

        let peers = {
            let mut st = self.0.state.lock().await;
            st.peers.insert(info.peer_id.clone(), info.clone());
            st.peers.values().cloned().collect::<Vec<_>>()
        };
        self.emit("peers", json!({ "peers": peers }));
        self.notify_tray_changed();
        Ok(json!({ "peer": info }))
    }

    async fn cmd_create_room(&self, value: &Value) -> Result<Value, String> {
        {
            let st = self.0.state.lock().await;
            if let Err(err) = validate_nickname(&st.profile.nickname, &self.0.extra_blocklist) {
                return Err(format!("请先修改为合规中文昵称后再创建房间：{err}"));
            }
        }
        let has_room = { self.0.state.lock().await.room.is_some() };
        if has_room {
            let _ = self.leave_room_internal().await;
        }
        let game_key = value
            .get("gameKey")
            .and_then(Value::as_str)
            .map(|s| sanitize_short(s, 48))
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "缺少游戏标识 gameKey".to_owned())?;
        let game_title = value
            .get("gameTitle")
            .and_then(Value::as_str)
            .map(|s| sanitize_short(s, 48))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| game_key.clone());
        let max_players = value
            .get("maxPlayers")
            .and_then(Value::as_u64)
            .unwrap_or(2)
            .clamp(2, 6) as u8;

        let (snapshot, packet) = {
            let mut st = self.0.state.lock().await;
            let room_id = Uuid::new_v4().to_string();
            let room_code = generate_room_code();
            let room_token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
            let host_ip = st
                .local_ips
                .first()
                .map(|ip| ip.to_string())
                .unwrap_or_else(|| "127.0.0.1".to_owned());
            let host_member = RoomMember {
                peer_id: st.profile.peer_id.clone(),
                nickname: st.profile.nickname.clone(),
                device_name: st.device_name.clone(),
                seat: 0,
                role: "host".to_owned(),
                connected: true,
                is_ai: None,
                ready: Some(true),
            };
            let snapshot = RoomSnapshot {
                room_id,
                room_code,
                room_token,
                game_key: game_key.clone(),
                game_title,
                max_players,
                host_peer_id: st.profile.peer_id.clone(),
                host_ip,
                host_port: st.signal_port,
                my_role: "host".to_owned(),
                my_seat: 0,
                phase: "lobby".to_owned(),
                round_id: 0,
                fill_with_ai: false,
                boss_control: None,
                spectators: Vec::new(),
                paused_for_reconnect: None,
                allow_spectate: Some(game_key != "lounge"),
                members: vec![host_member],
                invites: Vec::new(),
            };
            st.game_key = game_key;
            st.room = Some(RoomState::new_host(snapshot.clone()));
            (snapshot, build_self_packet(&st, "announce"))
        };

        self.send_udp_packet(&packet).await;
        self.emit("room_state", json!({ "room": snapshot }));
        self.notify_tray_changed();
        Ok(json!({ "room": snapshot }))
    }

    async fn leave_room_internal(&self) -> Result<Value, String> {
        let (cancel_targets, spectate_leave, aborted_rec, packet) = {
            let mut st = self.0.state.lock().await;
            let mut targets = Vec::new();
            let mut spectate_leave: Option<(String, u16, String, String, String)> = None;
            let mut aborted_rec: Option<PersistedMatchRecord> = None;
            let my_id = st.profile.peer_id.clone();
            if let Some(mut room) = st.room.take() {
                if room.snapshot.my_role == "host" {
                    let close_msg = json!({
                        "type": "room_closed",
                        "roomId": room.snapshot.room_id,
                        "reason": "host_left"
                    })
                    .to_string();
                    room.broadcast_raw(&close_msg, None);
                    if room.snapshot.phase == "playing" && room.snapshot.game_key != "lounge" {
                        let now = now_ms();
                        aborted_rec = Some(room.to_persisted_record(
                            Some("aborted"),
                            Some("host_left".to_owned()),
                            0,
                            Some(now),
                            now,
                        ));
                    }
                    for inv in &room.snapshot.invites {
                        if matches!(inv.status.as_str(), "sending" | "pending") {
                            if let Some((ip, port)) = room.invite_targets.get(&inv.invite_id) {
                                targets.push((
                                    ip.clone(),
                                    *port,
                                    inv.invite_id.clone(),
                                    room.snapshot.room_id.clone(),
                                ));
                            }
                        }
                    }
                } else if room.snapshot.my_role == "spectator" {
                    spectate_leave = Some((
                        room.snapshot.host_ip.clone(),
                        room.snapshot.host_port,
                        room.snapshot.room_id.clone(),
                        my_id,
                        room.snapshot.room_token.clone(),
                    ));
                    room.abort_guest();
                } else {
                    if room.snapshot.phase == "playing" && room.snapshot.game_key != "lounge" {
                        let now = now_ms();
                        aborted_rec = Some(room.to_persisted_record(
                            Some("aborted"),
                            Some("guest_left".to_owned()),
                            0,
                            Some(now),
                            now,
                        ));
                    }
                    room.abort_guest();
                }
            }
            if st.status == "in_game" {
                st.status = "idle".to_owned();
                st.game_key.clear();
            }
            st.rate_limiter.clear();
            (targets, spectate_leave, aborted_rec, build_self_packet(&st, "announce"))
        };

        if let Some(rec) = aborted_rec {
            save_match_record_file(&self.0.matches_dir, &rec);
        }
        if let Some((ip, port, room_id, peer_id, token)) = spectate_leave {
            let client = self.0.http_client.clone();
            tokio::spawn(async move {
                let url = format_http_url(&ip, port, "/lan/spectate-leave");
                let _ = client
                    .post(url)
                    .json(&json!({
                        "roomId": room_id,
                        "peerId": peer_id,
                        "token": token
                    }))
                    .send()
                    .await;
            });
        }

        for (ip, port, invite_id, room_id) in cancel_targets {
            let client = self.0.http_client.clone();
            tokio::spawn(async move {
                let url = format_http_url(&ip, port, "/lan/invite-cancel");
                let _ = client
                    .post(url)
                    .json(&json!({
                        "inviteId": invite_id,
                        "roomId": room_id,
                        "reason": "closed"
                    }))
                    .send()
                    .await;
            });
        }

        self.send_udp_packet(&packet).await;
        self.emit("room_state", json!({ "room": Value::Null }));
        let snap = self.snapshot().await;
        self.emit("state", snap);
        self.notify_tray_changed();
        Ok(json!({ "ok": true }))
    }

    async fn cmd_invite_peer(&self, value: &Value) -> Result<Value, String> {
        let peer_id = value
            .get("peerId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "缺少 target peerId".to_owned())?;

        let (invite, target_ip, target_port, req_body, room_id, room_snap) = {
            let mut st = self.0.state.lock().await;
            let peer = st
                .peers
                .get(peer_id)
                .cloned()
                .ok_or_else(|| "目标玩家已离线或未发现".to_owned())?;
            let host_peer_id = st.profile.peer_id.clone();
            let host_name = st.profile.nickname.clone();
            let host_device = st.device_name.clone();
            let host_port = st.signal_port;
            let theme = st.theme.clone();
            let room = st
                .room
                .as_mut()
                .ok_or_else(|| "请先创建联机房间".to_owned())?;
            if room.snapshot.my_role != "host" {
                return Err("只有房主可以发起邀请".to_owned());
            }
            if room.snapshot.phase != "lobby" {
                return Err("当前对局已开始，无法继续邀请".to_owned());
            }
            if room.real_member_count() >= room.snapshot.max_players as usize {
                return Err("房间已满".to_owned());
            }
            if room
                .snapshot
                .members
                .iter()
                .any(|m| m.peer_id == peer.peer_id && !m.is_ai.unwrap_or(false))
            {
                return Err("该玩家已在房间内".to_owned());
            }

            let now = now_ms();
            let expires_at = now + INVITE_TIMEOUT_MS;
            let invite_id = Uuid::new_v4().to_string();
            let invite = OutgoingInvite {
                invite_id: invite_id.clone(),
                peer_id: peer.peer_id.clone(),
                peer_name: peer.nickname.clone(),
                device_name: peer.device_name.clone(),
                peer_ip: Some(peer.ip.clone()),
                status: "sending".to_owned(),
                reason: None,
                created_at: now,
                expires_at,
            };
            room.snapshot.invites.retain(|i| i.peer_id != peer.peer_id);
            room.snapshot.invites.push(invite.clone());
            room.invite_targets
                .insert(invite_id.clone(), (peer.ip.clone(), peer.signal_port));

            let body = json!({
                "inviteId": invite_id,
                "roomId": room.snapshot.room_id,
                "roomCode": room.snapshot.room_code,
                "gameKey": room.snapshot.game_key,
                "gameTitle": room.snapshot.game_title,
                "maxPlayers": room.snapshot.max_players,
                "currentPlayers": room.real_member_count() as u8,
                "hostPeerId": host_peer_id,
                "hostName": host_name,
                "hostDevice": host_device,
                "hostPort": host_port,
                "expiresAt": expires_at,
                "theme": theme,
            });
            (
                invite,
                peer.ip,
                peer.signal_port,
                body,
                room.snapshot.room_id.clone(),
                room.snapshot.clone(),
            )
        };

        self.emit("invite_status", build_invite_status_payload(&invite));
        self.emit("room_state", json!({ "room": room_snap }));

        let url = format_http_url(&target_ip, target_port, "/lan/invite");
        let (final_status, reason) = match self.0.http_client.post(url).json(&req_body).send().await {
            Ok(resp) if resp.status().is_success() => match resp.json::<Value>().await {
                Ok(data) => {
                    let delivery = data
                        .get("delivery")
                        .and_then(Value::as_str)
                        .unwrap_or("error");
                    let normalized = match delivery {
                        "pending" | "busy" | "dnd" | "stealth" | "offline" => delivery,
                        _ => "error",
                    };
                    let reason = data
                        .get("reason")
                        .and_then(Value::as_str)
                        .map(str::to_owned);
                    (normalized.to_owned(), reason)
                }
                Err(_) => ("error".to_owned(), Some("invalid_response".to_owned())),
            },
            Ok(resp) => (
                "error".to_owned(),
                Some(format!("http_{}", resp.status().as_u16())),
            ),
            Err(_) => ("offline".to_owned(), Some("unreachable".to_owned())),
        };

        let (updated_invite, updated_room) = {
            let mut st = self.0.state.lock().await;
            let mut out = None;
            let mut rsnap = None;
            if let Some(room) = &mut st.room {
                if room.snapshot.room_id == room_id {
                    if let Some(inv) = room
                        .snapshot
                        .invites
                        .iter_mut()
                        .find(|i| i.invite_id == invite.invite_id && i.status == "sending")
                    {
                        inv.status = final_status.clone();
                        inv.reason = reason;
                        out = Some(inv.clone());
                        rsnap = Some(room.snapshot.clone());
                    }
                }
            }
            (out, rsnap)
        };

        let result_invite = updated_invite.unwrap_or(invite);
        if let Some(rsnap) = updated_room {
            self.emit("invite_status", build_invite_status_payload(&result_invite));
            self.emit("room_state", json!({ "room": rsnap }));
        }

        if result_invite.status == "pending" {
            let engine = self.clone();
            let inv_id = result_invite.invite_id.clone();
            let r_id = room_id;
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(INVITE_TIMEOUT_MS)).await;
                let changed = {
                    let mut st = engine.0.state.lock().await;
                    if let Some(room) = &mut st.room {
                        if room.snapshot.room_id == r_id {
                            if let Some(inv) = room
                                .snapshot
                                .invites
                                .iter_mut()
                                .find(|i| i.invite_id == inv_id && i.status == "pending")
                            {
                                inv.status = "timeout".to_owned();
                                inv.reason = Some("timeout".to_owned());
                                Some((inv.clone(), room.snapshot.clone()))
                            } else {
                                None
                            }
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                };
                if let Some((inv, rsnap)) = changed {
                    engine.emit("invite_status", build_invite_status_payload(&inv));
                    engine.emit("room_state", json!({ "room": rsnap }));
                }
            });
        }

        Ok(json!({ "invite": result_invite }))
    }

    async fn cmd_cancel_invite(&self, value: &Value) -> Result<Value, String> {
        let invite_id = value
            .get("inviteId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "缺少 inviteId".to_owned())?;

        let (target, room_id, updated) = {
            let mut st = self.0.state.lock().await;
            let Some(room) = &mut st.room else {
                return Ok(json!({ "ok": true }));
            };
            let target = room.invite_targets.remove(invite_id);
            let r_id = room.snapshot.room_id.clone();
            let mut out = None;
            if let Some(inv) = room
                .snapshot
                .invites
                .iter_mut()
                .find(|i| i.invite_id == invite_id)
            {
                if matches!(inv.status.as_str(), "sending" | "pending") {
                    inv.status = "cancelled".to_owned();
                    inv.reason = Some("cancelled".to_owned());
                    out = Some((inv.clone(), room.snapshot.clone()));
                }
            }
            (target, r_id, out)
        };

        if let Some((inv, rsnap)) = updated {
            self.emit("invite_status", build_invite_status_payload(&inv));
            self.emit("room_state", json!({ "room": rsnap }));
        }
        if let Some((ip, port)) = target {
            let client = self.0.http_client.clone();
            let inv_id = invite_id.to_owned();
            tokio::spawn(async move {
                let url = format_http_url(&ip, port, "/lan/invite-cancel");
                let _ = client
                    .post(url)
                    .json(&json!({
                        "inviteId": inv_id,
                        "roomId": room_id,
                        "reason": "cancelled"
                    }))
                    .send()
                    .await;
            });
        }
        Ok(json!({ "ok": true }))
    }

    async fn cmd_reply_invite(&self, value: &Value) -> Result<Value, String> {
        let invite_id = value
            .get("inviteId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "缺少 inviteId".to_owned())?;
        let decision = value
            .get("decision")
            .and_then(Value::as_str)
            .filter(|s| matches!(*s, "accept" | "decline" | "dnd"))
            .ok_or_else(|| "无效的邀请决策".to_owned())?;

        if decision == "accept" {
            let st = self.0.state.lock().await;
            validate_nickname(&st.profile.nickname, &self.0.extra_blocklist)?;
        }
        let (inv, peer_id, nickname, device_name, plugin_id, status_packet) = {
            let mut st = self.0.state.lock().await;
            let Some(current) = &st.current_invite else {
                return Err("该邀请已过期或被取消".to_owned());
            };
            if current.invite_id != invite_id {
                return Err("邀请编号不匹配".to_owned());
            }
            let inv = st.current_invite.take().unwrap();
            let pkt = if decision == "dnd" {
                st.status = "dnd".to_owned();
                Some(build_self_packet(&st, "announce"))
            } else {
                None
            };
            (
                inv,
                st.profile.peer_id.clone(),
                st.profile.nickname.clone(),
                st.device_name.clone(),
                st.plugin_id.clone(),
                pkt,
            )
        };

        if let Some(pkt) = status_packet {
            self.send_udp_packet(&pkt).await;
            self.notify_tray_changed();
        }

        let url = format_http_url(&inv.host_ip, inv.host_port, "/lan/invite-reply");
        let resp = self
            .0
            .http_client
            .post(url)
            .json(&json!({
                "inviteId": inv.invite_id,
                "roomId": inv.room_id,
                "peerId": peer_id,
                "nickname": nickname,
                "deviceName": device_name,
                "decision": decision,
            }))
            .send()
            .await;

        self.emit(
            "invite_closed",
            json!({ "inviteId": inv.invite_id, "decision": decision }),
        );

        if decision != "accept" {
            self.close_invite_window(&plugin_id);
            return Ok(json!({ "ok": true, "accepted": false }));
        }

        let data: Value = match resp {
            Ok(r) => match r.json::<Value>().await {
                Ok(v) => v,
                Err(_) => {
                    self.close_invite_window(&plugin_id);
                    return Ok(json!({
                        "ok": false,
                        "accepted": false,
                        "reason": "invalid_response",
                        "error": "房主响应格式无效"
                    }));
                }
            },
            Err(_) => {
                self.close_invite_window(&plugin_id);
                return Ok(json!({
                    "ok": false,
                    "accepted": false,
                    "reason": "unreachable",
                    "error": "无法连接到房主"
                }));
            }
        };

        let accepted = data
            .get("accepted")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if !accepted {
            let reason = data
                .get("reason")
                .and_then(Value::as_str)
                .unwrap_or("room_full");
            let msg = data
                .get("error")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| match reason {
                    "room_full" => "房间已满",
                    "expired" => "邀请已过期",
                    "cancelled" => "对方已取消邀请",
                    "unauthorized" => "邀请校验未通过",
                    "already_started" => "对局已开始",
                    _ => "无法加入该房间",
                });
            self.close_invite_window(&plugin_id);
            return Ok(json!({
                "ok": false,
                "accepted": false,
                "reason": reason,
                "error": msg
            }));
        }

        let Some(ws_token) = data
            .get("wsToken")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
        else {
            self.close_invite_window(&plugin_id);
            return Ok(json!({
                "ok": false,
                "accepted": false,
                "reason": "invalid_response",
                "error": "房主未颁发有效的成员凭证"
            }));
        };
        let seat = data.get("seat").and_then(Value::as_u64).unwrap_or(1) as u8;
        let pending = PendingJoin {
            room_id: inv.room_id,
            room_code: inv.room_code,
            room_token: ws_token,
            game_key: inv.game_key,
            game_title: inv.game_title,
            max_players: inv.max_players,
            host_peer_id: inv.host_peer_id,
            host_name: inv.host_name,
            host_device: inv.host_device,
            host_ip: inv.host_ip,
            host_port: inv.host_port,
            seat,
        };
        {
            let mut st = self.0.state.lock().await;
            st.pending_join = Some(pending.clone());
        }
        // 先广播 pending_join 让已打开的主窗立即入房，再拉起主窗并延迟 450ms 关闭邀请弹窗避免截断提示音。
        self.emit("pending_join", json!({ "pendingJoin": pending.clone() }));
        self.spawn_open_window(plugin_id.clone(), "main");
        self.spawn_close_invite_window_delayed(plugin_id, Duration::from_millis(450));
        Ok(json!({ "ok": true, "accepted": true, "pendingJoin": pending }))
    }

    async fn cmd_consume_pending_join(&self) -> Result<Value, String> {
        {
            let st = self.0.state.lock().await;
            validate_nickname(&st.profile.nickname, &self.0.extra_blocklist)?;
        }
        let existing_room = { self.0.state.lock().await.room.is_some() };
        let pending = { self.0.state.lock().await.pending_join.take() };
        let Some(pj) = pending else {
            let room_snap = {
                let st = self.0.state.lock().await;
                st.room.as_ref().map(|r| r.snapshot.clone())
            };
            return Ok(json!({ "pendingJoin": Value::Null, "room": room_snap }));
        };
        if existing_room {
            let _ = self.leave_room_internal().await;
        }

        let (peer_id, nickname, device_name, room_snap) = {
            let mut st = self.0.state.lock().await;
            let my_id = st.profile.peer_id.clone();
            let my_nick = st.profile.nickname.clone();
            let my_dev = st.device_name.clone();
            let members = vec![
                RoomMember {
                    peer_id: pj.host_peer_id.clone(),
                    nickname: pj.host_name.clone(),
                    device_name: pj.host_device.clone(),
                    seat: 0,
                    role: "host".to_owned(),
                    connected: true,
                    is_ai: None,
                    ready: Some(true),
                },
                RoomMember {
                    peer_id: my_id.clone(),
                    nickname: my_nick.clone(),
                    device_name: my_dev.clone(),
                    seat: pj.seat,
                    role: "guest".to_owned(),
                    connected: false,
                    is_ai: None,
                    ready: Some(true),
                },
            ];
            let snapshot = RoomSnapshot {
                room_id: pj.room_id.clone(),
                room_code: pj.room_code.clone(),
                room_token: pj.room_token.clone(),
                game_key: pj.game_key.clone(),
                game_title: pj.game_title.clone(),
                max_players: pj.max_players,
                host_peer_id: pj.host_peer_id.clone(),
                host_ip: pj.host_ip.clone(),
                host_port: pj.host_port,
                my_role: "guest".to_owned(),
                my_seat: pj.seat,
                phase: "lobby".to_owned(),
                round_id: 0,
                fill_with_ai: false,
                boss_control: None,
                spectators: Vec::new(),
                paused_for_reconnect: None,
                allow_spectate: None,
                members,
                invites: Vec::new(),
            };
            st.game_key = pj.game_key.clone();
            st.room = Some(RoomState::new_guest(snapshot.clone()));
            (my_id, my_nick, my_dev, snapshot)
        };

        self.start_guest_ws_client(
            pj.host_ip.clone(),
            pj.host_port,
            pj.room_id.clone(),
            pj.room_token.clone(),
            peer_id,
            nickname,
            device_name,
        )
        .await;

        self.emit("room_state", json!({ "room": room_snap }));
        let snap = self.snapshot().await;
        self.emit("state", snap);
        self.notify_tray_changed();
        Ok(json!({ "pendingJoin": pj, "room": room_snap }))
    }

    #[allow(clippy::too_many_arguments)]
    async fn reissue_spectator_token(
        &self,
        host_ip: &str,
        host_port: u16,
        room_id: &str,
        peer_id: &str,
        nickname: &str,
        device_name: &str,
        timeout: Duration,
    ) -> SpectatorReauthResult {
        let req_url = format_http_url(host_ip, host_port, "/lan/spectate");
        let send_res = tokio::time::timeout(
            timeout,
            self.0
                .http_client
                .post(req_url)
                .json(&json!({
                    "peerId": peer_id,
                    "nickname": nickname,
                    "deviceName": device_name,
                    "roomId": room_id,
                }))
                .send(),
        )
        .await;
        let resp = match send_res {
            Ok(Ok(resp)) => resp,
            Ok(Err(e)) => {
                return SpectatorReauthResult::Transient(format!(
                    "重新连接房主观战接口失败：{e}"
                ));
            }
            Err(_) => {
                return SpectatorReauthResult::Transient("重新连接房主观战接口超时".to_owned());
            }
        };
        let status = resp.status();
        let body: Value = match tokio::time::timeout(timeout, resp.json()).await {
            Ok(Ok(v)) => v,
            Ok(Err(_)) => {
                return SpectatorReauthResult::Transient("观战重连响应解析失败".to_owned());
            }
            Err(_) => {
                return SpectatorReauthResult::Transient("读取观战重连响应超时".to_owned());
            }
        };
        if !status.is_success() || !body.get("ok").and_then(Value::as_bool).unwrap_or(false) {
            if matches!(status.as_u16(), 401 | 403 | 404 | 409) {
                return SpectatorReauthResult::Rejected(status.as_u16());
            }
            let err = body
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("房主拒绝观战重连")
                .to_owned();
            return SpectatorReauthResult::Transient(err);
        }
        match body
            .get("roomToken")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            Some(token) => SpectatorReauthResult::Token(token.to_owned()),
            None => SpectatorReauthResult::Transient("观战重连响应缺少凭证".to_owned()),
        }
    }

    async fn leave_spectator_best_effort(
        &self,
        host_ip: &str,
        host_port: u16,
        room_id: &str,
        peer_id: &str,
        token: &str,
    ) {
        let leave_url = format_http_url(host_ip, host_port, "/lan/spectate-leave");
        let _ = self
            .0
            .http_client
            .post(leave_url)
            .json(&json!({
                "roomId": room_id,
                "peerId": peer_id,
                "token": token,
            }))
            .send()
            .await;
    }

    #[allow(clippy::too_many_arguments)]
    async fn start_guest_ws_client(
        &self,
        _host_ip: String,
        _host_port: u16,
        room_id: String,
        room_token: String,
        peer_id: String,
        nickname: String,
        device_name: String,
    ) {
        let (tx, mut rx) = mpsc::channel::<String>(WS_OUTBOX_CAPACITY);
        let engine = self.clone();
        let expected_room_id = room_id.clone();
        let self_peer_id = peer_id.clone();

        let handle = tokio::spawn(async move {
            let mut active_token = room_token;
            let mut need_spectator_reauth = false;
            let mut reauth_attempted_this_connect = false;
            let mut grace_deadline: Option<Instant> = None;
            let mut attempt: usize = 0;

            loop {
                // 每次连接/重连前确认仍处于该房间，并携带当前局号与已收序号以支持跨局/漏步恢复。
                // 若房主崩溃重启后更换了临时端口，自动从已发现节点刷新 host_ip/host_port。
                let resume_opt = {
                    let mut st = engine.0.state.lock().await;
                    let peer_host_opt = st.room.as_ref().and_then(|r| {
                        let hp_id = r.snapshot.host_peer_id.clone();
                        st.peers.get(&hp_id).map(|p| (p.ip.clone(), p.signal_port))
                    });
                    st.room
                        .as_mut()
                        .filter(|r| r.snapshot.room_id == expected_room_id)
                        .map(|r| {
                            if let Some((new_ip, new_port)) = peer_host_opt {
                                if !new_ip.is_empty() && new_port > 0 {
                                    r.snapshot.host_ip = new_ip;
                                    r.snapshot.host_port = new_port;
                                }
                            }
                            let is_spec = r.snapshot.my_role == "spectator";
                            let req_round = if r.force_full_resync || is_spec {
                                0
                            } else {
                                r.snapshot.round_id
                            };
                            let req_seq = if r.force_full_resync || is_spec {
                                0
                            } else {
                                r.last_received_seq
                            };
                            (
                                r.snapshot.my_seat,
                                req_round,
                                req_seq,
                                r.snapshot.host_ip.clone(),
                                r.snapshot.host_port,
                                is_spec,
                            )
                        })
                };
                let Some((my_seat, round_id, last_seq, active_host_ip, active_host_port, is_spec)) =
                    resume_opt
                else {
                    break;
                };

                let connect_timeout = match grace_deadline {
                    Some(deadline) => {
                        let remaining = deadline.saturating_duration_since(Instant::now());
                        if remaining.is_zero() {
                            engine
                                .finalize_guest_room_closed(
                                    &expected_room_id,
                                    "disconnect_timeout",
                                )
                                .await;
                            break;
                        }
                        Duration::from_secs(6).min(remaining)
                    }
                    None => Duration::from_secs(6),
                };

                // 观战端在普通断线自动重连或握手凭证失效时重新向 /lan/spectate 签发凭证，防止旧 WS 清理后触发 403。
                if is_spec && need_spectator_reauth {
                    match engine
                        .reissue_spectator_token(
                            &active_host_ip,
                            active_host_port,
                            &expected_room_id,
                            &peer_id,
                            &nickname,
                            &device_name,
                            connect_timeout,
                        )
                        .await
                    {
                        SpectatorReauthResult::Token(new_token) => {
                            let still_valid = {
                                let mut st = engine.0.state.lock().await;
                                if let Some(room) = st.room.as_mut() {
                                    if room.snapshot.room_id == expected_room_id
                                        && room.snapshot.my_role == "spectator"
                                    {
                                        room.snapshot.room_token = new_token.clone();
                                        true
                                    } else {
                                        false
                                    }
                                } else {
                                    false
                                }
                            };
                            if !still_valid {
                                engine
                                    .leave_spectator_best_effort(
                                        &active_host_ip,
                                        active_host_port,
                                        &expected_room_id,
                                        &peer_id,
                                        &new_token,
                                    )
                                    .await;
                                break;
                            }
                            active_token = new_token;
                            need_spectator_reauth = false;
                            reauth_attempted_this_connect = true;
                        }
                        SpectatorReauthResult::Rejected(code) => {
                            engine
                                .finalize_guest_room_closed(
                                    &expected_room_id,
                                    &format!("rejected_{code}"),
                                )
                                .await;
                            break;
                        }
                        SpectatorReauthResult::Transient(_) => {
                            let now = Instant::now();
                            let deadline = match grace_deadline {
                                Some(d) => d,
                                None => {
                                    let d = now + Duration::from_secs(DISCONNECT_GRACE_SECS);
                                    grace_deadline = Some(d);
                                    engine.emit(
                                        "peer_left",
                                        json!({
                                            "roomId": expected_room_id,
                                            "peerId": self_peer_id,
                                            "seat": my_seat,
                                            "grace": true,
                                        }),
                                    );
                                    d
                                }
                            };
                            if now >= deadline {
                                engine
                                    .finalize_guest_room_closed(
                                        &expected_room_id,
                                        "disconnect_timeout",
                                    )
                                    .await;
                                break;
                            }
                            let delay_ms = RECONNECT_BACKOFF_MS
                                .get(attempt)
                                .copied()
                                .unwrap_or(3000);
                            attempt = attempt.saturating_add(1);
                            let sleep_dur = Duration::from_millis(delay_ms)
                                .min(deadline.saturating_duration_since(now));
                            tokio::time::sleep(sleep_dur).await;
                            continue;
                        }
                    }
                }

                let mut ws_url = match url::Url::parse(&format_ws_url(
                    &active_host_ip,
                    active_host_port,
                    "/lan/room-ws",
                )) {
                    Ok(u) => u,
                    Err(_) => break,
                };
                ws_url
                    .query_pairs_mut()
                    .append_pair("roomId", &expected_room_id)
                    .append_pair("token", &active_token)
                    .append_pair("peerId", &peer_id)
                    .append_pair("name", &nickname)
                    .append_pair("device", &device_name)
                    .append_pair("roundId", &round_id.to_string())
                    .append_pair("lastSeq", &last_seq.to_string());
                if is_spec {
                    ws_url.query_pairs_mut().append_pair("role", "spectator");
                }
                let url_str = ws_url.to_string();

                let connect_res = tokio::time::timeout(
                    connect_timeout,
                    tokio_tungstenite::connect_async(&url_str),
                )
                .await;

                let ws_stream = match connect_res {
                    Ok(Ok((stream, _))) => {
                        reauth_attempted_this_connect = false;
                        stream
                    }
                    Ok(Err(tokio_tungstenite::tungstenite::Error::Http(resp)))
                        if matches!(resp.status().as_u16(), 401 | 403 | 404) =>
                    {
                        let code = resp.status().as_u16();
                        if is_spec && matches!(code, 401 | 403) && !reauth_attempted_this_connect {
                            need_spectator_reauth = true;
                            let now = Instant::now();
                            let deadline = match grace_deadline {
                                Some(d) => d,
                                None => {
                                    let d = now + Duration::from_secs(DISCONNECT_GRACE_SECS);
                                    grace_deadline = Some(d);
                                    engine.emit(
                                        "peer_left",
                                        json!({
                                            "roomId": expected_room_id,
                                            "peerId": self_peer_id,
                                            "seat": my_seat,
                                            "grace": true,
                                        }),
                                    );
                                    d
                                }
                            };
                            if now >= deadline {
                                engine
                                    .finalize_guest_room_closed(
                                        &expected_room_id,
                                        "disconnect_timeout",
                                    )
                                    .await;
                                break;
                            }
                            let delay_ms = RECONNECT_BACKOFF_MS
                                .get(attempt)
                                .copied()
                                .unwrap_or(3000);
                            attempt = attempt.saturating_add(1);
                            let sleep_dur = Duration::from_millis(delay_ms)
                                .min(deadline.saturating_duration_since(now));
                            tokio::time::sleep(sleep_dur).await;
                            continue;
                        }
                        engine
                            .finalize_guest_room_closed(
                                &expected_room_id,
                                &format!("rejected_{code}"),
                            )
                            .await;
                        break;
                    }
                    _ => {
                        let now = Instant::now();
                        let deadline = match grace_deadline {
                            Some(d) => d,
                            None => {
                                let d = now + Duration::from_secs(DISCONNECT_GRACE_SECS);
                                grace_deadline = Some(d);
                                engine.emit(
                                    "peer_left",
                                    json!({
                                        "roomId": expected_room_id,
                                        "peerId": self_peer_id,
                                        "seat": my_seat,
                                        "grace": true,
                                    }),
                                );
                                d
                            }
                        };
                        if now >= deadline {
                            engine
                                .finalize_guest_room_closed(
                                    &expected_room_id,
                                    "disconnect_timeout",
                                )
                                .await;
                            break;
                        }
                        let delay_ms = RECONNECT_BACKOFF_MS
                            .get(attempt)
                            .copied()
                            .unwrap_or(3000);
                        attempt = attempt.saturating_add(1);
                        let sleep_dur =
                            Duration::from_millis(delay_ms).min(deadline.saturating_duration_since(now));
                        tokio::time::sleep(sleep_dur).await;
                        continue;
                    }
                };

                let (mut writer, mut reader) = ws_stream.split();
                let mut ping_ticker = tokio::time::interval(Duration::from_secs(10));
                ping_ticker.tick().await;
                let mut closed_by_host = false;
                let mut channel_dropped = false;

                loop {
                    tokio::select! {
                        _ = ping_ticker.tick() => {
                            let ping = json!({ "type": "ping", "ts": now_ms() }).to_string();
                            if writer.send(WsClientMessage::Text(ping.into())).await.is_err() {
                                break;
                            }
                        }
                        outgoing = rx.recv() => {
                            match outgoing {
                                Some(text) => {
                                    if writer.send(WsClientMessage::Text(text.into())).await.is_err() {
                                        break;
                                    }
                                }
                                None => {
                                    channel_dropped = true;
                                    break;
                                }
                            }
                        }
                        incoming = reader.next() => {
                            match incoming {
                                Some(Ok(WsClientMessage::Text(text))) => {
                                    let raw = text.as_str();
                                    if raw.len() > MAX_WS_MESSAGE_BYTES {
                                        continue;
                                    }
                                    if let Ok(msg) = serde_json::from_str::<Value>(raw) {
                                        if engine.handle_guest_ws_message(&expected_room_id, msg).await {
                                            closed_by_host = true;
                                            break;
                                        }
                                    }
                                }
                                Some(Ok(WsClientMessage::Ping(bytes))) => {
                                    let _ = writer.send(WsClientMessage::Pong(bytes)).await;
                                }
                                Some(Ok(WsClientMessage::Close(_))) | Some(Err(_)) | None => break,
                                _ => {}
                            }
                        }
                    }
                }

                if closed_by_host || channel_dropped {
                    break;
                }

                // 若已被主动 leaveRoom 或切换房间，立即退出不再重连。
                let current_info = {
                    let st = engine.0.state.lock().await;
                    st.room
                        .as_ref()
                        .filter(|r| r.snapshot.room_id == expected_room_id)
                        .map(|r| (r.snapshot.my_seat, r.snapshot.my_role == "spectator"))
                };
                let Some((seat, is_spec_now)) = current_info else {
                    break;
                };
                if is_spec_now {
                    need_spectator_reauth = true;
                }

                // 非预期断线：推 peer_left(grace: true)，进入 20 分钟退避重连窗口。
                grace_deadline = Some(Instant::now() + Duration::from_secs(DISCONNECT_GRACE_SECS));
                attempt = 1;
                engine.emit(
                    "peer_left",
                    json!({
                        "roomId": expected_room_id,
                        "peerId": self_peer_id,
                        "seat": seat,
                        "grace": true,
                        "expiresAt": now_ms().saturating_add(MATCH_RECONNECT_TTL_MS),
                    }),
                );
                tokio::time::sleep(Duration::from_millis(RECONNECT_BACKOFF_MS[0])).await;
            }
        });

        let mut st = self.0.state.lock().await;
        if let Some(room) = &mut st.room {
            if room.snapshot.room_id == room_id {
                room.abort_guest();
                room.guest_tx = Some(tx);
                room.guest_task = Some(handle);
            } else {
                handle.abort();
            }
        } else {
            handle.abort();
        }
    }

    async fn finalize_guest_room_closed(&self, expected_room_id: &str, reason: &str) {
        let packet = {
            let mut st = self.0.state.lock().await;
            let matches = st
                .room
                .as_ref()
                .map(|r| r.snapshot.room_id == expected_room_id)
                .unwrap_or(false);
            if !matches {
                return;
            }
            if let Some(mut room) = st.room.take() {
                // 不在此处调用 abort_guest()，避免从 guest_task 自身触发时自杀导致事件丢失。
                room.guest_tx = None;
                let _ = room.guest_task.take();
            }
            if st.status == "in_game" {
                st.status = "idle".to_owned();
                st.game_key.clear();
            }
            st.rate_limiter.clear();
            build_self_packet(&st, "announce")
        };
        self.send_udp_packet(&packet).await;
        self.emit(
            "room_closed",
            json!({ "roomId": expected_room_id, "reason": reason }),
        );
        self.emit("room_state", json!({ "room": Value::Null }));
        let snap = self.snapshot().await;
        self.emit("state", snap);
        self.notify_tray_changed();
    }

    async fn handle_guest_ws_message(&self, expected_room_id: &str, msg: Value) -> bool {
        let msg_type = msg.get("type").and_then(Value::as_str).unwrap_or("");
        match msg_type {
            "room_state" => {
                if let Some(remote_room) = msg.get("room") {
                    let parsed = serde_json::from_value::<RoomSnapshot>(remote_room.clone()).ok();
                    if let Some(rs) = parsed {
                        let updated = {
                            let mut st = self.0.state.lock().await;
                            let my_id = st.profile.peer_id.clone();
                            if let Some(room) = &mut st.room {
                                if room.snapshot.room_id == expected_room_id {
                                    let mut viewer = normalize_room_for_peer(
                                        rs,
                                        &my_id,
                                        room.snapshot.my_seat,
                                        &room.snapshot.room_token,
                                        &room.snapshot.host_ip,
                                        room.snapshot.host_port,
                                    );
                                    if viewer.phase == "lobby" {
                                        room.reset_round_buffer();
                                        viewer.boss_control = None;
                                    } else if viewer.round_id == room.snapshot.round_id {
                                        // 防止同局内延迟抵达的旧 room_state 回退已收到的权威伪装控制序号。
                                        let incoming_seq = viewer
                                            .boss_control
                                            .as_ref()
                                            .filter(|c| c.round_id == viewer.round_id)
                                            .map(|c| c.control_seq)
                                            .unwrap_or(0);
                                        if let Some(existing) = room
                                            .snapshot
                                            .boss_control
                                            .as_ref()
                                            .filter(|c| c.round_id == viewer.round_id)
                                        {
                                            if incoming_seq < existing.control_seq {
                                                viewer.boss_control = Some(existing.clone());
                                            }
                                        }
                                    } else if viewer
                                        .boss_control
                                        .as_ref()
                                        .is_some_and(|c| c.round_id != viewer.round_id)
                                    {
                                        viewer.boss_control = None;
                                    }
                                    room.round_id = viewer.round_id;
                                    room.snapshot = viewer.clone();
                                    Some(viewer)
                                } else {
                                    None
                                }
                            } else {
                                None
                            }
                        };
                        if let Some(viewer) = updated {
                            self.emit("room_state", json!({ "room": viewer }));
                        }
                    }
                }
            }
            "game_start" => {
                let init_data = msg.get("initData").cloned().unwrap_or(Value::Null);
                let ts = msg
                    .get("ts")
                    .cloned()
                    .unwrap_or_else(|| json!(now_ms()));
                let recovered = msg
                    .get("recovered")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let remote_room = msg
                    .get("room")
                    .and_then(|v| serde_json::from_value::<RoomSnapshot>(v.clone()).ok());
                let msg_round_id = msg.get("roundId").and_then(Value::as_u64);
                let updated = {
                    let mut st = self.0.state.lock().await;
                    let my_id = st.profile.peer_id.clone();
                    let next_room = if let Some(room) = &mut st.room {
                        if room.snapshot.room_id == expected_room_id {
                            let base = remote_room.unwrap_or_else(|| room.snapshot.clone());
                            let next_round_id = msg_round_id.unwrap_or(base.round_id);
                            let mut viewer = normalize_room_for_peer(
                                base,
                                &my_id,
                                room.snapshot.my_seat,
                                &room.snapshot.room_token,
                                &room.snapshot.host_ip,
                                room.snapshot.host_port,
                            );
                            if next_round_id != room.snapshot.round_id
                                || room.snapshot.phase != "playing"
                                || (recovered && viewer.my_role == "spectator")
                            {
                                room.reset_round_buffer();
                            }
                            if viewer
                                .boss_control
                                .as_ref()
                                .is_some_and(|c| c.round_id != next_round_id)
                            {
                                viewer.boss_control = None;
                            }
                            viewer.phase = "playing".to_owned();
                            viewer.round_id = next_round_id;
                            room.round_id = next_round_id;
                            room.force_full_resync = false;
                            room.active_init_data = Some(init_data.clone());
                            let start_ts_u64 = ts.as_u64().unwrap_or_else(now_ms);
                            room.active_start_ts = Some(start_ts_u64);
                            if room.match_started_at == 0 {
                                room.match_started_at = start_ts_u64;
                            }
                            room.snapshot = viewer.clone();
                            let persist_rec = if viewer.my_role != "spectator"
                                && viewer.game_key != "lounge"
                            {
                                let now = now_ms();
                                room.last_disk_flush_ms = now;
                                Some(room.to_persisted_record(
                                    Some("playing"),
                                    None,
                                    now.saturating_add(MATCH_RECONNECT_TTL_MS),
                                    None,
                                    now,
                                ))
                            } else {
                                None
                            };
                            Some((viewer, persist_rec))
                        } else {
                            None
                        }
                    } else {
                        None
                    };
                    if let Some((viewer, persist_rec)) = next_room {
                        st.status = "in_game".to_owned();
                        st.game_key = viewer.game_key.clone();
                        Some((viewer, persist_rec, build_self_packet(&st, "announce")))
                    } else {
                        None
                    }
                };
                if let Some((viewer_room, persist_rec, packet)) = updated {
                    if let Some(rec) = persist_rec {
                        save_match_record_file(&self.0.matches_dir, &rec);
                    }
                    self.send_udp_packet(&packet).await;
                    self.emit(
                        "game_start",
                        json!({
                            "roomId": viewer_room.room_id,
                            "roundId": viewer_room.round_id,
                            "recovered": recovered,
                            "spectator": viewer_room.my_role == "spectator",
                            "gameKey": viewer_room.game_key,
                            "fillWithAi": viewer_room.fill_with_ai,
                            "initData": init_data,
                            "room": viewer_room,
                            "ts": ts,
                        }),
                    );
                    self.emit("room_state", json!({ "room": viewer_room }));
                    self.notify_tray_changed();
                }
            }
            "game_action" => {
                let (should_emit, guest_persist_rec) = {
                    let mut st = self.0.state.lock().await;
                    if let Some(room) = &mut st.room {
                        if room.snapshot.room_id == expected_room_id {
                            let is_boss_stealth =
                                msg.get("actionType").and_then(Value::as_str) == Some("boss_stealth");
                            let from_host = msg
                                .get("fromPeerId")
                                .and_then(Value::as_str)
                                .map(|id| id == room.snapshot.host_peer_id)
                                .unwrap_or(false);
                            // 访客仅采信来自房主本人的全员伪装指令，并同步更新本地快照基线以应对重载。
                            if is_boss_stealth && !from_host {
                                (false, None)
                            } else {
                                let msg_round =
                                    msg.get("roundId").and_then(Value::as_u64).unwrap_or(0);
                                let msg_seq = msg.get("seq").and_then(Value::as_u64).unwrap_or(0);
                                let cur_round = room.snapshot.round_id;
                                let accepted =
                                    if msg_round > 0 && cur_round > 0 && msg_round < cur_round {
                                        false
                                    } else if msg_round == cur_round && msg_seq > 0 {
                                        if msg_seq <= room.last_received_seq {
                                            false
                                        } else {
                                            room.last_received_seq = msg_seq;
                                            true
                                        }
                                    } else {
                                        true
                                    };
                                if accepted && is_boss_stealth {
                                    if let Some(payload) = msg.get("payload") {
                                        let paused =
                                            payload.get("paused").and_then(Value::as_bool);
                                        let control_seq =
                                            payload.get("controlSeq").and_then(Value::as_u64);
                                        let ctrl_round = payload
                                            .get("roundId")
                                            .and_then(Value::as_u64)
                                            .unwrap_or(msg_round);
                                        let ctrl_ts = payload
                                            .get("ts")
                                            .and_then(Value::as_u64)
                                            .or_else(|| msg.get("ts").and_then(Value::as_u64))
                                            .unwrap_or_else(now_ms);
                                        if let (Some(paused), Some(control_seq)) =
                                            (paused, control_seq)
                                        {
                                            if ctrl_round == room.round_id {
                                                let prev_seq = room
                                                    .snapshot
                                                    .boss_control
                                                    .as_ref()
                                                    .filter(|c| c.round_id == room.round_id)
                                                    .map(|c| c.control_seq)
                                                    .unwrap_or(0);
                                                if control_seq > prev_seq {
                                                    room.snapshot.boss_control =
                                                        Some(BossControlState {
                                                            round_id: ctrl_round,
                                                            control_seq,
                                                            paused,
                                                            ts: ctrl_ts,
                                                        });
                                                }
                                            }
                                        }
                                    }
                                }
                                let mut rec_opt = None;
                                if accepted
                                    && room.snapshot.phase == "playing"
                                    && room.snapshot.game_key != "lounge"
                                    && room.snapshot.my_role != "spectator"
                                {
                                    if msg_seq > 0 {
                                        room.record_action(msg_round, msg_seq, msg.to_string());
                                    }
                                    let now = now_ms();
                                    let at = msg.get("actionType").and_then(Value::as_str).unwrap_or("");
                                    let high_freq = is_high_freq_action(at);
                                    if !high_freq
                                        || now.saturating_sub(room.last_disk_flush_ms)
                                            >= DISK_FLUSH_THROTTLE_MS
                                    {
                                        room.last_disk_flush_ms = now;
                                        rec_opt = Some(room.to_persisted_record(
                                            None,
                                            None,
                                            now.saturating_add(MATCH_RECONNECT_TTL_MS),
                                            None,
                                            now,
                                        ));
                                    }
                                }
                                (accepted, rec_opt)
                            }
                        } else {
                            (false, None)
                        }
                    } else {
                        (true, None)
                    }
                };
                if let Some(rec) = guest_persist_rec {
                    save_match_record_file(&self.0.matches_dir, &rec);
                }
                if should_emit {
                    self.emit("game_action", msg);
                }
            }
            "game_end" => {
                let reason = msg
                    .get("reason")
                    .and_then(Value::as_str)
                    .unwrap_or("ended")
                    .to_owned();
                let ts = msg
                    .get("ts")
                    .cloned()
                    .unwrap_or_else(|| json!(now_ms()));
                let msg_round_id = msg.get("roundId").and_then(Value::as_u64);
                let remote_room = msg
                    .get("room")
                    .and_then(|v| serde_json::from_value::<RoomSnapshot>(v.clone()).ok());
                let updated = {
                    let mut st = self.0.state.lock().await;
                    let my_id = st.profile.peer_id.clone();
                    let next_room = if let Some(room) = &mut st.room {
                        if room.snapshot.room_id == expected_room_id {
                            let base = remote_room.unwrap_or_else(|| room.snapshot.clone());
                            let mut viewer = normalize_room_for_peer(
                                base,
                                &my_id,
                                room.snapshot.my_seat,
                                &room.snapshot.room_token,
                                &room.snapshot.host_ip,
                                room.snapshot.host_port,
                            );
                            if let Some(r) = msg_round_id {
                                viewer.round_id = r;
                            }
                            viewer.phase = "lobby".to_owned();
                            let completed_rec = if room.snapshot.phase == "playing"
                                && room.snapshot.game_key != "lounge"
                                && room.snapshot.my_role != "spectator"
                            {
                                let now = now_ms();
                                Some(room.to_persisted_record(
                                    Some("completed"),
                                    Some(reason.clone()),
                                    0,
                                    Some(now),
                                    now,
                                ))
                            } else {
                                None
                            };
                            room.round_id = viewer.round_id;
                            room.reset_round_buffer();
                            room.member_disconnect_deadlines.clear();
                            viewer.boss_control = None;
                            viewer.paused_for_reconnect = None;
                            room.snapshot = viewer.clone();
                            Some((viewer, completed_rec))
                        } else {
                            None
                        }
                    } else {
                        None
                    };
                    if let Some((viewer, completed_rec)) = next_room {
                        if let Some(rec) = completed_rec {
                            save_match_record_file(&self.0.matches_dir, &rec);
                        }
                        if st.status == "in_game" {
                            st.status = "idle".to_owned();
                        }
                        Some((viewer, build_self_packet(&st, "announce")))
                    } else {
                        None
                    }
                };
                if let Some((viewer_room, packet)) = updated {
                    self.send_udp_packet(&packet).await;
                    self.emit(
                        "game_end",
                        json!({
                            "roomId": viewer_room.room_id,
                            "roundId": viewer_room.round_id,
                            "reason": reason,
                            "room": viewer_room,
                            "ts": ts,
                        }),
                    );
                    self.emit("room_state", json!({ "room": viewer_room }));
                    self.notify_tray_changed();
                }
            }
            "peer_left" => {
                self.emit("peer_left", msg);
            }
            "room_closed" => {
                let reason = msg
                    .get("reason")
                    .and_then(Value::as_str)
                    .unwrap_or("host_closed")
                    .to_owned();
                self.finalize_guest_room_closed(expected_room_id, &reason)
                    .await;
                return true;
            }
            "pong" => {}
            _ => {}
        }
        false
    }

    async fn cmd_fill_with_ai(&self, value: &Value) -> Result<Value, String> {
        let fill = value.get("fill").and_then(Value::as_bool).unwrap_or(false);
        let room_snap = {
            let mut st = self.0.state.lock().await;
            let room = st
                .room
                .as_mut()
                .ok_or_else(|| "当前不在房间内".to_owned())?;
            if room.snapshot.my_role != "host" {
                return Err("只有房主可以切换 AI 补位".to_owned());
            }
            room.snapshot.fill_with_ai = fill;
            let snap = room.snapshot.clone();
            room.broadcast_room_state(None);
            snap
        };
        self.emit("room_state", json!({ "room": room_snap }));
        Ok(json!({ "room": room_snap }))
    }

    async fn cmd_start_game(&self, value: &Value) -> Result<Value, String> {
        {
            let st = self.0.state.lock().await;
            validate_nickname(&st.profile.nickname, &self.0.extra_blocklist)?;
        }
        let init_data = value.get("initData").cloned().unwrap_or(Value::Null);
        let (room_snap, start_msg, persist_rec, packet) = {
            let mut st = self.0.state.lock().await;
            let room = st
                .room
                .as_mut()
                .ok_or_else(|| "当前不在房间内".to_owned())?;
            if room.snapshot.my_role != "host" {
                return Err("只有房主可以开始对局".to_owned());
            }
            let connected_real = room.connected_real_count();
            if !room.snapshot.fill_with_ai && connected_real < 2 {
                return Err("至少需要 2 名已连接玩家，或开启 AI 补位".to_owned());
            }
            if room.snapshot.fill_with_ai && connected_real < 1 {
                return Err("房间内没有已连接玩家".to_owned());
            }
            // 支持 lobby 开局以及 playing 状态下联机重开本局：保留已连接真人并按需补齐/复用 AI 座位。
            if room.snapshot.fill_with_ai {
                let taken_real: HashSet<u8> = room
                    .snapshot
                    .members
                    .iter()
                    .filter(|m| !m.is_ai.unwrap_or(false))
                    .map(|m| m.seat)
                    .collect();
                room.snapshot
                    .members
                    .retain(|m| !m.is_ai.unwrap_or(false) || !taken_real.contains(&m.seat));
                let existing_ai: HashSet<u8> = room
                    .snapshot
                    .members
                    .iter()
                    .filter(|m| m.is_ai.unwrap_or(false))
                    .map(|m| m.seat)
                    .collect();
                for seat in 0..room.snapshot.max_players {
                    if !taken_real.contains(&seat) && !existing_ai.contains(&seat) {
                        room.snapshot.members.push(RoomMember {
                            peer_id: format!("ai-seat-{}", seat),
                            nickname: format!("AI 电脑 {}", seat + 1),
                            device_name: "AI 托管".to_owned(),
                            seat,
                            role: "guest".to_owned(),
                            connected: true,
                            is_ai: Some(true),
                            ready: Some(true),
                        });
                    }
                }
                room.snapshot.members.sort_by_key(|m| m.seat);
            } else {
                room.snapshot.members.retain(|m| !m.is_ai.unwrap_or(false));
            }

            room.round_id = room.round_id.saturating_add(1);
            room.snapshot.round_id = room.round_id;
            room.snapshot.phase = "playing".to_owned();
            room.member_disconnect_deadlines.clear();
            room.snapshot.paused_for_reconnect = None;
            room.reset_round_buffer();
            let ts = now_ms();
            room.active_init_data = Some(init_data.clone());
            room.active_start_ts = Some(ts);
            room.match_started_at = ts;
            room.last_disk_flush_ms = ts;
            let persist_rec = if room.snapshot.game_key != "lounge" {
                Some(room.to_persisted_record(
                    Some("playing"),
                    None,
                    ts.saturating_add(MATCH_RECONNECT_TTL_MS),
                    None,
                    ts,
                ))
            } else {
                None
            };
            let snap = room.snapshot.clone();
            let start_payload = json!({
                "type": "game_start",
                "roomId": snap.room_id,
                "roundId": snap.round_id,
                "gameKey": snap.game_key,
                "fillWithAi": snap.fill_with_ai,
                "initData": init_data,
                "room": snap,
                "ts": ts,
            });
            room.broadcast_game_start(&init_data, ts);
            room.broadcast_room_state(None);

            st.status = "in_game".to_owned();
            st.game_key = snap.game_key.clone();
            (snap, start_payload, persist_rec, build_self_packet(&st, "announce"))
        };
        if let Some(rec) = persist_rec {
            save_match_record_file(&self.0.matches_dir, &rec);
        }
        self.send_udp_packet(&packet).await;
        self.emit("game_start", start_msg);
        self.emit("room_state", json!({ "room": room_snap }));
        self.notify_tray_changed();
        Ok(json!({ "room": room_snap }))
    }

    async fn cmd_send_action(&self, value: &Value) -> Result<Value, String> {
        let action_type = value
            .get("actionType")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "缺少 actionType".to_owned())?;
        let payload = value.get("payload").cloned().unwrap_or(Value::Null);
        let target_key = extract_rate_limit_target_key(&payload);

        let (guest_tx_opt, host_boss_result, host_room_snap, retry_targets, retry_ctx, persist_rec) = {
            let mut st = self.0.state.lock().await;
            let my_id = st.profile.peer_id.clone();
            if !st.rate_limiter.allow(&my_id, action_type, target_key) {
                return Ok(json!({ "ok": true, "throttled": true }));
            }
            let room = st
                .room
                .as_mut()
                .ok_or_else(|| "当前不在联机房间内".to_owned())?;
            if room.snapshot.my_role == "spectator" && action_type != "chat" {
                return Err("观战视角为只读模式，不可发送对局操作".to_owned());
            }
            if action_type == "boss_stealth" {
                // 全员伪装只能由房主在普通联机对局中发起，并由 Rust 侧分配单调权威序号（作者：Lethe）。
                if room.snapshot.my_role != "host" {
                    return Err("仅房主可控制全员伪装".to_owned());
                }
                if room.snapshot.phase != "playing" || room.snapshot.game_key == "lounge" {
                    return Err("仅普通联机对局中可操作".to_owned());
                }
                let paused = payload
                    .get("paused")
                    .and_then(Value::as_bool)
                    .ok_or_else(|| "缺少有效的 paused 布尔值".to_owned())?;
                // 在同一状态锁内严格校验房间与回合上下文，防止过期全员伪装请求误改状态或推进动作序号（作者：Lethe）。
                let req_room_id = payload
                    .get("roomId")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty());
                match req_room_id {
                    Some(rid) if rid == room.snapshot.room_id => {}
                    _ => {
                        return Err("房间上下文已变更，忽略过期全员伪装请求".to_owned());
                    }
                }
                let req_round_id = payload.get("roundId").and_then(Value::as_u64);
                match req_round_id {
                    Some(r) if r == room.round_id => {}
                    _ => {
                        return Err("回合上下文已变更，忽略过期全员伪装请求".to_owned());
                    }
                }
                let ts = now_ms();
                let prev_boss_control = room.snapshot.boss_control.clone();
                let ctrl = room.next_boss_control(paused, ts);
                let auth_payload = json!({
                    "paused": ctrl.paused,
                    "controlSeq": ctrl.control_seq,
                    "roundId": ctrl.round_id,
                    "ts": ctrl.ts,
                });
                let seq = room.next_action_seq;
                let msg = json!({
                    "type": "game_action",
                    "roomId": room.snapshot.room_id,
                    "roundId": ctrl.round_id,
                    "seq": seq,
                    "fromPeerId": my_id,
                    "fromSeat": room.snapshot.my_seat,
                    "actionType": action_type,
                    "payload": auth_payload,
                    "ts": ts,
                })
                .to_string();
                if msg.len() > MAX_WS_MESSAGE_BYTES {
                    room.snapshot.boss_control = prev_boss_control;
                    return Err("联机动作数据包过大".to_owned());
                }
                room.next_action_seq = room.next_action_seq.saturating_add(1);
                room.record_action(ctrl.round_id, seq, msg.clone());
                let congested = room.broadcast_raw_checked(&msg, Some(&my_id));
                let targets: Vec<(String, mpsc::Sender<String>, Option<u64>)> = congested
                    .into_iter()
                    .filter_map(|pid| {
                        let tx = room.member_senders.get(&pid)?.clone();
                        let gen = room.member_conn_gen.get(&pid).copied();
                        Some((pid, tx, gen))
                    })
                    .collect();
                let host_snap = room.snapshot.clone();
                let ctx = (room.snapshot.room_id.clone(), room.round_id);
                let rec = if room.snapshot.game_key != "lounge" {
                    room.last_disk_flush_ms = ts;
                    Some(room.to_persisted_record(
                        None,
                        None,
                        ts.saturating_add(MATCH_RECONNECT_TTL_MS),
                        None,
                        ts,
                    ))
                } else {
                    None
                };
                (None, Some(ctrl), Some(host_snap), targets, Some(ctx), rec)
            } else if room.snapshot.my_role == "host" {
                let is_playing = room.snapshot.phase == "playing";
                let round_id = room.round_id;
                let seq = if is_playing { room.next_action_seq } else { 0 };
                let ts = now_ms();
                let msg = json!({
                    "type": "game_action",
                    "roomId": room.snapshot.room_id,
                    "roundId": round_id,
                    "seq": seq,
                    "fromPeerId": my_id,
                    "fromSeat": room.snapshot.my_seat,
                    "actionType": action_type,
                    "payload": payload,
                    "ts": ts,
                })
                .to_string();
                if msg.len() > MAX_WS_MESSAGE_BYTES {
                    return Err("联机动作数据包过大".to_owned());
                }
                let mut rec_opt = None;
                if is_playing {
                    room.next_action_seq = room.next_action_seq.saturating_add(1);
                    room.record_action(round_id, seq, msg.clone());
                    if room.snapshot.game_key != "lounge" {
                        let high_freq = is_high_freq_action(action_type);
                        if !high_freq
                            || ts.saturating_sub(room.last_disk_flush_ms) >= DISK_FLUSH_THROTTLE_MS
                        {
                            room.last_disk_flush_ms = ts;
                            rec_opt = Some(room.to_persisted_record(
                                None,
                                None,
                                ts.saturating_add(MATCH_RECONNECT_TTL_MS),
                                None,
                                ts,
                            ));
                        }
                    }
                }
                room.broadcast_raw(&msg, Some(&my_id));
                (None, None, None, Vec::new(), None, rec_opt)
            } else {
                let msg = json!({
                    "type": "game_action",
                    "actionType": action_type,
                    "payload": payload,
                    "ts": now_ms(),
                })
                .to_string();
                if msg.len() > MAX_WS_MESSAGE_BYTES {
                    return Err("联机动作数据包过大".to_owned());
                }
                let tx = room
                    .guest_tx
                    .clone()
                    .ok_or_else(|| "尚未连接到房主房间通道".to_owned())?;
                (Some((tx, msg)), None, None, Vec::new(), None, None)
            }
        };

        if let Some(rec) = persist_rec {
            save_match_record_file(&self.0.matches_dir, &rec);
        }

        // 队列拥堵时释放锁后先预留通道容量，再持锁复核并同步补发最新 room_state；超时或通道关闭则摘除通道强制重连同步。
        if let Some((expected_room_id, expected_round_id)) = retry_ctx {
            for (pid, tx, expected_gen) in retry_targets {
                let inner = self.0.clone();
                let expected_room_id = expected_room_id.clone();
                tokio::spawn(async move {
                    retry_boss_control_state_or_evict(
                        inner,
                        pid,
                        tx,
                        expected_room_id,
                        expected_round_id,
                        expected_gen,
                        Duration::from_secs(2),
                    )
                    .await;
                });
            }
        }

        if let Some(host_snap) = host_room_snap {
            self.emit("room_state", json!({ "room": host_snap }));
        }
        if let Some(ctrl) = host_boss_result {
            return Ok(json!({ "ok": true, "bossControl": ctrl }));
        }
        if let Some((tx, msg)) = guest_tx_opt {
            tx.try_send(msg)
                .map_err(|_| "房间通道拥堵，请稍后再试".to_owned())?;
        }
        Ok(json!({ "ok": true }))
    }

    /// 主动请求当前局完整恢复（含 initData 与动作历史）。
    /// 房主本机直接重发 recovered game_start/game_action/room_state；访客强断并按 roundId=0/lastSeq=0 重连触发宿主权威补发。
    /// 作者：Lethe；创建日期：2026-12-30。
    async fn cmd_resync_round(&self, value: &Value) -> Result<Value, String> {
        let req_room_id = value
            .get("roomId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "缺少有效的 roomId".to_owned())?;
        let req_round_id = value
            .get("roundId")
            .and_then(Value::as_u64)
            .filter(|r| *r > 0)
            .ok_or_else(|| "缺少有效的 roundId".to_owned())?;

        enum ResyncPlan {
            HostEmit {
                start_val: Value,
                actions: Vec<Value>,
                sentinel_room: RoomSnapshot,
            },
            HostAbort {
                room_snap: RoomSnapshot,
                end_payload: Value,
                packet: DiscoveryPacket,
            },
            SpectatorReconnect {
                host_ip: String,
                host_port: u16,
                room_id: String,
                peer_id: String,
                nickname: String,
                device_name: String,
            },
            GuestReconnect {
                host_ip: String,
                host_port: u16,
                room_id: String,
                room_token: String,
                peer_id: String,
                nickname: String,
                device_name: String,
            },
        }

        let plan = {
            let mut st = self.0.state.lock().await;
            let my_id = st.profile.peer_id.clone();
            let my_nick = st.profile.nickname.clone();
            let my_device = st.device_name.clone();
            let peer_host_opt = st.room.as_ref().and_then(|r| {
                st.peers
                    .get(&r.snapshot.host_peer_id)
                    .map(|p| (p.ip.clone(), p.signal_port))
            });
            let room = st
                .room
                .as_mut()
                .ok_or_else(|| "当前不在房间内".to_owned())?;
            if room.snapshot.room_id != req_room_id || room.round_id != req_round_id {
                return Err("房间或回合上下文已变更，忽略过期重同步请求".to_owned());
            }
            if room.snapshot.phase != "playing" || room.snapshot.game_key == "lounge" {
                return Err("当前不处于可恢复的对局中".to_owned());
            }
            if let Some((new_ip, new_port)) = peer_host_opt {
                if !new_ip.is_empty() && new_port > 0 {
                    room.snapshot.host_ip = new_ip;
                    room.snapshot.host_port = new_port;
                }
            }
            if room.snapshot.my_role == "host" {
                // 若房主刚重开插件窗口恢复对局，顺便把房主自身标记回已连接并刷新等待态。
                let mut host_reconnected = false;
                if let Some(m) = room
                    .snapshot
                    .members
                    .iter_mut()
                    .find(|m| m.peer_id == my_id)
                {
                    if !m.connected {
                        m.connected = true;
                        host_reconnected = true;
                    }
                }
                if room.member_disconnect_deadlines.remove(&my_id).is_some() || host_reconnected {
                    room.recompute_reconnect_wait();
                    room.broadcast_room_state(None);
                }
                if !room.action_log_truncated {
                    let start_val: Value =
                        serde_json::from_str(&room.build_game_start_for_peer(&my_id, true))
                            .map_err(|e| format!("序列化恢复开局帧失败：{e}"))?;
                    let mut actions = Vec::new();
                    for raw in room.collect_replay_after(0) {
                        if let Ok(mut parsed) = serde_json::from_str::<Value>(&raw) {
                            if let Some(obj) = parsed.as_object_mut() {
                                obj.insert("replayed".to_owned(), json!(true));
                            }
                            actions.push(parsed);
                        }
                    }
                    ResyncPlan::HostEmit {
                        start_val,
                        actions,
                        sentinel_room: room.snapshot.clone(),
                    }
                } else {
                    let ts = now_ms();
                    let (aborted_snap, end_payload) =
                        room.abort_unrecoverable_round("resync_failed", ts, None);
                    if st.status == "in_game" {
                        st.status = "idle".to_owned();
                    }
                    ResyncPlan::HostAbort {
                        room_snap: aborted_snap,
                        end_payload,
                        packet: build_self_packet(&st, "announce"),
                    }
                }
            } else if room.snapshot.my_role == "spectator" {
                room.force_full_resync = true;
                room.last_received_seq = 0;
                room.abort_guest();
                ResyncPlan::SpectatorReconnect {
                    host_ip: room.snapshot.host_ip.clone(),
                    host_port: room.snapshot.host_port,
                    room_id: room.snapshot.room_id.clone(),
                    peer_id: my_id,
                    nickname: my_nick,
                    device_name: my_device,
                }
            } else {
                room.force_full_resync = true;
                room.last_received_seq = 0;
                room.abort_guest();
                ResyncPlan::GuestReconnect {
                    host_ip: room.snapshot.host_ip.clone(),
                    host_port: room.snapshot.host_port,
                    room_id: room.snapshot.room_id.clone(),
                    room_token: room.snapshot.room_token.clone(),
                    peer_id: my_id,
                    nickname: my_nick,
                    device_name: my_device,
                }
            }
        };

        match plan {
            ResyncPlan::HostEmit {
                start_val,
                actions,
                sentinel_room,
            } => {
                self.emit("game_start", start_val);
                for act in actions {
                    self.emit("game_action", act);
                }
                self.emit("room_state", json!({ "room": sentinel_room }));
                Ok(json!({ "ok": true, "mode": "host_emit" }))
            }
            ResyncPlan::HostAbort {
                room_snap,
                end_payload,
                packet,
            } => {
                self.send_udp_packet(&packet).await;
                self.emit("game_end", end_payload);
                self.emit("room_state", json!({ "room": room_snap }));
                self.notify_tray_changed();
                Ok(json!({ "ok": false, "mode": "aborted", "reason": "resync_failed" }))
            }
            ResyncPlan::SpectatorReconnect {
                host_ip,
                host_port,
                room_id,
                peer_id,
                nickname,
                device_name,
            } => {
                // 兼容旧版宿主（旧 WS 关闭时会删除 spectator_auth），先断开旧连接并重新签发观战凭证再重连。
                tokio::time::sleep(Duration::from_millis(50)).await;
                let new_token = match self
                    .reissue_spectator_token(
                        &host_ip,
                        host_port,
                        &room_id,
                        &peer_id,
                        &nickname,
                        &device_name,
                        Duration::from_secs(6),
                    )
                    .await
                {
                    SpectatorReauthResult::Token(token) => token,
                    SpectatorReauthResult::Rejected(code) => {
                        self.finalize_guest_room_closed(&room_id, &format!("rejected_{code}"))
                            .await;
                        return Ok(json!({
                            "ok": false,
                            "mode": "aborted",
                            "reason": "spectate_rejected"
                        }));
                    }
                    SpectatorReauthResult::Transient(err) => return Err(err),
                };
                let still_valid = {
                    let mut st = self.0.state.lock().await;
                    if let Some(room) = st.room.as_mut() {
                        if room.snapshot.room_id == req_room_id
                            && room.round_id == req_round_id
                            && room.snapshot.my_role == "spectator"
                        {
                            room.snapshot.room_token = new_token.clone();
                            true
                        } else {
                            false
                        }
                    } else {
                        false
                    }
                };
                if !still_valid {
                    self.leave_spectator_best_effort(
                        &host_ip,
                        host_port,
                        &room_id,
                        &peer_id,
                        &new_token,
                    )
                    .await;
                    return Err("房间或回合上下文已变更，忽略过期重同步请求".to_owned());
                }
                self.start_guest_ws_client(
                    host_ip,
                    host_port,
                    room_id,
                    new_token,
                    peer_id,
                    nickname,
                    device_name,
                )
                .await;
                Ok(json!({ "ok": true, "mode": "spectator_reconnect" }))
            }
            ResyncPlan::GuestReconnect {
                host_ip,
                host_port,
                room_id,
                room_token,
                peer_id,
                nickname,
                device_name,
            } => {
                self.start_guest_ws_client(
                    host_ip,
                    host_port,
                    room_id,
                    room_token,
                    peer_id,
                    nickname,
                    device_name,
                )
                .await;
                Ok(json!({ "ok": true, "mode": "guest_reconnect" }))
            }
        }
    }

    async fn cmd_end_game(&self, value: &Value) -> Result<Value, String> {
        let reason = value
            .get("reason")
            .and_then(Value::as_str)
            .unwrap_or("ended")
            .to_owned();
        let (room_snap, end_msg, completed_rec, packet) = {
            let mut st = self.0.state.lock().await;
            let room = st
                .room
                .as_mut()
                .ok_or_else(|| "当前不在房间内".to_owned())?;
            if room.snapshot.my_role != "host" {
                return Err("只有房主可以结束对局".to_owned());
            }
            room.snapshot.phase = "lobby".to_owned();
            // 回到大厅前先将完整对局记录以 completed 态落盘，供后续回溯战局记录。
            let ts = now_ms();
            let completed_rec = if room.snapshot.phase == "lobby"
                && room.snapshot.game_key != "lounge"
                && room.active_init_data.is_some()
            {
                Some(room.to_persisted_record(
                    Some("completed"),
                    Some(reason.clone()),
                    0,
                    Some(ts),
                    ts,
                ))
            } else {
                None
            };
            // 回到大厅后清理临时 AI 成员与本局动作缓冲，确保后续仍可正常邀请真人入座。
            room.snapshot.members.retain(|m| !m.is_ai.unwrap_or(false));
            room.member_disconnect_deadlines.clear();
            room.snapshot.paused_for_reconnect = None;
            room.reset_round_buffer();
            let snap = room.snapshot.clone();
            let end_payload = json!({
                "type": "game_end",
                "roomId": snap.room_id,
                "roundId": snap.round_id,
                "reason": reason,
                "room": snap,
                "ts": ts,
            });
            room.broadcast_game_end(&reason, ts);
            room.broadcast_room_state(None);

            if st.status == "in_game" {
                st.status = "idle".to_owned();
            }
            (snap, end_payload, completed_rec, build_self_packet(&st, "announce"))
        };
        if let Some(rec) = completed_rec {
            save_match_record_file(&self.0.matches_dir, &rec);
        }
        self.send_udp_packet(&packet).await;
        self.emit("game_end", end_msg);
        self.emit("room_state", json!({ "room": room_snap }));
        self.notify_tray_changed();
        Ok(json!({ "room": room_snap }))
    }

    /// 探测指定局域网节点当前是否正在主持可观战房间。
    async fn cmd_get_peer_room_info(&self, value: &Value) -> Result<Value, String> {
        let host = value
            .get("host")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "缺少节点 IP".to_owned())?;
        let port = value
            .get("port")
            .and_then(Value::as_u64)
            .unwrap_or(SIGNAL_PORT as u64) as u16;
        let ip = parse_ip_flexible(host).ok_or_else(|| "节点 IP 格式无效".to_owned())?;
        if !is_lan_ip(ip) {
            return Err("仅允许访问局域网节点".to_owned());
        }
        let url = format_http_url(&ip.to_string(), port, "/lan/info");
        let resp = self
            .0
            .http_client
            .get(url)
            .send()
            .await
            .map_err(|e| format!("无法连接目标节点：{e}"))?;
        if !resp.status().is_success() {
            return Err(format!("目标节点返回 HTTP {}", resp.status().as_u16()));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|_| "目标节点返回格式无效".to_owned())?;
        Ok(json!({ "info": body, "room": body.get("room").cloned().unwrap_or(Value::Null) }))
    }

    /// 以只读观战视角加入指定房主的局域网房间。
    async fn cmd_get_economy_ledger(&self) -> Result<Value, String> {
        self.flush_loan_operations().await;
        let now = now_ms();
        let st = self.0.state.lock().await;
        let overdue_count = st
            .ledger
            .loans
            .iter()
            .filter(|l| l.borrower_peer_id == st.profile.peer_id && is_loan_overdue(l, now))
            .count();
        Ok(json!({
            "balance": st.ledger.balance,
            "loans": st.ledger.loans,
            "overdueCount": overdue_count,
            "hasOverdue": overdue_count > 0,
        }))
    }

    async fn cmd_sync_economy_balance(&self, value: &Value) -> Result<Value, String> {
        let raw_balance = value
            .get("balance")
            .and_then(Value::as_i64)
            .ok_or_else(|| "缺少有效的余额数值 balance".to_owned())?;
        let clamped = raw_balance.clamp(DEBT_LIMIT, MAX_BALANCE);
        {
            let mut st = self.0.state.lock().await;
            st.ledger.balance = clamped;
            if let Some(match_id) = value.get("completedMatchId").and_then(Value::as_str).filter(|id| !id.is_empty() && id.len() <= 160) {
                let my_id = st.profile.peer_id.clone();
                for loan in &mut st.ledger.loans {
                    if loan.borrower_peer_id == my_id && loan.status == "active" && loan.last_completed_match != match_id {
                        loan.rounds_elapsed = loan.rounds_elapsed.saturating_add(1);
                        loan.last_completed_match = match_id.to_owned();
                        let mut body = json!({ "loanId": loan.loan_id, "senderPeerId": my_id,
                            "action": "rounds", "roundsElapsed": loan.rounds_elapsed });
                        let lender_id = loan.lender_peer_id.clone();
                        queue_loan_operation(loan, "/lan/loan/repay", &lender_id, &mut body);
                    }
                }
            }
            save_ledger(&self.0.ledger_path, &mut st.ledger)?;
        }
        self.flush_loan_operations().await;
        Ok(json!({ "ok": true, "balance": clamped }))
    }

    async fn cmd_request_loan(&self, value: &Value) -> Result<Value, String> {
        self.flush_loan_operations().await;
        let lender_peer_id = value
            .get("lenderPeerId")
            .and_then(Value::as_str)
            .map(|s| sanitize_short(s, 64))
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "缺少出借方标识 lenderPeerId".to_owned())?;
        let amount = value
            .get("amount")
            .and_then(Value::as_i64)
            .filter(|a| (1..=MAX_LOAN_AMOUNT).contains(a))
            .ok_or_else(|| format!("借款金额需在 1~{MAX_LOAN_AMOUNT} 之间"))?;
        let note = value
            .get("note")
            .and_then(Value::as_str)
            .map(|s| sanitize_short(s, 80))
            .unwrap_or_default();

        let (my_id, my_nick, target_ip, target_port, fallback_lender_name) = {
            let st = self.0.state.lock().await;
            if st.ledger.balance >= 0 {
                return Err("当前余额非负，无需发起借款申请".to_owned());
            }
            validate_nickname(&st.profile.nickname, &self.0.extra_blocklist)?;
            if st.ledger.loans.iter().any(|l| l.borrower_peer_id == st.profile.peer_id && (l.status == "pending" || is_loan_overdue(l, now_ms()))) {
                return Err("存在待审批或逾期借款，请先处理".to_owned());
            }
            if lender_peer_id == st.profile.peer_id {
                return Err("不能向自己发起借款".to_owned());
            }
            let (host, port, name) = if let Some(peer) = st.peers.get(&lender_peer_id) {
                (peer.ip.clone(), peer.signal_port, peer.nickname.clone())
            } else {
                let h = value
                    .get("lenderHost")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or_default()
                    .to_owned();
                let p = value
                    .get("lenderPort")
                    .and_then(Value::as_u64)
                    .filter(|p| (1..=65535).contains(p))
                    .map(|p| p as u16)
                    .unwrap_or(SIGNAL_PORT);
                (h, p, "队友".to_owned())
            };
            let ip = parse_ip_flexible(&host).ok_or_else(|| "出借方不在线或缺少有效 IP".to_owned())?;
            if !is_lan_ip(ip) {
                return Err("仅允许向局域网队友发起借款".to_owned());
            }
            (
                st.profile.peer_id.clone(),
                st.profile.nickname.clone(),
                ip.to_canonical().to_string(),
                port,
                name,
            )
        };

        let loan_id = Uuid::new_v4().to_string();
        let auth_token = Uuid::new_v4().to_string();
        let _ = (target_ip, target_port);
        let lender_name = fallback_lender_name;
        let now = now_ms();
        let mut record = LoanRecord {
            auth_token,
            received_operations: Vec::new(),
            pending_operations: Vec::new(),
            loan_id,
            borrower_peer_id: my_id,
            borrower_name: my_nick,
            lender_peer_id,
            lender_name,
            principal: amount,
            interest_rate: 0,
            total_due: amount,
            remaining: amount,
            repay_mode: "days".to_owned(),
            repay_days: None,
            repay_rounds: None,
            rounds_elapsed: 0,
            last_completed_match: String::new(),
            paid_total: 0,
            created_at: now,
            repay_due_at: None,
            status: "pending".to_owned(),
            note,
            pending_sync: false,
            updated_at: now,
        };
        let mut body = json!({ "loanId": record.loan_id, "authToken": record.auth_token,
            "borrowerPeerId": record.borrower_peer_id, "borrowerName": record.borrower_name,
            "amount": record.principal, "note": record.note });
        let lender_id = record.lender_peer_id.clone();
        queue_loan_operation(&mut record, "/lan/loan/request", &lender_id, &mut body);
        {
            let mut st = self.0.state.lock().await;
            upsert_loan(&mut st.ledger.loans, record.clone());
            save_ledger(&self.0.ledger_path, &mut st.ledger)?;
        }
        self.flush_loan_operations().await;
        let record = {
            let st = self.0.state.lock().await;
            st.ledger.loans.iter().find(|l| l.loan_id == record.loan_id).cloned().unwrap_or(record)
        };
        self.emit("loan_updated", json!({ "loan": record }));
        if record.status == "rejected" { return Err("借款申请被拒绝，或对方宿主不支持安全借贷".to_owned()); }
        Ok(json!({ "ok": true, "loan": record }))
    }

    async fn cmd_decide_loan(&self, value: &Value) -> Result<Value, String> {
        self.flush_loan_operations().await;
        let loan_id = value
            .get("loanId")
            .and_then(Value::as_str)
            .filter(|s| is_safe_room_id(s))
            .ok_or_else(|| "缺少有效的 loanId".to_owned())?;
        let decision = value
            .get("decision")
            .and_then(Value::as_str)
            .filter(|s| matches!(*s, "approve" | "reject"))
            .ok_or_else(|| "decision 仅支持 approve 或 reject".to_owned())?;
        let req_amount = value.get("amount").and_then(Value::as_i64);
        let req_mode = value.get("repayMode").and_then(Value::as_str);
        let req_days = value
            .get("repayDays")
            .and_then(Value::as_u64)
            .map(|n| u32::try_from(n).map_err(|_| "数值超出范围".to_owned())).transpose()?;
        let req_rounds = value
            .get("repayRounds")
            .and_then(Value::as_u64)
            .map(|n| u32::try_from(n).map_err(|_| "数值超出范围".to_owned())).transpose()?;
        let req_rate = value
            .get("interestRate")
            .and_then(Value::as_u64)
            .map(|n| u8::try_from(n).map_err(|_| "数值超出范围".to_owned())).transpose()?;

        let now = now_ms();
        let (updated_loan, my_id, target_opt, req_body) = {
            let mut st = self.0.state.lock().await;
            let my_id = st.profile.peer_id.clone();
            let available_balance = st.ledger.balance;
            let loan = st
                .ledger
                .loans
                .iter_mut()
                .find(|l| l.loan_id == loan_id)
                .ok_or_else(|| "未找到对应的借款记录".to_owned())?;
            if loan.lender_peer_id != my_id {
                return Err("只有出借方可以审批该借款申请".to_owned());
            }
            if loan.auth_token.is_empty() { return Err("旧借款缺少安全凭据，请重新申请".to_owned()); }
            if loan.status != "pending" {
                return Err("该借款申请已处理，无法重复操作".to_owned());
            }

            let mut body = json!({
                "loanId": loan_id,
                "lenderPeerId": my_id,
                "decision": decision,
            });
            if decision == "reject" {
                loan.status = "rejected".to_owned();
                loan.updated_at = now;
            } else {
                let (principal, interest_rate, repay_mode, repay_days, repay_rounds, repay_due_at) =
                    validate_loan_terms(
                        req_amount.unwrap_or(loan.principal),
                        req_rate.unwrap_or(0),
                        req_mode.unwrap_or("days"),
                        req_days,
                        req_rounds,
                        now,
                    )?;
                if principal != loan.principal || available_balance < principal {
                    return Err("放贷金额不可变更且余额必须充足".to_owned());
                }
                let total_due = calc_total_due(principal, interest_rate);
                loan.principal = principal;
                loan.interest_rate = interest_rate;
                loan.total_due = total_due;
                loan.remaining = total_due;
                loan.repay_mode = repay_mode.clone();
                loan.repay_days = repay_days;
                loan.repay_rounds = repay_rounds;
                loan.repay_due_at = repay_due_at;
                loan.status = "active".to_owned();
                loan.updated_at = now;
                body["amount"] = json!(principal);
                body["interestRate"] = json!(interest_rate);
                body["repayMode"] = json!(repay_mode);
                body["repayDueAt"] = json!(repay_due_at);
                if let Some(d) = repay_days {
                    body["repayDays"] = json!(d);
                }
                if let Some(r) = repay_rounds {
                    body["repayRounds"] = json!(r);
                }
            }
            let borrower_id = loan.borrower_peer_id.clone();
            queue_loan_operation(loan, "/lan/loan/decision", &borrower_id, &mut body);
            let snapshot = loan.clone();
            if decision == "approve" { st.ledger.balance -= snapshot.principal; }
            save_ledger(&self.0.ledger_path, &mut st.ledger)?;
            let target = st
                .peers
                .get(&borrower_id)
                .map(|p| (p.ip.clone(), p.signal_port));
            (snapshot, my_id, target, body)
        };

        let _ = my_id;
        let _ = (target_opt, req_body);
        self.flush_loan_operations().await;
        let final_loan = {
            let mut st = self.0.state.lock().await;
            if let Some(l) = st.ledger.loans.iter_mut().find(|l| l.loan_id == loan_id) {
                l.pending_sync = !l.pending_operations.is_empty();
                let snap = l.clone();
                save_ledger(&self.0.ledger_path, &mut st.ledger)?;
                snap
            } else {
                updated_loan
            }
        };
        let synced = !final_loan.pending_sync;
        self.emit("loan_updated", json!({ "loan": final_loan }));
        Ok(json!({ "ok": true, "loan": final_loan, "synced": synced }))
    }

    async fn cmd_repay_loan(&self, value: &Value) -> Result<Value, String> {
        self.flush_loan_operations().await;
        let loan_id = value
            .get("loanId")
            .and_then(Value::as_str)
            .filter(|s| is_safe_room_id(s))
            .ok_or_else(|| "缺少有效的 loanId".to_owned())?;
        let amount = value
            .get("amount")
            .and_then(Value::as_i64)
            .filter(|a| *a > 0)
            .ok_or_else(|| "还款金额必须大于 0".to_owned())?;

        let now = now_ms();
        let (paid, target_opt, req_body, local_snap) = {
            let mut st = self.0.state.lock().await;
            let my_id = st.profile.peer_id.clone();
            let available_balance = st.ledger.balance;
            let loan = st
                .ledger
                .loans
                .iter_mut()
                .find(|l| l.loan_id == loan_id)
                .ok_or_else(|| "未找到对应的借款记录".to_owned())?;
            if loan.borrower_peer_id != my_id {
                return Err("只有借款方可以发起还款".to_owned());
            }
            if loan.auth_token.is_empty() { return Err("旧借款缺少安全凭据，无法通过新协议操作".to_owned()); }
            if loan.status != "active" {
                return Err("仅生效中的借款支持还款".to_owned());
            }
            let pay = amount.min(loan.remaining);
            if pay <= 0 || available_balance < pay {
                return Err("余额不足，无法还款".to_owned());
            }
            loan.paid_total = loan.total_due - loan.remaining + pay;
            loan.remaining = loan.remaining.saturating_sub(pay);
            if loan.remaining == 0 {
                loan.status = "repaid".to_owned();
            }
            loan.updated_at = now;
            let mut body = json!({
                "loanId": loan_id,
                "amount": pay,
                "paidTotal": loan.paid_total,
                "senderPeerId": my_id,
            });
            let lender_id = loan.lender_peer_id.clone();
            queue_loan_operation(loan, "/lan/loan/repay", &lender_id, &mut body);
            let snap = loan.clone();
            st.ledger.balance -= pay;
            save_ledger(&self.0.ledger_path, &mut st.ledger)?;
            let target = st
                .peers
                .get(&lender_id)
                .map(|p| (p.ip.clone(), p.signal_port));

            (pay, target, body, snap)
        };
        let _ = paid;

        let _ = (target_opt, req_body);
        self.flush_loan_operations().await;
        let final_loan = {
            let mut st = self.0.state.lock().await;
            if let Some(l) = st.ledger.loans.iter_mut().find(|l| l.loan_id == loan_id) {
                l.pending_sync = !l.pending_operations.is_empty();
                let snap = l.clone();
                save_ledger(&self.0.ledger_path, &mut st.ledger)?;
                snap
            } else {
                local_snap
            }
        };
        let synced = !final_loan.pending_sync;
        self.emit("loan_updated", json!({ "loan": final_loan }));
        Ok(json!({ "ok": true, "loan": final_loan, "synced": synced }))
    }

    async fn cmd_forgive_loan(&self, value: &Value) -> Result<Value, String> {
        self.flush_loan_operations().await;
        let loan_id = value
            .get("loanId")
            .and_then(Value::as_str)
            .filter(|s| is_safe_room_id(s))
            .ok_or_else(|| "缺少有效的 loanId".to_owned())?;
        let now = now_ms();
        let (target_opt, req_body, local_snap) = {
            let mut st = self.0.state.lock().await;
            let my_id = st.profile.peer_id.clone();
            let loan = st
                .ledger
                .loans
                .iter_mut()
                .find(|l| l.loan_id == loan_id)
                .ok_or_else(|| "未找到对应的借款记录".to_owned())?;
            if loan.lender_peer_id != my_id {
                return Err("只有出借方可以免除债务".to_owned());
            }
            if loan.auth_token.is_empty() { return Err("旧借款缺少安全凭据，无法通过新协议操作".to_owned()); }
            if loan.status != "active" {
                return Err("仅生效中的借款可以免除".to_owned());
            }
            loan.remaining = 0;
            let mut body = json!({
                "loanId": loan_id,
                "senderPeerId": my_id,
                "action": "forgive",
            });
            loan.status = "forgiven".to_owned();
            loan.updated_at = now;
            let borrower_id = loan.borrower_peer_id.clone();
            queue_loan_operation(loan, "/lan/loan/repay", &borrower_id, &mut body);
            let snap = loan.clone();

            save_ledger(&self.0.ledger_path, &mut st.ledger)?;
            let target = st
                .peers
                .get(&borrower_id)
                .map(|p| (p.ip.clone(), p.signal_port));

            (target, body, snap)
        };
        let _ = (target_opt, req_body);
        self.flush_loan_operations().await;
        let final_loan = {
            let mut st = self.0.state.lock().await;
            if let Some(l) = st.ledger.loans.iter_mut().find(|l| l.loan_id == loan_id) {
                l.pending_sync = !l.pending_operations.is_empty();
                let snap = l.clone();
                save_ledger(&self.0.ledger_path, &mut st.ledger)?;
                snap
            } else {
                local_snap
            }
        };
        let synced = !final_loan.pending_sync;
        self.emit("loan_updated", json!({ "loan": final_loan }));
        Ok(json!({ "ok": true, "loan": final_loan, "synced": synced }))
    }

    async fn cmd_extend_loan(&self, value: &Value) -> Result<Value, String> {
        self.flush_loan_operations().await;
        let loan_id = value
            .get("loanId")
            .and_then(Value::as_str)
            .filter(|s| is_safe_room_id(s))
            .ok_or_else(|| "缺少有效的 loanId".to_owned())?;
        let extra_days = value
            .get("extraDays")
            .and_then(Value::as_u64)
            .map(|n| u32::try_from(n).map_err(|_| "数值超出范围".to_owned())).transpose()?;
        let extra_rounds = value
            .get("extraRounds")
            .and_then(Value::as_u64)
            .map(|n| u32::try_from(n).map_err(|_| "数值超出范围".to_owned())).transpose()?;
        let now = now_ms();
        let (target_opt, req_body, local_snap) = {
            let mut st = self.0.state.lock().await;
            let my_id = st.profile.peer_id.clone();
            let loan = st
                .ledger
                .loans
                .iter_mut()
                .find(|l| l.loan_id == loan_id)
                .ok_or_else(|| "未找到对应的借款记录".to_owned())?;
            if loan.lender_peer_id != my_id {
                return Err("只有出借方可以展期".to_owned());
            }
            if loan.auth_token.is_empty() { return Err("旧借款缺少安全凭据，无法通过新协议操作".to_owned()); }
            if loan.status != "active" {
                return Err("仅生效中的借款可以展期".to_owned());
            }
            let mut body = json!({
                "loanId": loan_id,
                "senderPeerId": my_id,
                "action": "extend",
            });
            apply_loan_extension(loan, extra_days, extra_rounds, now)?;
            body["repayDays"] = json!(loan.repay_days);
            body["repayDueAt"] = json!(loan.repay_due_at);
            body["repayRounds"] = json!(loan.repay_rounds);
            if let Some(d) = extra_days {
                body["extraDays"] = json!(d);
            }
            if let Some(r) = extra_rounds {
                body["extraRounds"] = json!(r);
            }
            let borrower_id = loan.borrower_peer_id.clone();
            queue_loan_operation(loan, "/lan/loan/repay", &borrower_id, &mut body);
            let snap = loan.clone();

            save_ledger(&self.0.ledger_path, &mut st.ledger)?;
            let target = st
                .peers
                .get(&borrower_id)
                .map(|p| (p.ip.clone(), p.signal_port));
            (target, body, snap)
        };
        let _ = (target_opt, req_body);
        self.flush_loan_operations().await;
        let final_loan = {
            let mut st = self.0.state.lock().await;
            if let Some(l) = st.ledger.loans.iter_mut().find(|l| l.loan_id == loan_id) {
                l.pending_sync = !l.pending_operations.is_empty();
                let snap = l.clone();
                save_ledger(&self.0.ledger_path, &mut st.ledger)?;
                snap
            } else {
                local_snap
            }
        };
        let synced = !final_loan.pending_sync;
        self.emit("loan_updated", json!({ "loan": final_loan }));
        Ok(json!({ "ok": true, "loan": final_loan, "synced": synced }))
    }

    async fn flush_loan_operations(&self) {
        let Ok(_guard) = self.0.loan_flush_lock.try_lock() else { return; };
        let pending = {
            let st = self.0.state.lock().await;
            st.ledger.loans.iter().flat_map(|l| l.pending_operations.clone()).collect::<Vec<_>>()
        };
        let mut failed_peers = HashSet::new();
        for op in pending {
            let peer_id = op["peerId"].as_str().unwrap_or_default();
            if failed_peers.contains(peer_id) { continue; }
            let target = {
                let st = self.0.state.lock().await;
                st.peers.get(peer_id).map(|p| (p.ip.clone(), p.signal_port))
            };
            let delivery = if let Some((ip, port)) = target {
                self.post_loan_json(&ip, port, op["path"].as_str().unwrap_or_default(), &op["body"]).await
            } else { None };
            if delivery != Some(true) {
                // 明确拒绝的申请不能永远占据待审批席位；超时与临时离线继续保留补偿。
                if delivery == Some(false) && op["path"] == "/lan/loan/request" {
                    let mut st = self.0.state.lock().await;
                    if let Some(l) = st.ledger.loans.iter_mut().find(|l| l.loan_id == op["body"]["loanId"].as_str().unwrap_or_default()) {
                        if l.status == "pending" { l.status = "rejected".to_owned(); }
                        l.pending_operations.retain(|p| p["body"]["operationId"] != op["body"]["operationId"]);
                        l.pending_sync = !l.pending_operations.is_empty();
                        if save_ledger(&self.0.ledger_path, &mut st.ledger).is_err() { break; }
                    }
                }
                failed_peers.insert(peer_id.to_owned());
                continue;
            }
            let mut st = self.0.state.lock().await;
            if let Some(l) = st.ledger.loans.iter_mut().find(|l| l.loan_id == op["body"]["loanId"].as_str().unwrap_or_default()) {
                l.pending_operations.retain(|p| p["body"]["operationId"] != op["body"]["operationId"]);
                l.pending_sync = !l.pending_operations.is_empty();
                if save_ledger(&self.0.ledger_path, &mut st.ledger).is_err() { break; }
            }
        }
    }

    async fn post_loan_json(&self, host: &str, port: u16, path: &str, body: &Value) -> Option<bool> {
        let Some(ip) = parse_ip_flexible(host) else {
            return Some(false);
        };
        if !is_lan_ip(ip) {
            return Some(false);
        }
        let url = format_http_url(&ip.to_canonical().to_string(), port, path);
        match self.0.http_client.post(url).json(body).send().await {
            Ok(resp) if resp.status().is_success() => resp.json::<Value>().await.ok().map(|v| v["ok"] == true),
            Ok(resp) if matches!(resp.status().as_u16(), 400 | 404 | 409 | 422) => Some(false),
            Ok(_) | Err(_) => None,
        }
    }

    async fn cmd_spectate_room(&self, value: &Value) -> Result<Value, String> {
        let peer_id_opt = value
            .get("peerId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let (host_ip, host_port) = {
            let st = self.0.state.lock().await;
            if let Some(pid) = &peer_id_opt {
                if let Some(p) = st.peers.get(pid) {
                    (p.ip.clone(), p.signal_port)
                } else {
                    let h = value
                        .get("host")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or_default()
                        .to_owned();
                    let port = value
                        .get("port")
                        .and_then(Value::as_u64)
                        .unwrap_or(SIGNAL_PORT as u64) as u16;
                    (h, port)
                }
            } else {
                let h = value
                    .get("host")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or_default()
                    .to_owned();
                let port = value
                    .get("port")
                    .and_then(Value::as_u64)
                    .unwrap_or(SIGNAL_PORT as u64) as u16;
                (h, port)
            }
        };
        let ip = parse_ip_flexible(&host_ip).ok_or_else(|| "缺少有效的房主 IP".to_owned())?;
        if !is_lan_ip(ip) {
            return Err("仅允许观战局域网房间".to_owned());
        }
        let target_room_id = value
            .get("roomId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();

        let (my_id, my_nick, my_dev) = {
            let st = self.0.state.lock().await;
            if let Err(err) = validate_nickname(&st.profile.nickname, &self.0.extra_blocklist) {
                return Err(format!("请先修改为合规中文昵称后再观战：{err}"));
            }
            (
                st.profile.peer_id.clone(),
                st.profile.nickname.clone(),
                st.device_name.clone(),
            )
        };
        let req_url = format_http_url(&ip.to_string(), host_port, "/lan/spectate");
        let resp = self
            .0
            .http_client
            .post(req_url)
            .json(&json!({
                "peerId": my_id,
                "nickname": my_nick,
                "deviceName": my_dev,
                "roomId": target_room_id,
            }))
            .send()
            .await
            .map_err(|e| format!("连接房主观战接口失败：{e}"))?;
        let status = resp.status();
        let body: Value = resp
            .json()
            .await
            .map_err(|_| "观战响应解析失败".to_owned())?;
        if !status.is_success() || !body.get("ok").and_then(Value::as_bool).unwrap_or(false) {
            let err = body
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("房主拒绝观战或房间不存在");
            return Err(err.to_owned());
        }
        let room_token = body
            .get("roomToken")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "缺少观战凭证".to_owned())?
            .to_owned();
        let mut snapshot: RoomSnapshot = body
            .get("room")
            .cloned()
            .ok_or_else(|| "缺少房间快照".to_owned())
            .and_then(|v| serde_json::from_value(v).map_err(|e| format!("房间快照解析失败：{e}")))?;
        snapshot.my_role = "spectator".to_owned();
        snapshot.my_seat = 255;
        snapshot.room_token = room_token.clone();
        snapshot.host_ip = ip.to_string();
        snapshot.host_port = host_port;

        // 若本地仍在其他房间，先安全离开。
        let has_existing = { self.0.state.lock().await.room.is_some() };
        if has_existing {
            let _ = self.leave_room_internal().await;
        }
        let room_id = snapshot.room_id.clone();
        let game_key = snapshot.game_key.clone();
        {
            let mut st = self.0.state.lock().await;
            st.game_key = game_key;
            st.room = Some(RoomState::new_spectator(snapshot.clone()));
        }

        self.emit("room_state", json!({ "room": snapshot }));
        let full = self.snapshot().await;
        self.emit("state", full);
        self.notify_tray_changed();

        self.start_guest_ws_client(
            ip.to_string(),
            host_port,
            room_id,
            room_token,
            my_id,
            my_nick,
            my_dev,
        )
        .await;

        Ok(json!({ "room": snapshot }))
    }

    async fn cmd_list_match_records(&self) -> Result<Value, String> {
        let records = list_match_summaries(&self.0.matches_dir, now_ms());
        Ok(json!({ "records": records }))
    }

    async fn cmd_delete_match_record(&self, value: &Value) -> Result<Value, String> {
        let room_id = value
            .get("roomId")
            .and_then(Value::as_str)
            .filter(|s| is_safe_room_id(s))
            .ok_or_else(|| "无效的对局记录 ID".to_owned())?;
        delete_match_record_file(&self.0.matches_dir, room_id);
        let records = list_match_summaries(&self.0.matches_dir, now_ms());
        let snap = self.snapshot().await;
        self.emit("state", snap);
        Ok(json!({ "ok": true, "records": records }))
    }

    /// 闪退后 20 分钟内恢复对局：
    /// - 房主：按原 room_id/room_token/member_auth/action_log 原地重建房间并广播重连；
    /// - 访客：按原 room_id/room_token/round_id/last_seq 重连（若房主已换端口则自动从 UDP 节点表刷新）。
    async fn cmd_resume_match(&self, value: &Value) -> Result<Value, String> {
        {
            let st = self.0.state.lock().await;
            validate_nickname(&st.profile.nickname, &self.0.extra_blocklist)?;
        }
        let room_id = value
            .get("roomId")
            .and_then(Value::as_str)
            .filter(|s| is_safe_room_id(s))
            .ok_or_else(|| "缺少有效的 roomId".to_owned())?;
        let now = now_ms();
        let rec = load_match_record(&self.0.matches_dir, room_id)
            .ok_or_else(|| "未找到对应的对局记录".to_owned())?;
        if rec.my_role == "spectator" || rec.action_log_truncated || rec.reconnect_expires_at == 0 {
            return Err("该对局记录无法完整恢复".to_owned());
        }
        if matches!(rec.phase.as_str(), "completed" | "aborted") {
            return Err("该对局已结束，无法恢复".to_owned());
        }
        if rec.reconnect_expires_at > 0 && now >= rec.reconnect_expires_at {
            return Err("已超过 20 分钟重连期限，无法恢复".to_owned());
        }

        // 若当前已在同一房间，直接触发重同步即可。
        let already_same = {
            let st = self.0.state.lock().await;
            st.room
                .as_ref()
                .is_some_and(|r| r.snapshot.room_id == rec.room_id)
        };
        if already_same {
            return self
                .cmd_resync_round(&json!({ "roomId": rec.room_id, "roundId": rec.round_id }))
                .await;
        }
        let has_other_room = { self.0.state.lock().await.room.is_some() };
        if has_other_room {
            let _ = self.leave_room_internal().await;
        }

        let remaining_ms = rec.reconnect_expires_at.saturating_sub(now);
        let remaining_secs = (remaining_ms / 1000).max(1);

        if rec.my_role == "host" {
            let (snap, start_val, replay_actions, timers, packet) = {
                let mut st = self.0.state.lock().await;
                let my_id = st.profile.peer_id.clone();
                let host_ip = st
                    .local_ips
                    .first()
                    .map(|ip| ip.to_string())
                    .unwrap_or_else(|| rec.host_ip.clone());
                let host_port = st.signal_port;
                let mut members = rec.members.clone();
                let mut disconnect_deadlines = HashMap::new();
                let mut timers = Vec::new();
                let mut next_gen: u64 = 1;
                let mut member_conn_gen = HashMap::new();
                for m in &mut members {
                    if m.is_ai.unwrap_or(false) || m.peer_id == my_id {
                        m.connected = true;
                    } else {
                        m.connected = false;
                        let dl = if rec.reconnect_expires_at > now {
                            rec.reconnect_expires_at
                        } else {
                            now.saturating_add(MATCH_RECONNECT_TTL_MS)
                        };
                        disconnect_deadlines.insert(m.peer_id.clone(), dl);
                        member_conn_gen.insert(m.peer_id.clone(), next_gen);
                        timers.push((m.peer_id.clone(), m.seat, next_gen));
                        next_gen += 1;
                    }
                }
                let snapshot = RoomSnapshot {
                    room_id: rec.room_id.clone(),
                    room_code: rec.room_code.clone(),
                    room_token: rec.room_token.clone(),
                    game_key: rec.game_key.clone(),
                    game_title: rec.game_title.clone(),
                    max_players: rec.max_players,
                    host_peer_id: my_id.clone(),
                    host_ip,
                    host_port,
                    my_role: "host".to_owned(),
                    my_seat: 0,
                    phase: "playing".to_owned(),
                    round_id: rec.round_id,
                    fill_with_ai: rec.fill_with_ai,
                    boss_control: rec.boss_control.clone(),
                    spectators: Vec::new(),
                    paused_for_reconnect: None,
                    allow_spectate: Some(rec.game_key != "lounge"),
                    members,
                    invites: Vec::new(),
                };
                let mut room = RoomState::new_host(snapshot);
                room.member_auth = rec.member_auth_backup.clone();
                room.member_conn_gen = member_conn_gen;
                room.next_conn_gen = next_gen;
                room.member_disconnect_deadlines = disconnect_deadlines;
                room.round_id = rec.round_id;
                room.active_init_data = rec.init_data.clone();
                room.active_start_ts = Some(rec.started_at);
                room.match_started_at = rec.started_at;
                room.last_disk_flush_ms = now;
                room.next_action_seq = rec.next_action_seq.max(1);
                room.action_log_truncated = rec.action_log_truncated;
                for entry in &rec.action_log {
                    let blen = if entry.byte_len > 0 {
                        entry.byte_len
                    } else {
                        entry.msg_json.len()
                    };
                    room.action_log_bytes = room.action_log_bytes.saturating_add(blen);
                    room.action_log.push_back(LoggedGameAction {
                        round_id: entry.round_id,
                        seq: entry.seq,
                        msg_json: entry.msg_json.clone(),
                        byte_len: blen,
                    });
                }
                room.recompute_reconnect_wait();
                let start_val: Value =
                    serde_json::from_str(&room.build_game_start_for_peer(&my_id, true))
                        .unwrap_or(Value::Null);
                let mut replay_actions = Vec::new();
                if !room.action_log_truncated {
                    for raw in room.collect_replay_after(0) {
                        if let Ok(mut parsed) = serde_json::from_str::<Value>(&raw) {
                            if let Some(obj) = parsed.as_object_mut() {
                                obj.insert("replayed".to_owned(), json!(true));
                            }
                            replay_actions.push(parsed);
                        }
                    }
                }
                let snap = room.snapshot.clone();
                st.game_key = snap.game_key.clone();
                st.status = "in_game".to_owned();
                st.room = Some(room);
                (
                    snap,
                    start_val,
                    replay_actions,
                    timers,
                    build_self_packet(&st, "announce"),
                )
            };

            self.send_udp_packet(&packet).await;
            self.emit("game_start", start_val);
            for act in replay_actions {
                self.emit("game_action", act);
            }
            self.emit("room_state", json!({ "room": snap }));
            for (pid, seat, gen) in timers {
                spawn_disconnect_grace_timer_with_secs(
                    self.clone(),
                    snap.room_id.clone(),
                    pid,
                    seat,
                    gen,
                    remaining_secs,
                );
            }
            let full = self.snapshot().await;
            self.emit("state", full);
            self.notify_tray_changed();
            Ok(json!({ "ok": true, "mode": "host_resumed", "room": snap }))
        } else {
            let (my_id, my_nick, my_dev, host_ip, host_port, snap) = {
                let mut st = self.0.state.lock().await;
                let my_id = st.profile.peer_id.clone();
                let my_nick = st.profile.nickname.clone();
                let my_dev = st.device_name.clone();
                let (host_ip, host_port) = st
                    .peers
                    .get(&rec.host_peer_id)
                    .map(|p| (p.ip.clone(), p.signal_port))
                    .unwrap_or_else(|| (rec.host_ip.clone(), rec.host_port));
                let snapshot = RoomSnapshot {
                    room_id: rec.room_id.clone(),
                    room_code: rec.room_code.clone(),
                    room_token: rec.room_token.clone(),
                    game_key: rec.game_key.clone(),
                    game_title: rec.game_title.clone(),
                    max_players: rec.max_players,
                    host_peer_id: rec.host_peer_id.clone(),
                    host_ip: host_ip.clone(),
                    host_port,
                    my_role: "guest".to_owned(),
                    my_seat: rec.my_seat,
                    phase: "playing".to_owned(),
                    round_id: rec.round_id,
                    fill_with_ai: rec.fill_with_ai,
                    boss_control: rec.boss_control.clone(),
                    spectators: Vec::new(),
                    paused_for_reconnect: None,
                    allow_spectate: Some(rec.game_key != "lounge"),
                    members: rec.members.clone(),
                    invites: Vec::new(),
                };
                let mut room = RoomState::new_guest(snapshot.clone());
                room.round_id = rec.round_id;
                room.active_init_data = rec.init_data.clone();
                room.active_start_ts = Some(rec.started_at);
                room.match_started_at = rec.started_at;
                room.last_received_seq = 0;
                // 强制全量重放，确保恢复后本地游戏画面与权威状态严格一致。
                room.force_full_resync = true;
                st.game_key = snapshot.game_key.clone();
                st.status = "in_game".to_owned();
                st.room = Some(room);
                (my_id, my_nick, my_dev, host_ip, host_port, snapshot)
            };

            self.start_guest_ws_client(
                host_ip,
                host_port,
                rec.room_id,
                rec.room_token,
                my_id,
                my_nick,
                my_dev,
            )
            .await;

            self.emit("room_state", json!({ "room": snap }));
            let full = self.snapshot().await;
            self.emit("state", full);
            self.notify_tray_changed();
            Ok(json!({ "ok": true, "mode": "guest_resumed", "room": snap }))
        }
    }

    async fn cmd_set_background_enabled(&self, value: &Value) -> Result<Value, String> {
        let enabled = value
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        // 仅持久化配置；实际服务启停由 dynamic_plugins.rs 持 lan_sync_lock 串行调用 set_plugin_context，避免竞态。
        let snap = {
            let mut st = self.0.state.lock().await;
            st.profile.background_enabled = enabled;
            save_profile(&self.0.profile_path, &st.profile);
            build_snapshot(&st, &self.0.extra_blocklist)
        };
        self.emit("state", snap);
        self.notify_tray_changed();
        Ok(json!({ "ok": true, "enabled": enabled }))
    }

    async fn cmd_dismiss_firewall_hint(&self) -> Result<Value, String> {
        let mut st = self.0.state.lock().await;
        st.profile.firewall_hint_dismissed = true;
        save_profile(&self.0.profile_path, &st.profile);
        Ok(json!({ "ok": true }))
    }

    async fn post_invite_reply_best_effort(&self, host_ip: &str, host_port: u16, body: Value) {
        let client = self.0.http_client.clone();
        let url = format_http_url(host_ip, host_port, "/lan/invite-reply");
        tokio::spawn(async move {
            let _ = client.post(url).json(&body).send().await;
        });
    }
}

// ======================= HTTP / WS 路由处理器 =======================

async fn http_lan_info(
    State(engine): State<LanArcade>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
) -> impl IntoResponse {
    if !is_lan_ip(addr.ip()) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "仅允许局域网访问" })),
        );
    }
    if !engine.check_http_rate_limit(addr.ip()).await {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "请求过于频繁" })),
        );
    }
    let st = engine.0.state.lock().await;
    let ip = st
        .local_ips
        .first()
        .map(|i| i.to_string())
        .unwrap_or_else(|| "127.0.0.1".to_owned());
    let info = PeerInfo {
        peer_id: st.profile.peer_id.clone(),
        nickname: st.profile.nickname.clone(),
        device_name: st.device_name.clone(),
        ip,
        signal_port: st.signal_port,
        status: st.status.clone(),
        game_key: st.game_key.clone(),
        room_id: st
            .room
            .as_ref()
            .map(|r| r.snapshot.room_id.clone())
            .unwrap_or_default(),
        last_seen_ms: now_ms(),
        manual: None,
    };
    let mut out = json!(info);
    if let Some(room) = &st.room {
        if room.snapshot.my_role == "host"
            && room.snapshot.game_key != "lounge"
            && room.snapshot.allow_spectate.unwrap_or(true)
        {
            if let Some(obj) = out.as_object_mut() {
                obj.insert(
                    "room".to_owned(),
                    json!({
                        "roomId": room.snapshot.room_id,
                        "roomCode": room.snapshot.room_code,
                        "gameKey": room.snapshot.game_key,
                        "gameTitle": room.snapshot.game_title,
                        "phase": room.snapshot.phase,
                        "playerCount": room.real_member_count(),
                        "maxPlayers": room.snapshot.max_players,
                        "spectatorCount": room.snapshot.spectators.iter().filter(|s| s.connected).count(),
                        "allowSpectate": true,
                    }),
                );
            }
        }
    }
    (StatusCode::OK, Json(out))
}

async fn http_lan_spectate(
    State(engine): State<LanArcade>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(payload): Json<SpectateRequestPayload>,
) -> impl IntoResponse {
    if !is_lan_ip(addr.ip()) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "ok": false, "error": "仅允许局域网观战" })),
        );
    }
    if !engine.check_http_rate_limit(addr.ip()).await {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "ok": false, "error": "请求过于频繁" })),
        );
    }
    if true {
        if let Err(error) = validate_nickname(&payload.nickname, &engine.0.extra_blocklist) {
            return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "accepted": false, "error": error })));
        }
    }
    let peer_id = sanitize_short(&payload.peer_id, 64);
    if peer_id.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "缺少观战者 peerId" })),
        );
    }
    let (token, room_snap, viewer_snap) = {
        let mut st = engine.0.state.lock().await;
        let Some(room) = &mut st.room else {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "ok": false, "error": "当前节点未开启房间" })),
            );
        };
        if room.snapshot.my_role != "host" {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({ "ok": false, "error": "仅房主节点接受观战连接" })),
            );
        }
        if !payload.room_id.is_empty() && room.snapshot.room_id != payload.room_id {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "ok": false, "error": "房间已变更" })),
            );
        }
        if room.snapshot.game_key == "lounge" || !room.snapshot.allow_spectate.unwrap_or(true) {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({ "ok": false, "error": "该房间未开放观战" })),
            );
        }
        if peer_id == room.snapshot.host_peer_id
            || room.snapshot.members.iter().any(|m| m.peer_id == peer_id)
        {
            return (
                StatusCode::CONFLICT,
                Json(json!({ "ok": false, "error": "对局成员不可重复以观战身份加入" })),
            );
        }
        let token = Uuid::new_v4().simple().to_string();
        let bound_ip = addr.ip().to_canonical().to_string();
        // 观战重签凭证时先作废旧连接代际并通知旧 WS 退出，防止旧连接收尾误删新凭证。
        room.spectator_senders.remove(&peer_id);
        room.spectator_conn_gen.remove(&peer_id);
        if let Some(dtx) = room.spectator_disconnect.remove(&peer_id) {
            let _ = dtx.send(());
        }
        room.spectator_auth.insert(
            peer_id.clone(),
            MemberAuth {
                token: token.clone(),
                bound_ip,
            },
        );
        let nick = sanitize_nickname(&payload.nickname);
        let dev = sanitize_short(&payload.device_name, 48);
        if let Some(existing) = room
            .snapshot
            .spectators
            .iter_mut()
            .find(|s| s.peer_id == peer_id)
        {
            existing.nickname = nick;
            existing.device_name = dev;
            existing.connected = true;
        } else {
            room.snapshot.spectators.push(RoomSpectator {
                peer_id: peer_id.clone(),
                nickname: nick,
                device_name: dev,
                connected: true,
                joined_at: now_ms(),
            });
        }
        let room_snap = room.snapshot.clone();
        let viewer_snap = spectator_room_snapshot(&room.snapshot);
        room.broadcast_room_state(Some(&peer_id));
        (token, room_snap, viewer_snap)
    };
    engine.emit("room_state", json!({ "room": room_snap }));
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "roomId": viewer_snap.room_id,
            "roomToken": token,
            "room": viewer_snap,
        })),
    )
}

async fn http_lan_spectate_leave(
    State(engine): State<LanArcade>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(payload): Json<SpectateLeavePayload>,
) -> impl IntoResponse {
    if !is_lan_ip(addr.ip()) {
        return (StatusCode::FORBIDDEN, Json(json!({ "ok": false })));
    }
    let updated = {
        let mut st = engine.0.state.lock().await;
        let Some(room) = &mut st.room else {
            return (StatusCode::OK, Json(json!({ "ok": true })));
        };
        if room.snapshot.room_id != payload.room_id {
            return (StatusCode::OK, Json(json!({ "ok": true })));
        }
        let auth_ok = room
            .spectator_auth
            .get(&payload.peer_id)
            .map(|a| {
                !a.token.is_empty()
                    && constant_time_eq(&a.token, &payload.token)
                    && ips_match(&a.bound_ip, addr.ip())
            })
            .unwrap_or(false);
        if !auth_ok {
            return (StatusCode::FORBIDDEN, Json(json!({ "ok": false })));
        }
        room.spectator_auth.remove(&payload.peer_id);
        room.spectator_senders.remove(&payload.peer_id);
        room.spectator_conn_gen.remove(&payload.peer_id);
        if let Some(dtx) = room.spectator_disconnect.remove(&payload.peer_id) {
            let _ = dtx.send(());
        }
        room.snapshot.spectators.retain(|s| s.peer_id != payload.peer_id);
        let snap = room.snapshot.clone();
        room.broadcast_room_state(None);
        Some(snap)
    };
    if let Some(snap) = updated {
        engine.emit("room_state", json!({ "room": snap }));
    }
    (StatusCode::OK, Json(json!({ "ok": true })))
}

async fn http_lan_loan_request(
    State(engine): State<LanArcade>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(payload): Json<LoanRequestPayload>,
) -> impl IntoResponse {
    if !is_lan_ip(addr.ip()) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "ok": false, "error": "仅允许局域网请求借款" })),
        );
    }
    if !engine.check_http_rate_limit(addr.ip()).await {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "ok": false, "error": "请求过于频繁" })),
        );
    }
    if Uuid::parse_str(&payload.loan_id).is_err() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "无效的借款编号" })),
        );
    }
    if true {
        if let Err(error) = validate_nickname(&payload.borrower_name, &engine.0.extra_blocklist) {
            return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "accepted": false, "error": error })));
        }
    }
    let borrower_id = sanitize_short(&payload.borrower_peer_id, 64);
    if borrower_id.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "缺少借款人标识" })),
        );
    }
    if !(1..=MAX_LOAN_AMOUNT).contains(&payload.amount) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": format!("借款金额需在 1~{MAX_LOAN_AMOUNT} 之间") })),
        );
    }
    let record = {
        let mut st = engine.0.state.lock().await;
        if payload.auth_token.len() != 36 || !st.peers.get(&borrower_id).is_some_and(|p| {
            parse_ip_flexible(&p.ip).is_some_and(|ip| ip.to_canonical() == addr.ip().to_canonical())
        }) {
            return (StatusCode::FORBIDDEN, Json(json!({ "ok": false, "error": "借款来源或凭据无效" })));
        }
        if borrower_id == st.profile.peer_id {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "ok": false, "error": "不能向自己借款" })),
            );
        }
        if let Some(existing) = st
            .ledger
            .loans
            .iter()
            .find(|l| l.loan_id == payload.loan_id)
        {
            if existing.borrower_peer_id == borrower_id && constant_time_eq(&existing.auth_token, &payload.auth_token) {
                return (
                    StatusCode::OK,
                    Json(json!({ "ok": true, "loan": existing.clone() })),
                );
            }
            return (
                StatusCode::CONFLICT,
                Json(json!({ "ok": false, "error": "借款编号已存在" })),
            );
        }
        if st.ledger.loans.iter().filter(|l| matches!(l.status.as_str(), "active" | "pending") || l.pending_sync || !l.pending_operations.is_empty()).count() >= MAX_LOANS {
            return (StatusCode::CONFLICT, Json(json!({ "ok": false, "error": "活跃借款记录已达上限" })));
        }
        if st.ledger.loans.iter().any(|l| l.borrower_peer_id == borrower_id && l.status == "pending") {
            return (StatusCode::CONFLICT, Json(json!({ "ok": false, "error": "该借款人已有待审批申请" })));
        }
        let now = now_ms();
        let rec = LoanRecord {
            auth_token: payload.auth_token,
            received_operations: Vec::new(),
            pending_operations: Vec::new(),
            loan_id: payload.loan_id,
            borrower_peer_id: borrower_id,
            borrower_name: sanitize_nickname(&payload.borrower_name),
            lender_peer_id: st.profile.peer_id.clone(),
            lender_name: st.profile.nickname.clone(),
            principal: payload.amount,
            interest_rate: 0,
            total_due: payload.amount,
            remaining: payload.amount,
            repay_mode: "days".to_owned(),
            repay_days: None,
            repay_rounds: None,
            rounds_elapsed: 0,
            last_completed_match: String::new(),
            paid_total: 0,
            created_at: now,
            repay_due_at: None,
            status: "pending".to_owned(),
            note: sanitize_short(&payload.note, 80),
            pending_sync: false,
            updated_at: now,
        };
        upsert_loan(&mut st.ledger.loans, rec.clone());
        if let Err(error) = save_ledger(&engine.0.ledger_path, &mut st.ledger) {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": error })));
        }
        rec
    };
    engine.emit("loan_updated", json!({ "loan": record }));
    (
        StatusCode::OK,
        Json(json!({ "ok": true, "loan": record })),
    )
}

async fn http_lan_loan_decision(
    State(engine): State<LanArcade>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(payload): Json<LoanDecisionPayload>,
) -> impl IntoResponse {
    if !is_lan_ip(addr.ip()) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "ok": false, "error": "仅允许局域网审批借款" })),
        );
    }
    if !engine.check_http_rate_limit(addr.ip()).await {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "ok": false, "error": "请求过于频繁" })),
        );
    }
    if !is_safe_room_id(&payload.loan_id)
        || !matches!(payload.decision.as_str(), "approve" | "reject")
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "借款审批参数无效" })),
        );
    }
    let now = now_ms();
    let updated = {
        let mut st = engine.0.state.lock().await;
        let source_matches = payload.lender_peer_id.as_deref().and_then(|id| st.peers.get(id)).is_some_and(|p| {
            parse_ip_flexible(&p.ip).is_some_and(|ip| ip.to_canonical() == addr.ip().to_canonical())
        });
        if !source_matches {
            return (StatusCode::FORBIDDEN, Json(json!({ "ok": false, "error": "账本来源地址不匹配" })));
        }
        let my_id = st.profile.peer_id.clone();
        let Some(loan) = st
            .ledger
            .loans
            .iter_mut()
            .find(|l| l.loan_id == payload.loan_id)
        else {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "ok": false, "error": "未找到对应的借款申请" })),
            );
        };
        if loan.auth_token.is_empty() || !constant_time_eq(&loan.auth_token, &payload.auth_token) || !(payload.lender_peer_id.as_deref() == Some(loan.lender_peer_id.as_str())) || !is_safe_room_id(&payload.operation_id) {
            return (StatusCode::FORBIDDEN, Json(json!({ "ok": false, "error": "账本凭据或操作来源无效" })));
        }
        if loan.received_operations.contains(&payload.operation_id) {
            return (StatusCode::OK, Json(json!({ "ok": true, "loan": loan })));
        }
        if loan.borrower_peer_id != my_id {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({ "ok": false, "error": "仅借款方接收审批结果" })),
            );
        }
        if let Some(ref lender) = payload.lender_peer_id {
            if lender != &loan.lender_peer_id {
                return (
                    StatusCode::FORBIDDEN,
                    Json(json!({ "ok": false, "error": "出借方身份不匹配" })),
                );
            }
        }
        if loan.status != "pending" {
            return (
                StatusCode::CONFLICT,
                Json(json!({ "ok": false, "error": "借款申请已处理" })),
            );
        }
        if payload.decision == "reject" {
            loan.status = "rejected".to_owned();
            loan.pending_sync = false;
            loan.updated_at = now;
        } else {
            let terms = validate_loan_terms(
                payload.amount.unwrap_or(loan.principal),
                payload.interest_rate.unwrap_or(0),
                payload.repay_mode.as_deref().unwrap_or("days"),
                payload.repay_days,
                payload.repay_rounds,
                now,
            );
            let (principal, interest_rate, repay_mode, repay_days, repay_rounds, repay_due_at) =
                match terms {
                    Ok(t) => t,
                    Err(e) => {
                        return (
                            StatusCode::BAD_REQUEST,
                            Json(json!({ "ok": false, "error": e })),
                        );
                    }
                };
            if principal != loan.principal {
                return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "不可变更申请本金" })));
            }
            let total_due = calc_total_due(principal, interest_rate);
            loan.principal = principal;
            loan.interest_rate = interest_rate;
            loan.total_due = total_due;
            loan.remaining = total_due;
            loan.repay_mode = repay_mode;
            loan.repay_days = repay_days;
            loan.repay_rounds = repay_rounds;
            loan.repay_due_at = payload.repay_due_at.or(repay_due_at);
            loan.status = "active".to_owned();
            loan.pending_sync = false;
            loan.updated_at = now;
        }
        if loan.received_operations.len() >= 4096 { loan.received_operations.remove(0); }
        loan.received_operations.push(payload.operation_id);
        let snap = loan.clone();
        if snap.status == "active" { st.ledger.balance = (st.ledger.balance + snap.principal).min(MAX_BALANCE); }
        if let Err(error) = save_ledger(&engine.0.ledger_path, &mut st.ledger) {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": error })));
        }
        snap
    };
    engine.emit("loan_updated", json!({ "loan": updated }));
    (
        StatusCode::OK,
        Json(json!({ "ok": true, "loan": updated })),
    )
}

async fn http_lan_loan_repay(
    State(engine): State<LanArcade>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(payload): Json<LoanRepayPayload>,
) -> impl IntoResponse {
    if !is_lan_ip(addr.ip()) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "ok": false, "error": "仅允许局域网同步账本" })),
        );
    }
    if !engine.check_http_rate_limit(addr.ip()).await {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "ok": false, "error": "请求过于频繁" })),
        );
    }
    if !is_safe_room_id(&payload.loan_id) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "无效的借款编号" })),
        );
    }
    let now = now_ms();
    let updated = {
        let mut st = engine.0.state.lock().await;
        let source_matches = payload.sender_peer_id.as_deref().and_then(|id| st.peers.get(id)).is_some_and(|p| {
            parse_ip_flexible(&p.ip).is_some_and(|ip| ip.to_canonical() == addr.ip().to_canonical())
        });
        if !source_matches {
            return (StatusCode::FORBIDDEN, Json(json!({ "ok": false, "error": "账本来源地址不匹配" })));
        }
        let my_id = st.profile.peer_id.clone();
        let Some(loan) = st
            .ledger
            .loans
            .iter_mut()
            .find(|l| l.loan_id == payload.loan_id)
        else {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "ok": false, "error": "未找到对应的借款记录" })),
            );
        };
        if loan.auth_token.is_empty() || !constant_time_eq(&loan.auth_token, &payload.auth_token) || !(payload.sender_peer_id.as_deref() == Some(if matches!(payload.action.as_deref(), Some("forgive" | "extend")) { loan.lender_peer_id.as_str() } else { loan.borrower_peer_id.as_str() })) || !is_safe_room_id(&payload.operation_id) {
            return (StatusCode::FORBIDDEN, Json(json!({ "ok": false, "error": "账本凭据或操作来源无效" })));
        }
        if loan.received_operations.contains(&payload.operation_id) {
            return (StatusCode::OK, Json(json!({ "ok": true, "loan": loan })));
        }
        let previous_paid = loan.paid_total;
        match payload.action.as_deref() {
            Some("rounds") => {
                if loan.lender_peer_id != my_id || !matches!(loan.status.as_str(), "active" | "repaid" | "forgiven") {
                    return (StatusCode::CONFLICT, Json(json!({ "ok": false, "error": "借款局数状态无效" })));
                }
                let Some(rounds) = payload.rounds_elapsed else {
                    return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "缺少对局局数" })));
                };
                loan.rounds_elapsed = loan.rounds_elapsed.max(rounds);
                loan.updated_at = now;
            }
            Some("forgive") => {
                if loan.borrower_peer_id != my_id {
                    return (
                        StatusCode::FORBIDDEN,
                        Json(json!({ "ok": false, "error": "仅借款方接收免债通知" })),
                    );
                }
                if let Some(ref sender) = payload.sender_peer_id {
                    if sender != &loan.lender_peer_id {
                        return (
                            StatusCode::FORBIDDEN,
                            Json(json!({ "ok": false, "error": "出借方身份不匹配" })),
                        );
                    }
                }
                if !matches!(loan.status.as_str(), "active" | "repaid" | "forgiven") {
                    return (
                        StatusCode::CONFLICT,
                        Json(json!({ "ok": false, "error": "仅生效中的借款可以免除" })),
                    );
                }
                loan.remaining = 0;
                loan.status = "forgiven".to_owned();
                loan.pending_sync = false;
                loan.updated_at = now;
            }
            Some("extend") => {
                if loan.borrower_peer_id != my_id {
                    return (
                        StatusCode::FORBIDDEN,
                        Json(json!({ "ok": false, "error": "仅借款方接收展期通知" })),
                    );
                }
                if let Some(ref sender) = payload.sender_peer_id {
                    if sender != &loan.lender_peer_id {
                        return (
                            StatusCode::FORBIDDEN,
                            Json(json!({ "ok": false, "error": "出借方身份不匹配" })),
                        );
                    }
                }
                if loan.status != "active" {
                    return (
                        StatusCode::CONFLICT,
                        Json(json!({ "ok": false, "error": "仅生效中的借款可以展期" })),
                    );
                }
                match loan.repay_mode.as_str() {
                    "days" if payload.extra_days.is_some_and(|d| (1..=30).contains(&d)) && payload.repay_due_at.is_some() => {
                        loan.repay_due_at = loan.repay_due_at.max(payload.repay_due_at);
                        loan.repay_days = loan.repay_days.max(payload.repay_days);
                    }
                    "rounds" if payload.extra_rounds.is_some_and(|r| (1..=50).contains(&r)) && payload.repay_rounds.is_some() => {
                        loan.repay_rounds = loan.repay_rounds.max(payload.repay_rounds);
                    }
                    _ => return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "展期参数无效" }))),
                }
                loan.updated_at = now;
                loan.pending_sync = false;
            }
            Some(_) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "ok": false, "error": "不支持的账本操作" })),
                );
            }
            None => {
                if loan.lender_peer_id != my_id {
                    return (
                        StatusCode::FORBIDDEN,
                        Json(json!({ "ok": false, "error": "仅出借方接收还款" })),
                    );
                }
                if let Some(ref sender) = payload.sender_peer_id {
                    if sender != &loan.borrower_peer_id {
                        return (
                            StatusCode::FORBIDDEN,
                            Json(json!({ "ok": false, "error": "借款方身份不匹配" })),
                        );
                    }
                }
                let Some(paid_total) = payload.paid_total.filter(|a| (1..=loan.total_due).contains(a)) else {
                    return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "累计还款金额无效" })));
                };
                if !matches!(loan.status.as_str(), "active" | "repaid" | "forgiven") {
                    return (StatusCode::CONFLICT, Json(json!({ "ok": false, "error": "借款尚未生效" })));
                }
                loan.paid_total = loan.paid_total.max(paid_total);
                if loan.status != "forgiven" {
                    loan.remaining = loan.total_due - loan.paid_total;
                    if loan.remaining == 0 { loan.status = "repaid".to_owned(); }
                }
                loan.pending_sync = false;
                loan.updated_at = now;
            }
        }
        if loan.received_operations.len() >= 4096 { loan.received_operations.remove(0); }
        loan.received_operations.push(payload.operation_id);
        let snap = loan.clone();
        st.ledger.balance = (st.ledger.balance + snap.paid_total - previous_paid).min(MAX_BALANCE);
        if let Err(error) = save_ledger(&engine.0.ledger_path, &mut st.ledger) {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": error })));
        }
        snap
    };
    engine.emit("loan_updated", json!({ "loan": updated }));
    (
        StatusCode::OK,
        Json(json!({ "ok": true, "loan": updated })),
    )
}

async fn http_lan_loan_sync(
    State(engine): State<LanArcade>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(payload): Json<LoanSyncPayload>,
) -> impl IntoResponse {
    if !is_lan_ip(addr.ip()) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "ok": false, "error": "仅允许局域网对账" })),
        );
    }
    if !engine.check_http_rate_limit(addr.ip()).await {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "ok": false, "error": "请求过于频繁" })),
        );
    }
    let peer_id = sanitize_short(&payload.peer_id, 64);
    if peer_id.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "缺少 peerId" })),
        );
    }
    let loans: Vec<LoanRecord> = {
        let st = engine.0.state.lock().await;
        st.ledger
            .loans
            .iter()
            .filter(|l| l.loan_id == payload.loan_id && !l.auth_token.is_empty()
                && constant_time_eq(&l.auth_token, &payload.auth_token)
                && (l.borrower_peer_id == peer_id || l.lender_peer_id == peer_id))
            .cloned()
            .collect()
    };
    (
        StatusCode::OK,
        Json(json!({ "ok": true, "loans": loans })),
    )
}

async fn http_lan_invite(
    State(engine): State<LanArcade>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(payload): Json<InviteRequestPayload>,
) -> impl IntoResponse {
    if !is_lan_ip(addr.ip()) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "ok": false, "delivery": "offline", "reason": "non_lan" })),
        );
    }
    if !engine.check_http_rate_limit(addr.ip()).await {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "ok": false, "delivery": "error", "reason": "rate_limited" })),
        );
    }
    let host_ip = addr.ip().to_canonical().to_string();
    let (delivery, plugin_id, incoming) = {
        let mut st = engine.0.state.lock().await;
        if st.status == "dnd" {
            return (
                StatusCode::OK,
                Json(json!({ "ok": true, "delivery": "dnd", "reason": "dnd" })),
            );
        }
        if st.status == "stealth" {
            return (
                StatusCode::OK,
                Json(json!({ "ok": true, "delivery": "stealth", "reason": "stealth" })),
            );
        }
        if st.status != "idle" || st.room.is_some() || st.current_invite.is_some() {
            return (
                StatusCode::OK,
                Json(json!({ "ok": true, "delivery": "busy", "reason": "busy" })),
            );
        }
        let inv = IncomingInvite {
            invite_id: payload.invite_id.clone(),
            room_id: payload.room_id.clone(),
            room_code: sanitize_short(&payload.room_code, 16),
            game_key: sanitize_short(&payload.game_key, 48),
            game_title: sanitize_short(&payload.game_title, 48),
            max_players: payload.max_players.clamp(2, 6),
            current_players: payload.current_players,
            host_peer_id: sanitize_short(&payload.host_peer_id, 64),
            host_name: sanitize_nickname(&payload.host_name),
            host_device: sanitize_short(&payload.host_device, 48),
            host_ip,
            host_port: payload.host_port,
            expires_at: if payload.expires_at > 0 {
                payload.expires_at
            } else {
                now_ms() + INVITE_TIMEOUT_MS
            },
            // 始终采用受邀本机（接收方）当前的 theme 与 muted，确保弹窗展示及提示音一致。
            theme: Some(st.theme.clone()),
            muted: Some(st.profile.muted),
        };
        st.current_invite = Some(inv.clone());
        ("pending", st.plugin_id.clone(), inv)
    };

    engine.emit("invite_incoming", json!({ "invite": incoming }));
    engine.spawn_open_window(plugin_id.clone(), "invite");

    // 受邀端 30s 超时清理并自动关闭邀请弹窗。
    let engine_timeout = engine.clone();
    let inv_id = incoming.invite_id.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(INVITE_TIMEOUT_MS)).await;
        let expired = {
            let mut st = engine_timeout.0.state.lock().await;
            if st
                .current_invite
                .as_ref()
                .map(|i| i.invite_id == inv_id)
                .unwrap_or(false)
            {
                st.current_invite.take()
            } else {
                None
            }
        };
        if expired.is_some() {
            engine_timeout.emit(
                "invite_closed",
                json!({ "inviteId": inv_id, "reason": "timeout" }),
            );
            engine_timeout.close_invite_window(&plugin_id);
        }
    });

    (
        StatusCode::OK,
        Json(json!({ "ok": true, "delivery": delivery })),
    )
}

async fn http_lan_invite_reply(
    State(engine): State<LanArcade>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(payload): Json<InviteReplyPayload>,
) -> impl IntoResponse {
    if !is_lan_ip(addr.ip()) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({
                "ok": false,
                "accepted": false,
                "reason": "unauthorized",
                "error": "仅允许局域网访问"
            })),
        );
    }
    if !engine.check_http_rate_limit(addr.ip()).await {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({
                "ok": false,
                "accepted": false,
                "reason": "rate_limited",
                "error": "请求过于频繁"
            })),
        );
    }

    if payload.decision == "accept" {
        if let Err(error) = validate_nickname(&payload.nickname, &engine.0.extra_blocklist) {
            return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "accepted": false, "error": error })));
        }
    }
    let (http_status, response_json, emit_invite, emit_room) = {
        let mut st = engine.0.state.lock().await;
        let Some(room) = &mut st.room else {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "ok": false,
                    "accepted": false,
                    "reason": "invalid_invite",
                    "error": "房间不存在或已关闭"
                })),
            );
        };
        if room.snapshot.my_role != "host" || room.snapshot.room_id != payload.room_id {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({
                    "ok": false,
                    "accepted": false,
                    "reason": "unauthorized",
                    "error": "房间不匹配或无权操作"
                })),
            );
        }

        // 在同一临界区内原子完成邀请记录、身份、来源 IP、状态与过期时间校验。
        let fallback_target_ip = room
            .invite_targets
            .get(&payload.invite_id)
            .map(|(ip, _)| ip.clone());
        let Some(inv_idx) = room
            .snapshot
            .invites
            .iter()
            .position(|i| i.invite_id == payload.invite_id)
        else {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({
                    "ok": false,
                    "accepted": false,
                    "reason": "unauthorized",
                    "error": "未找到对应的邀请记录"
                })),
            );
        };
        {
            let inv = &room.snapshot.invites[inv_idx];
            if inv.peer_id != payload.peer_id {
                return (
                    StatusCode::FORBIDDEN,
                    Json(json!({
                        "ok": false,
                        "accepted": false,
                        "reason": "unauthorized",
                        "error": "受邀人身份不匹配"
                    })),
                );
            }
            let expected_ip = inv
                .peer_ip
                .as_deref()
                .or(fallback_target_ip.as_deref());
            let ip_ok = expected_ip
                .map(|ip| ips_match(ip, addr.ip()))
                .unwrap_or(false);
            if !ip_ok {
                return (
                    StatusCode::FORBIDDEN,
                    Json(json!({
                        "ok": false,
                        "accepted": false,
                        "reason": "unauthorized",
                        "error": "来源 IP 与受邀人不匹配"
                    })),
                );
            }
            match inv.status.as_str() {
                "sending" | "pending" => {}
                "cancelled" => {
                    return (
                        StatusCode::OK,
                        Json(json!({
                            "ok": false,
                            "accepted": false,
                            "reason": "cancelled",
                            "error": "邀请已取消"
                        })),
                    );
                }
                "timeout" => {
                    return (
                        StatusCode::OK,
                        Json(json!({
                            "ok": false,
                            "accepted": false,
                            "reason": "expired",
                            "error": "邀请已过期"
                        })),
                    );
                }
                _ => {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(json!({
                            "ok": false,
                            "accepted": false,
                            "reason": "invalid_invite",
                            "error": "邀请已处理或已失效"
                        })),
                    );
                }
            }
        }

        if now_ms() > room.snapshot.invites[inv_idx].expires_at {
            room.invite_targets.remove(&payload.invite_id);
            let inv = &mut room.snapshot.invites[inv_idx];
            inv.status = "timeout".to_owned();
            inv.reason = Some("timeout".to_owned());
            let out_inv = inv.clone();
            (
                StatusCode::OK,
                json!({
                    "ok": false,
                    "accepted": false,
                    "reason": "expired",
                    "error": "邀请已过期"
                }),
                Some(out_inv),
                Some(room.snapshot.clone()),
            )
        } else if !matches!(payload.decision.as_str(), "accept" | "decline" | "dnd") {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "ok": false,
                    "accepted": false,
                    "reason": "invalid_invite",
                    "error": "无效的邀请决策"
                })),
            );
        } else {
            room.invite_targets.remove(&payload.invite_id);
            if payload.decision != "accept" {
                let status = if payload.decision == "dnd" {
                    "dnd"
                } else {
                    "declined"
                };
                let inv = &mut room.snapshot.invites[inv_idx];
                inv.status = status.to_owned();
                inv.reason = payload.reason.clone().or_else(|| Some(status.to_owned()));
                let out_inv = inv.clone();
                (
                    StatusCode::OK,
                    json!({ "ok": true, "accepted": false, "reason": status }),
                    Some(out_inv),
                    Some(room.snapshot.clone()),
                )
            } else if room.snapshot.phase != "lobby" {
                let inv = &mut room.snapshot.invites[inv_idx];
                inv.status = "error".to_owned();
                inv.reason = Some("already_started".to_owned());
                let out_inv = inv.clone();
                (
                    StatusCode::OK,
                    json!({
                        "ok": false,
                        "accepted": false,
                        "reason": "already_started",
                        "error": "对局已开始"
                    }),
                    Some(out_inv),
                    Some(room.snapshot.clone()),
                )
            } else if let Some(existing) = room
                .snapshot
                .members
                .iter()
                .find(|m| m.peer_id == payload.peer_id && !m.is_ai.unwrap_or(false))
            {
                let seat = existing.seat;
                let ws_token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
                room.member_auth.insert(
                    payload.peer_id.clone(),
                    MemberAuth {
                        token: ws_token.clone(),
                        bound_ip: addr.ip().to_canonical().to_string(),
                    },
                );
                let inv = &mut room.snapshot.invites[inv_idx];
                inv.status = "accepted".to_owned();
                inv.reason = None;
                let out_inv = inv.clone();
                let snap = room.snapshot.clone();
                let viewer = viewer_room_snapshot(&snap, &payload.peer_id);
                (
                    StatusCode::OK,
                    json!({ "ok": true, "accepted": true, "seat": seat, "wsToken": ws_token, "room": viewer }),
                    Some(out_inv),
                    Some(snap),
                )
            } else if let Some(seat) = room.find_free_seat() {
                // 原子锁座：在持锁期间完成查空位、写入成员并颁发绑定成员与来源 IP 的专属 WS 凭证。
                room.snapshot
                    .members
                    .retain(|m| !(m.is_ai.unwrap_or(false) && m.seat == seat));
                let peer_id_clean = sanitize_short(&payload.peer_id, 64);
                let member = RoomMember {
                    peer_id: peer_id_clean.clone(),
                    nickname: sanitize_nickname(&payload.nickname),
                    device_name: sanitize_short(&payload.device_name, 48),
                    seat,
                    role: "guest".to_owned(),
                    connected: false,
                    is_ai: None,
                    ready: Some(true),
                };
                room.snapshot.members.push(member);
                room.snapshot.members.sort_by_key(|m| m.seat);
                let ws_token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
                room.member_auth.insert(
                    peer_id_clean,
                    MemberAuth {
                        token: ws_token.clone(),
                        bound_ip: addr.ip().to_canonical().to_string(),
                    },
                );
                let inv = &mut room.snapshot.invites[inv_idx];
                inv.status = "accepted".to_owned();
                inv.reason = None;
                let out_inv = inv.clone();
                let snap = room.snapshot.clone();
                let viewer = viewer_room_snapshot(&snap, &payload.peer_id);
                room.broadcast_room_state(None);
                (
                    StatusCode::OK,
                    json!({ "ok": true, "accepted": true, "seat": seat, "wsToken": ws_token, "room": viewer }),
                    Some(out_inv),
                    Some(snap),
                )
            } else {
                let inv = &mut room.snapshot.invites[inv_idx];
                inv.status = "room_full".to_owned();
                inv.reason = Some("room_full".to_owned());
                let out_inv = inv.clone();
                (
                    StatusCode::OK,
                    json!({
                        "ok": false,
                        "accepted": false,
                        "reason": "room_full",
                        "error": "房间已满"
                    }),
                    Some(out_inv),
                    Some(room.snapshot.clone()),
                )
            }
        }
    };

    if let Some(inv) = emit_invite {
        engine.emit("invite_status", build_invite_status_payload(&inv));
    }
    if let Some(rsnap) = emit_room {
        engine.emit("room_state", json!({ "room": rsnap }));
    }
    (http_status, Json(response_json))
}

async fn http_lan_invite_cancel(
    State(engine): State<LanArcade>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(payload): Json<InviteCancelPayload>,
) -> impl IntoResponse {
    if !is_lan_ip(addr.ip()) {
        return (StatusCode::FORBIDDEN, Json(json!({ "ok": false })));
    }
    if !engine.check_http_rate_limit(addr.ip()).await {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "ok": false, "reason": "rate_limited" })),
        );
    }
    let (matched, plugin_id) = {
        let mut st = engine.0.state.lock().await;
        let is_match = st
            .current_invite
            .as_ref()
            .map(|i| {
                i.invite_id == payload.invite_id
                    && (payload.room_id.is_empty() || i.room_id == payload.room_id)
                    && ips_match(&i.host_ip, addr.ip())
            })
            .unwrap_or(false);
        if is_match {
            st.current_invite = None;
        }
        (is_match, st.plugin_id.clone())
    };
    if matched {
        engine.emit(
            "invite_closed",
            json!({
                "inviteId": payload.invite_id,
                "reason": payload.reason.unwrap_or_else(|| "cancelled".to_owned())
            }),
        );
        engine.close_invite_window(&plugin_id);
    }
    (StatusCode::OK, Json(json!({ "ok": true })))
}

async fn http_lan_room_ws(
    State(engine): State<LanArcade>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<RoomWsQuery>,
    ws: WebSocketUpgrade,
) -> impl IntoResponse {
    if !is_lan_ip(addr.ip()) {
        return (StatusCode::FORBIDDEN, "仅允许局域网连接").into_response();
    }
    if !engine.check_http_rate_limit(addr.ip()).await {
        return (StatusCode::TOO_MANY_REQUESTS, "请求过于频繁").into_response();
    }

    let (tx, rx) = mpsc::channel::<String>(WS_OUTBOX_CAPACITY);
    let (disconnect_tx, disconnect_rx) = oneshot::channel::<()>();
    let is_spectator_req = query.role == "spectator";
    let validation = {
        let mut st = engine.0.state.lock().await;
        let Some(room) = &mut st.room else {
            return (StatusCode::NOT_FOUND, "房间不存在").into_response();
        };
        if room.snapshot.my_role != "host" || room.snapshot.room_id != query.room_id {
            return (StatusCode::FORBIDDEN, "房间凭证无效").into_response();
        }
        // 严禁远端连接冒用房主身份。
        if query.peer_id.is_empty() || query.peer_id == room.snapshot.host_peer_id {
            return (StatusCode::FORBIDDEN, "禁止远端连接冒用房主身份").into_response();
        }
        if is_spectator_req {
            let auth_ok = room
                .spectator_auth
                .get(&query.peer_id)
                .map(|auth| {
                    !auth.token.is_empty()
                        && constant_time_eq(&auth.token, &query.token)
                        && ips_match(&auth.bound_ip, addr.ip())
                })
                .unwrap_or(false);
            if !auth_ok {
                return (StatusCode::FORBIDDEN, "观战凭证无效或来源不匹配").into_response();
            }
            if let Some(s) = room
                .snapshot
                .spectators
                .iter_mut()
                .find(|s| s.peer_id == query.peer_id)
            {
                s.connected = true;
                if !query.name.is_empty() {
                    s.nickname = sanitize_nickname(&query.name);
                }
                if !query.device.is_empty() {
                    s.device_name = sanitize_short(&query.device, 48);
                }
            } else {
                room.snapshot.spectators.push(RoomSpectator {
                    peer_id: query.peer_id.clone(),
                    nickname: sanitize_nickname(&query.name),
                    device_name: sanitize_short(&query.device, 48),
                    connected: true,
                    joined_at: now_ms(),
                });
            }
            let gen = room.next_conn_gen;
            room.next_conn_gen += 1;
            room.spectator_senders.insert(query.peer_id.clone(), tx);
            if let Some(old_dtx) = room
                .spectator_disconnect
                .insert(query.peer_id.clone(), disconnect_tx)
            {
                let _ = old_dtx.send(());
            }
            room.spectator_conn_gen.insert(query.peer_id.clone(), gen);

            let mut initial_messages: Vec<String> = Vec::new();
            let viewer = spectator_room_snapshot(&room.snapshot);
            if room.snapshot.phase == "playing" && !room.action_log_truncated {
                let ts = room.active_start_ts.unwrap_or_else(now_ms);
                let init_data = room.active_init_data.clone().unwrap_or(Value::Null);
                initial_messages.push(
                    json!({
                        "type": "game_start",
                        "roomId": viewer.room_id,
                        "roundId": room.round_id,
                        "recovered": true,
                        "spectator": true,
                        "gameKey": viewer.game_key,
                        "fillWithAi": viewer.fill_with_ai,
                        "initData": init_data,
                        "room": viewer,
                        "ts": ts,
                    })
                    .to_string(),
                );
                initial_messages.extend(room.collect_replay_after_replayed(0));
            }
            initial_messages.push(json!({ "type": "room_state", "room": viewer }).to_string());
            room.broadcast_room_state(Some(&query.peer_id));
            let snap = room.snapshot.clone();
            Ok::<_, ()>((true, gen, snap, 255u8, initial_messages, None))
        } else {
            // 校验独立颁发的成员凭证与来源 IP 绑定。
            let auth_ok = room
                .member_auth
                .get(&query.peer_id)
                .map(|auth| {
                    !auth.token.is_empty()
                        && constant_time_eq(&auth.token, &query.token)
                        && ips_match(&auth.bound_ip, addr.ip())
                })
                .unwrap_or(false);
            if !auth_ok {
                return (StatusCode::FORBIDDEN, "成员凭证无效或来源不匹配").into_response();
            }
            let Some(member) = room
                .snapshot
                .members
                .iter_mut()
                .find(|m| m.peer_id == query.peer_id && !m.is_ai.unwrap_or(false) && m.role != "host")
            else {
                return (StatusCode::FORBIDDEN, "未获准加入该房间").into_response();
            };
            member.connected = true;
            if !query.name.is_empty() {
                member.nickname = sanitize_nickname(&query.name);
            }
            if !query.device.is_empty() {
                member.device_name = sanitize_short(&query.device, 48);
            }
            let member_seat = member.seat;
            room.member_disconnect_deadlines.remove(&query.peer_id);
            room.recompute_reconnect_wait();
            let gen = room.next_conn_gen;
            room.next_conn_gen += 1;
            room.member_senders.insert(query.peer_id.clone(), tx);
            room.member_disconnect
                .insert(query.peer_id.clone(), disconnect_tx);
            room.member_conn_gen.insert(query.peer_id.clone(), gen);

            // 在同一临界区内原子生成恢复帧序列（或中止无法恢复的对局），保证严格有序无漏步。
            let mut initial_messages: Vec<String> = Vec::new();
            let mut aborted_pair: Option<(RoomSnapshot, Value)> = None;
            if room.snapshot.phase == "lobby" {
                if query.round_id > 0 {
                    initial_messages.push(room.build_game_end_for_peer(
                        &query.peer_id,
                        "ended_while_offline",
                        now_ms(),
                    ));
                }
                let viewer = viewer_room_snapshot(&room.snapshot, &query.peer_id);
                initial_messages.push(json!({ "type": "room_state", "room": viewer }).to_string());
                room.broadcast_room_state(Some(&query.peer_id));
            } else if query.round_id != room.round_id {
                if !room.action_log_truncated {
                    initial_messages.push(room.build_game_start_for_peer(&query.peer_id, true));
                    initial_messages.extend(room.collect_replay_after_replayed(0));
                    let viewer = viewer_room_snapshot(&room.snapshot, &query.peer_id);
                    initial_messages.push(json!({ "type": "room_state", "room": viewer }).to_string());
                    room.broadcast_room_state(Some(&query.peer_id));
                } else {
                    let ts = now_ms();
                    let (aborted_snap, end_payload) =
                        room.abort_unrecoverable_round("resync_failed", ts, Some(&query.peer_id));
                    initial_messages.push(room.build_game_end_for_peer(
                        &query.peer_id,
                        "resync_failed",
                        ts,
                    ));
                    let viewer = viewer_room_snapshot(&room.snapshot, &query.peer_id);
                    initial_messages.push(json!({ "type": "room_state", "room": viewer }).to_string());
                    aborted_pair = Some((aborted_snap, end_payload));
                }
            } else if room.can_replay_from(query.last_seq) {
                initial_messages.extend(room.collect_replay_after(query.last_seq));
                let viewer = viewer_room_snapshot(&room.snapshot, &query.peer_id);
                initial_messages.push(json!({ "type": "room_state", "room": viewer }).to_string());
                room.broadcast_room_state(Some(&query.peer_id));
            } else {
                let ts = now_ms();
                let (aborted_snap, end_payload) =
                    room.abort_unrecoverable_round("resync_failed", ts, Some(&query.peer_id));
                initial_messages.push(room.build_game_end_for_peer(
                    &query.peer_id,
                    "resync_failed",
                    ts,
                ));
                let viewer = viewer_room_snapshot(&room.snapshot, &query.peer_id);
                initial_messages.push(json!({ "type": "room_state", "room": viewer }).to_string());
                aborted_pair = Some((aborted_snap, end_payload));
            }

            let snap = room.snapshot.clone();
            let aborted_event = aborted_pair.map(|(aborted_snap, end_payload)| {
                if st.status == "in_game" {
                    st.status = "idle".to_owned();
                }
                (aborted_snap, end_payload, build_self_packet(&st, "announce"))
            });
            Ok::<_, ()>((false, gen, snap, member_seat, initial_messages, aborted_event))
        }
    };
    let Ok((is_spec, conn_gen, room_snap, member_seat, initial_messages, aborted_event)) = validation else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "内部状态错误").into_response();
    };
    if let Some((aborted_snap, end_payload, packet)) = aborted_event {
        engine.send_udp_packet(&packet).await;
        engine.emit("game_end", end_payload);
        engine.emit("room_state", json!({ "room": aborted_snap }));
        engine.notify_tray_changed();
    } else {
        engine.emit("room_state", json!({ "room": room_snap }));
    }

    let room_id = query.room_id;
    let peer_id = query.peer_id;
    ws.max_message_size(MAX_WS_MESSAGE_BYTES)
        .max_frame_size(MAX_WS_MESSAGE_BYTES)
        .on_upgrade(move |socket| async move {
            if is_spec {
                handle_host_spectator_ws_socket(
                    engine,
                    socket,
                    rx,
                    disconnect_rx,
                    room_id,
                    peer_id,
                    conn_gen,
                    initial_messages,
                )
                .await;
            } else {
                handle_host_ws_socket(
                    engine,
                    socket,
                    rx,
                    disconnect_rx,
                    room_id,
                    peer_id,
                    member_seat,
                    conn_gen,
                    initial_messages,
                )
                .await;
            }
        })
        .into_response()
}

/// 拥堵补发辅助：先等待下行通道空出容量（`reserve`），再在同一状态锁内复核房间、回合与连接代际，
/// 序列化最新 `room_state` 并同步调用 `permit.send` 入队；若等待超时或通道已关闭，
/// 则摘除发送通道、触发旧 WS 立即断开并推进连接代际，促使访客重连后走权威状态同步（作者：Lethe）。
async fn retry_boss_control_state_or_evict(
    inner: Arc<Inner>,
    pid: String,
    tx: mpsc::Sender<String>,
    expected_room_id: String,
    expected_round_id: u64,
    expected_gen: Option<u64>,
    wait_timeout: Duration,
) -> bool {
    match tokio::time::timeout(wait_timeout, tx.reserve()).await {
        Ok(Ok(permit)) => {
            let st = inner.state.lock().await;
            let msg_opt = st.room.as_ref().and_then(|room| {
                if room.snapshot.room_id != expected_room_id
                    || room.round_id != expected_round_id
                    || room.snapshot.phase != "playing"
                    || !room.member_senders.contains_key(&pid)
                {
                    return None;
                }
                if let Some(conn_gen) = expected_gen {
                    if room.member_conn_gen.get(&pid) != Some(&conn_gen) {
                        return None;
                    }
                }
                let viewer = viewer_room_snapshot(&room.snapshot, &pid);
                Some(json!({ "type": "room_state", "room": viewer }).to_string())
            });
            return if let Some(state_msg) = msg_opt {
                // 持锁期间同步调用非阻塞 permit.send，避免校验与入队之间出现竞态窗口。
                permit.send(state_msg);
                true
            } else {
                drop(permit);
                false
            };
        }
        Err(_) | Ok(Err(_)) => {}
    }

    // 立即释放本任务持有的 Sender 克隆，保证摘除 member_senders 后接收端能立刻观察到关闭。
    drop(tx);
    let grace_info = {
        let mut st = inner.state.lock().await;
        if let Some(room) = &mut st.room {
            let gen_matches = match expected_gen {
                Some(conn_gen) => room.member_conn_gen.get(&pid).copied() == Some(conn_gen),
                None => true,
            };
            if room.snapshot.room_id == expected_room_id
                && room.round_id == expected_round_id
                && gen_matches
            {
                let had_sender = room.member_senders.remove(&pid).is_some();
                room.member_disconnect.remove(&pid);
                if had_sender {
                    // 推进连接代际，使旧 WS 协程退出时跳过重复的 grace 通知与定时器。
                    let next_gen = room.next_conn_gen;
                    room.next_conn_gen = room.next_conn_gen.saturating_add(1);
                    room.member_conn_gen.insert(pid.clone(), next_gen);
                    if let Some(m) = room
                        .snapshot
                        .members
                        .iter_mut()
                        .find(|m| m.peer_id == pid)
                    {
                        let now = now_ms();
                        let expires_at = now.saturating_add(MATCH_RECONNECT_TTL_MS);
                        m.connected = false;
                        let seat = m.seat;
                        room.member_disconnect_deadlines
                            .insert(pid.clone(), expires_at);
                        room.recompute_reconnect_wait();
                        let snap = room.snapshot.clone();
                        let left_msg = json!({
                            "type": "peer_left",
                            "roomId": expected_room_id,
                            "peerId": pid,
                            "seat": seat,
                            "grace": true,
                            "expiresAt": expires_at,
                        });
                        room.broadcast_raw(&left_msg.to_string(), Some(&pid));
                        room.broadcast_room_state(Some(&pid));
                        Some((left_msg, snap, seat, next_gen))
                    } else {
                        None
                    }
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        }
    };
    if let Some((left_msg, snap, seat, next_gen)) = grace_info {
        let engine = LanArcade(inner);
        engine.emit("peer_left", left_msg);
        engine.emit("room_state", json!({ "room": snap }));
        spawn_disconnect_grace_timer(engine, expected_room_id, pid, seat, next_gen);
    }
    false
}

/// 启动成员断线宽限回收定时器：宽限期届满且代际未更新、仍离线时回收座位（作者：Lethe）。
fn spawn_disconnect_grace_timer(
    engine: LanArcade,
    room_id: String,
    peer_id: String,
    seat: u8,
    conn_gen: u64,
) {
    spawn_disconnect_grace_timer_with_secs(
        engine,
        room_id,
        peer_id,
        seat,
        conn_gen,
        DISCONNECT_GRACE_SECS,
    );
}

fn spawn_disconnect_grace_timer_with_secs(
    engine: LanArcade,
    room_id: String,
    peer_id: String,
    seat: u8,
    conn_gen: u64,
    grace_secs: u64,
) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(grace_secs.max(1))).await;
        let evicted = {
            let mut st = engine.0.state.lock().await;
            if let Some(room) = &mut st.room {
                if room.snapshot.room_id == room_id
                    && room.member_conn_gen.get(&peer_id).copied() == Some(conn_gen)
                {
                    let still_offline = room
                        .snapshot
                        .members
                        .iter()
                        .any(|m| m.peer_id == peer_id && !m.connected);
                    if still_offline {
                        room.snapshot.members.retain(|m| m.peer_id != peer_id);
                        room.member_conn_gen.remove(&peer_id);
                        room.member_auth.remove(&peer_id);
                        room.member_disconnect.remove(&peer_id);
                        room.member_disconnect_deadlines.remove(&peer_id);
                        room.recompute_reconnect_wait();
                        let snap = room.snapshot.clone();
                        let left_msg = json!({
                            "type": "peer_left",
                            "roomId": room_id,
                            "peerId": peer_id,
                            "seat": seat,
                            "grace": false,
                        });
                        room.broadcast_raw(&left_msg.to_string(), None);
                        room.broadcast_room_state(None);
                        Some((left_msg, snap))
                    } else {
                        None
                    }
                } else {
                    None
                }
            } else {
                None
            }
        };
        if let Some((left_msg, snap)) = evicted {
            engine.emit("peer_left", left_msg);
            engine.emit("room_state", json!({ "room": snap }));
        }
    });
}

#[allow(clippy::too_many_arguments)]
async fn handle_host_spectator_ws_socket(
    engine: LanArcade,
    socket: WebSocket,
    mut rx: mpsc::Receiver<String>,
    mut disconnect_rx: oneshot::Receiver<()>,
    room_id: String,
    peer_id: String,
    conn_gen: u64,
    initial_messages: Vec<String>,
) {
    let (mut writer, mut reader) = socket.split();
    let mut initial_failed = false;
    for text in initial_messages {
        tokio::select! {
            _ = &mut disconnect_rx => {
                initial_failed = true;
                break;
            }
            res = writer.send(Message::Text(text.into())) => {
                if res.is_err() {
                    initial_failed = true;
                    break;
                }
            }
        }
    }
    if !initial_failed {
        loop {
            tokio::select! {
                _ = &mut disconnect_rx => break,
                outgoing = rx.recv() => {
                    match outgoing {
                        Some(text) => {
                            tokio::select! {
                                _ = &mut disconnect_rx => break,
                                res = writer.send(Message::Text(text.into())) => {
                                    if res.is_err() {
                                        break;
                                    }
                                }
                            }
                        }
                        None => break,
                    }
                }
                incoming = reader.next() => {
                    match incoming {
                        Some(Ok(Message::Text(text))) => {
                            let raw = text.as_str();
                            if raw.len() > MAX_WS_MESSAGE_BYTES {
                                continue;
                            }
                            let Ok(msg) = serde_json::from_str::<Value>(raw) else {
                                continue;
                            };
                            // 观战连接严格只读：仅允许 ping 与净化后的聊天消息。
                            handle_host_incoming_ws_msg(&engine, &room_id, &peer_id, 255, msg, true).await;
                        }
                        Some(Ok(Message::Ping(bytes))) => {
                            tokio::select! {
                                _ = &mut disconnect_rx => break,
                                res = writer.send(Message::Pong(bytes)) => {
                                    if res.is_err() {
                                        break;
                                    }
                                }
                            }
                        }
                        Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                        _ => {}
                    }
                }
            }
        }
    }

    let updated = {
        let mut st = engine.0.state.lock().await;
        if let Some(room) = &mut st.room {
            if room.snapshot.room_id == room_id
                && room.spectator_conn_gen.get(&peer_id).copied() == Some(conn_gen)
            {
                room.spectator_senders.remove(&peer_id);
                room.spectator_disconnect.remove(&peer_id);
                room.spectator_conn_gen.remove(&peer_id);
                room.spectator_auth.remove(&peer_id);
                room.snapshot.spectators.retain(|s| s.peer_id != peer_id);
                let snap = room.snapshot.clone();
                room.broadcast_room_state(None);
                Some(snap)
            } else {
                None
            }
        } else {
            None
        }
    };
    if let Some(snap) = updated {
        engine.emit("room_state", json!({ "room": snap }));
    }
}

#[allow(clippy::too_many_arguments)]
async fn handle_host_ws_socket(
    engine: LanArcade,
    socket: WebSocket,
    mut rx: mpsc::Receiver<String>,
    mut disconnect_rx: oneshot::Receiver<()>,
    room_id: String,
    peer_id: String,
    seat: u8,
    conn_gen: u64,
    initial_messages: Vec<String>,
) {
    let (mut writer, mut reader) = socket.split();
    let mut initial_failed = false;
    for text in initial_messages {
        tokio::select! {
            _ = &mut disconnect_rx => {
                initial_failed = true;
                break;
            }
            res = writer.send(Message::Text(text.into())) => {
                if res.is_err() {
                    initial_failed = true;
                    break;
                }
            }
        }
    }
    if !initial_failed {
        loop {
            tokio::select! {
                _ = &mut disconnect_rx => break,
                outgoing = rx.recv() => {
                    match outgoing {
                        Some(text) => {
                            tokio::select! {
                                _ = &mut disconnect_rx => break,
                                res = writer.send(Message::Text(text.into())) => {
                                    if res.is_err() {
                                        break;
                                    }
                                }
                            }
                        }
                        None => break,
                    }
                }
                incoming = reader.next() => {
                    match incoming {
                        Some(Ok(Message::Text(text))) => {
                            let raw = text.as_str();
                            if raw.len() > MAX_WS_MESSAGE_BYTES {
                                continue;
                            }
                            let Ok(msg) = serde_json::from_str::<Value>(raw) else {
                                continue;
                            };
                            handle_host_incoming_ws_msg(&engine, &room_id, &peer_id, seat, msg, false).await;
                        }
                        Some(Ok(Message::Ping(bytes))) => {
                            tokio::select! {
                                _ = &mut disconnect_rx => break,
                                res = writer.send(Message::Pong(bytes)) => {
                                    if res.is_err() {
                                        break;
                                    }
                                }
                            }
                        }
                        Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                        _ => {}
                    }
                }
            }
        }
    }

    // 断线宽限 20 分钟：立即标记 connected=false、记录截止时间并落盘快照，届满仍未重连则回收座位。
    let grace_info = {
        let mut st = engine.0.state.lock().await;
        if let Some(room) = &mut st.room {
            if room.snapshot.room_id == room_id
                && room.member_conn_gen.get(&peer_id).copied() == Some(conn_gen)
            {
                let now = now_ms();
                let expires_at = now.saturating_add(MATCH_RECONNECT_TTL_MS);
                room.member_senders.remove(&peer_id);
                room.member_disconnect.remove(&peer_id);
                if let Some(m) = room
                    .snapshot
                    .members
                    .iter_mut()
                    .find(|m| m.peer_id == peer_id)
                {
                    m.connected = false;
                }
                room.member_disconnect_deadlines
                    .insert(peer_id.clone(), expires_at);
                room.recompute_reconnect_wait();
                let persist_rec = if room.snapshot.phase == "playing"
                    && room.snapshot.game_key != "lounge"
                {
                    room.last_disk_flush_ms = now;
                    Some(room.to_persisted_record(
                        Some("waiting_reconnect"),
                        Some("peer_disconnected".to_owned()),
                        expires_at,
                        None,
                        now,
                    ))
                } else {
                    None
                };
                let snap = room.snapshot.clone();
                let left_msg = json!({
                    "type": "peer_left",
                    "roomId": room_id,
                    "peerId": peer_id,
                    "seat": seat,
                    "grace": true,
                    "expiresAt": expires_at,
                });
                room.broadcast_raw(&left_msg.to_string(), Some(&peer_id));
                room.broadcast_room_state(Some(&peer_id));
                Some((left_msg, snap, persist_rec))
            } else {
                None
            }
        } else {
            None
        }
    };

    if let Some((left_msg, snap, persist_rec)) = grace_info {
        if let Some(rec) = persist_rec {
            save_match_record_file(&engine.0.matches_dir, &rec);
        }
        engine.emit("peer_left", left_msg);
        engine.emit("room_state", json!({ "room": snap }));
        spawn_disconnect_grace_timer(engine, room_id, peer_id, seat, conn_gen);
    }
}

async fn handle_host_incoming_ws_msg(
    engine: &LanArcade,
    room_id: &str,
    peer_id: &str,
    seat: u8,
    msg: Value,
    is_spectator: bool,
) {
    let msg_type = msg.get("type").and_then(Value::as_str).unwrap_or("");
    match msg_type {
        "ping" => {
            let pong = json!({ "type": "pong", "ts": now_ms() }).to_string();
            let st = engine.0.state.lock().await;
            if let Some(room) = &st.room {
                if room.snapshot.room_id == room_id {
                    room.send_to_peer(peer_id, &pong);
                }
            }
        }
        "ready" => {
            if is_spectator {
                return;
            }
            let ready = msg.get("ready").and_then(Value::as_bool).unwrap_or(true);
            let snap = {
                let mut st = engine.0.state.lock().await;
                let Some(room) = &mut st.room else {
                    return;
                };
                if room.snapshot.room_id != room_id {
                    return;
                }
                if let Some(m) = room
                    .snapshot
                    .members
                    .iter_mut()
                    .find(|m| m.peer_id == peer_id)
                {
                    m.ready = Some(ready);
                }
                let snap = room.snapshot.clone();
                room.broadcast_room_state(None);
                snap
            };
            engine.emit("room_state", json!({ "room": snap }));
        }
        "game_action" => {
            if is_spectator {
                return;
            }
            let action_type = msg
                .get("actionType")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            if action_type.is_empty() {
                return;
            }
            // 纵深防御：房主 WS 入口直接丢弃访客发来的全员伪装指令（作者：Lethe）。
            if action_type == "boss_stealth" {
                return;
            }
            let payload = msg.get("payload").cloned().unwrap_or(Value::Null);
            let target_key = extract_rate_limit_target_key(&payload);
            let (forwarded, persist_rec) = {
                let mut st = engine.0.state.lock().await;
                if !st.rate_limiter.allow(peer_id, &action_type, target_key) {
                    return;
                }
                let Some(room) = &mut st.room else {
                    return;
                };
                if room.snapshot.room_id != room_id {
                    return;
                }
                if matches!(action_type.as_str(), "reset" | "auth_state" | "auth_move" | "auth_end") {
                    return;
                }
                if matches!(room.snapshot.game_key.as_str(), "mahjong" | "doudizhu")
                    && payload.get("seat").and_then(Value::as_u64).is_some_and(|s| s != seat as u64) {
                    return;
                }
                let is_playing = room.snapshot.phase == "playing";
                let round_id = room.round_id;
                let seq = if is_playing { room.next_action_seq } else { 0 };
                let ts = now_ms();
                let fwd = json!({
                    "type": "game_action",
                    "roomId": room_id,
                    "roundId": round_id,
                    "seq": seq,
                    "fromPeerId": peer_id,
                    "fromSeat": seat,
                    "actionType": action_type,
                    "payload": payload,
                    "ts": ts,
                });
                let fwd_str = fwd.to_string();
                if fwd_str.len() > MAX_WS_MESSAGE_BYTES {
                    return;
                }
                let mut rec_opt = None;
                if is_playing {
                    room.next_action_seq = room.next_action_seq.saturating_add(1);
                    room.record_action(round_id, seq, fwd_str.clone());
                    if room.snapshot.game_key != "lounge" {
                        let high_freq = is_high_freq_action(&action_type);
                        if !high_freq
                            || ts.saturating_sub(room.last_disk_flush_ms) >= DISK_FLUSH_THROTTLE_MS
                        {
                            room.last_disk_flush_ms = ts;
                            rec_opt = Some(room.to_persisted_record(
                                None,
                                None,
                                ts.saturating_add(MATCH_RECONNECT_TTL_MS),
                                None,
                                ts,
                            ));
                        }
                    }
                }
                room.broadcast_raw(&fwd_str, Some(peer_id));
                (fwd, rec_opt)
            };
            if let Some(rec) = persist_rec {
                save_match_record_file(&engine.0.matches_dir, &rec);
            }
            engine.emit("game_action", forwarded);
        }
        "chat" => {
            let text = msg
                .get("text")
                .and_then(Value::as_str)
                .map(|s| sanitize_short(s, 200))
                .unwrap_or_default();
            if text.is_empty() {
                return;
            }
            let forwarded = {
                let st = engine.0.state.lock().await;
                let Some(room) = &st.room else {
                    return;
                };
                if room.snapshot.room_id != room_id {
                    return;
                }
                let fwd = json!({
                    "type": "chat",
                    "roomId": room_id,
                    "fromPeerId": peer_id,
                    "fromSeat": seat,
                    "text": text,
                    "ts": now_ms(),
                });
                room.broadcast_raw(&fwd.to_string(), Some(peer_id));
                fwd
            };
            engine.emit("chat", forwarded);
        }
        _ => {}
    }
}

// ======================= 工具函数与网络辅助 =======================

fn build_invite_status_payload(inv: &OutgoingInvite) -> Value {
    json!({
        "inviteId": inv.invite_id,
        "peerId": inv.peer_id,
        "status": inv.status,
        "reason": inv.reason,
        "invite": inv,
    })
}

fn spectator_room_snapshot(room: &RoomSnapshot) -> RoomSnapshot {
    let mut out = room.clone();
    out.my_role = "spectator".to_owned();
    out.my_seat = 255;
    out.room_token.clear();
    out.invites.clear();
    out
}

fn viewer_room_snapshot(room: &RoomSnapshot, viewer_peer_id: &str) -> RoomSnapshot {
    let mut out = room.clone();
    if out.host_peer_id == viewer_peer_id {
        out.my_role = "host".to_owned();
        out.my_seat = 0;
    } else if let Some(m) = out.members.iter().find(|m| m.peer_id == viewer_peer_id) {
        out.my_role = "guest".to_owned();
        out.my_seat = m.seat;
        out.room_token.clear();
        out.invites.clear();
    } else {
        out.my_role = "spectator".to_owned();
        out.my_seat = 255;
        out.room_token.clear();
        out.invites.clear();
    }
    out
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (x, y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn normalize_room_for_peer(
    mut rs: RoomSnapshot,
    my_id: &str,
    fallback_seat: u8,
    fallback_token: &str,
    fallback_host_ip: &str,
    fallback_host_port: u16,
) -> RoomSnapshot {
    if rs.host_peer_id == my_id {
        rs.my_role = "host".to_owned();
        rs.my_seat = 0;
    } else if let Some(m) = rs.members.iter().find(|m| m.peer_id == my_id) {
        rs.my_role = "guest".to_owned();
        rs.my_seat = m.seat;
        rs.invites.clear();
    } else if fallback_seat == 255 || rs.my_role == "spectator" {
        rs.my_role = "spectator".to_owned();
        rs.my_seat = 255;
        rs.invites.clear();
    } else {
        rs.my_role = "guest".to_owned();
        rs.my_seat = fallback_seat;
        rs.invites.clear();
    }
    if rs.room_token.is_empty() && !fallback_token.is_empty() {
        rs.room_token = fallback_token.to_owned();
    }
    if rs.host_ip.is_empty() && !fallback_host_ip.is_empty() {
        rs.host_ip = fallback_host_ip.to_owned();
    }
    if rs.host_port == 0 && fallback_host_port > 0 {
        rs.host_port = fallback_host_port;
    }
    rs
}

fn extract_rate_limit_target_key(payload: &Value) -> Option<String> {
    let obj = payload.as_object()?;
    for field in ["seat", "who", "idx", "id"] {
        if let Some(val) = obj.get(field) {
            let s = match val {
                Value::String(s) if !s.is_empty() => s.clone(),
                Value::Number(n) => n.to_string(),
                Value::Bool(b) => b.to_string(),
                _ => continue,
            };
            return Some(format!("{field}:{s}"));
        }
    }
    None
}

fn parse_ip_flexible(raw: &str) -> Option<IpAddr> {
    let trimmed = raw.trim();
    let unwrapped = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed);
    unwrapped.parse::<IpAddr>().ok()
}

fn ips_match(expected: &str, actual: IpAddr) -> bool {
    let Some(expected_ip) = parse_ip_flexible(expected) else {
        return false;
    };
    let expected_canon = expected_ip.to_canonical();
    let actual_canon = actual.to_canonical();
    if expected_canon == actual_canon {
        return true;
    }
    // 兼容 IPv4/IPv6 loopback（127.0.0.1 vs ::1）。
    expected_canon.is_loopback() && actual_canon.is_loopback()
}

fn build_self_peer(st: &EngineState) -> Value {
    json!({
        "peerId": st.profile.peer_id,
        "nickname": st.profile.nickname,
        "deviceName": st.device_name,
        "status": st.status,
        "gameKey": st.game_key,
        "muted": st.profile.muted,
        "theme": st.theme,
    })
}

fn build_snapshot(st: &EngineState, extra_blocklist: &[String]) -> Value {
    let now = now_ms();
    let peers: Vec<PeerInfo> = st
        .peers
        .values()
        .filter(|p| p.manual.unwrap_or(false) || now.saturating_sub(p.last_seen_ms) <= PEER_STALE_MS)
        .cloned()
        .collect();
    let local_ips: Vec<String> = st.local_ips.iter().map(|i| i.to_string()).collect();
    let (nickname_valid, nickname_reason) =
        match validate_nickname(&st.profile.nickname, extra_blocklist) {
            Ok(_) => (true, Value::Null),
            Err(reason) => (false, Value::String(reason)),
        };
    json!({
        "profile": build_self_peer(st),
        "nicknameValid": nickname_valid,
        "nicknameReason": nickname_reason,
        "muted": st.profile.muted,
        "signalPort": st.signal_port,
        "localIps": local_ips,
        "backgroundEnabled": st.profile.background_enabled,
        "firewallHintDismissed": st.profile.firewall_hint_dismissed,
        "running": st.running,
        "pluginId": st.plugin_id,
        "peers": peers,
        "room": st.room.as_ref().map(|r| &r.snapshot),
        "invite": st.current_invite,
        "pendingJoin": st.pending_join,
    })
}

fn is_high_freq_action(action_type: &str) -> bool {
    matches!(
        action_type,
        "state" | "tick" | "input" | "cursor" | "move_pos" | "frame" | "stroke_move"
    )
}

fn is_safe_room_id(room_id: &str) -> bool {
    !room_id.is_empty()
        && room_id.len() <= 96
        && room_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn match_record_path(matches_dir: &PathBuf, room_id: &str) -> Option<PathBuf> {
    if !is_safe_room_id(room_id) {
        return None;
    }
    Some(matches_dir.join(format!("{room_id}.json")))
}

fn save_match_record_file(matches_dir: &PathBuf, record: &PersistedMatchRecord) {
    let Some(path) = match_record_path(matches_dir, &record.room_id) else {
        return;
    };
    let _ = fs::create_dir_all(matches_dir);
    let tmp = path.with_extension("json.tmp");
    if let Ok(bytes) = serde_json::to_vec(record) {
        if fs::write(&tmp, bytes).is_ok() {
            let _ = fs::rename(&tmp, &path);
        } else {
            let _ = fs::remove_file(&tmp);
        }
    }
    prune_match_records(matches_dir, MAX_SAVED_MATCHES);
}

fn load_match_record(matches_dir: &PathBuf, room_id: &str) -> Option<PersistedMatchRecord> {
    let path = match_record_path(matches_dir, room_id)?;
    let bytes = fs::read(path).ok()?;
    serde_json::from_slice::<PersistedMatchRecord>(&bytes).ok()
}

fn delete_match_record_file(matches_dir: &PathBuf, room_id: &str) {
    if let Some(path) = match_record_path(matches_dir, room_id) {
        let _ = fs::remove_file(path);
    }
}

fn prune_match_records(matches_dir: &PathBuf, max_keep: usize) {
    let Ok(entries) = fs::read_dir(matches_dir) else {
        return;
    };
    let now = now_ms();
    let mut items: Vec<(bool, u64, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        if let Ok(bytes) = fs::read(&path) {
            if let Ok(rec) = serde_json::from_slice::<PersistedMatchRecord>(&bytes) {
                let recoverable = matches!(rec.phase.as_str(), "playing" | "waiting_reconnect")
                    && rec.reconnect_expires_at > now;
                items.push((recoverable, rec.updated_at, path));
            }
        }
    }
    if items.len() <= max_keep {
        return;
    }
    // 优先保留仍在 20 分钟重连期内的记录，按 updated_at 倒序裁剪旧的已结束记录。
    items.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    for (_, _, stale_path) in items.into_iter().skip(max_keep) {
        let _ = fs::remove_file(stale_path);
    }
}

fn list_match_summaries(matches_dir: &PathBuf, now: u64) -> Vec<MatchRecordSummary> {
    let Ok(entries) = fs::read_dir(matches_dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        let Ok(rec) = serde_json::from_slice::<PersistedMatchRecord>(&bytes) else {
            continue;
        };
        let recoverable = matches!(rec.phase.as_str(), "playing" | "waiting_reconnect")
            && rec.reconnect_expires_at > now;
        let player_names = rec
            .members
            .iter()
            .filter(|m| !m.is_ai.unwrap_or(false))
            .map(|m| m.nickname.clone())
            .collect();
        out.push(MatchRecordSummary {
            room_id: rec.room_id,
            room_code: rec.room_code,
            game_key: rec.game_key,
            game_title: rec.game_title,
            my_role: rec.my_role,
            my_seat: rec.my_seat,
            host_peer_id: rec.host_peer_id,
            round_id: rec.round_id,
            phase: if !recoverable && matches!(rec.phase.as_str(), "playing" | "waiting_reconnect") {
                "expired".to_owned()
            } else {
                rec.phase
            },
            status_reason: rec.status_reason,
            started_at: rec.started_at,
            updated_at: rec.updated_at,
            ended_at: rec.ended_at,
            reconnect_expires_at: rec.reconnect_expires_at,
            recoverable,
            action_count: rec.action_log.len(),
            player_names,
        });
    }
    out.sort_by(|a, b| {
        b.recoverable
            .cmp(&a.recoverable)
            .then_with(|| b.updated_at.cmp(&a.updated_at))
    });
    out
}

fn build_self_packet(st: &EngineState, kind: &str) -> DiscoveryPacket {
    DiscoveryPacket {
        magic: DISCOVERY_MAGIC.to_owned(),
        ver: DISCOVERY_VER,
        kind: kind.to_owned(),
        peer_id: st.profile.peer_id.clone(),
        nickname: st.profile.nickname.clone(),
        device_name: st.device_name.clone(),
        signal_port: st.signal_port,
        status: st.status.clone(),
        game_key: st.game_key.clone(),
        room_id: st
            .room
            .as_ref()
            .map(|r| r.snapshot.room_id.clone())
            .unwrap_or_default(),
    }
}

fn parse_udp_packet(bytes: &[u8], self_peer_id: &str) -> Option<DiscoveryPacket> {
    if bytes.is_empty() || bytes.len() > MAX_UDP_PACKET_BYTES {
        return None;
    }
    let pkt: DiscoveryPacket = serde_json::from_slice(bytes).ok()?;
    if pkt.magic != DISCOVERY_MAGIC || pkt.ver != DISCOVERY_VER {
        return None;
    }
    if pkt.peer_id.is_empty() || pkt.peer_id == self_peer_id {
        return None;
    }
    if !matches!(pkt.kind.as_str(), "announce" | "bye") {
        return None;
    }
    Some(pkt)
}

/// 仅放行私网、回环及链路本地 IP（自动兼容 IPv4-mapped IPv6），拒绝公网地址连入。
pub(crate) fn is_lan_ip(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(v4) => v4.is_private() || v4.is_loopback() || v4.is_link_local(),
        IpAddr::V6(v6) => {
            if v6.is_loopback() {
                return true;
            }
            let seg0 = v6.segments()[0];
            // 唯一本地地址 fc00::/7 或链路本地地址 fe80::/10。
            (seg0 & 0xfe00) == 0xfc00 || (seg0 & 0xffc0) == 0xfe80
        }
    }
}

fn format_http_url(host: &str, port: u16, path: &str) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("http://[{host}]:{port}{path}")
    } else {
        format!("http://{host}:{port}{path}")
    }
}

fn format_ws_url(host: &str, port: u16, path: &str) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("ws://[{host}]:{port}{path}")
    } else {
        format!("ws://{host}:{port}{path}")
    }
}

fn bind_discovery_socket(port: u16) -> Option<UdpSocket> {
    let std_sock = StdUdpSocket::bind(SocketAddr::from(([0, 0, 0, 0], port))).ok()?;
    set_udp_reuse_addr(&std_sock);
    let _ = std_sock.set_broadcast(true);
    std_sock.set_nonblocking(true).ok()?;
    UdpSocket::from_std(std_sock).ok()
}

#[cfg(windows)]
fn set_udp_reuse_addr(sock: &StdUdpSocket) {
    use std::os::windows::io::AsRawSocket;
    #[link(name = "ws2_32")]
    extern "system" {
        fn setsockopt(
            s: usize,
            level: i32,
            optname: i32,
            optval: *const u8,
            optlen: i32,
        ) -> i32;
    }
    const SOL_SOCKET: i32 = 0xffff;
    const SO_REUSEADDR: i32 = 0x0004;
    let enabled: i32 = 1;
    unsafe {
        let _ = setsockopt(
            sock.as_raw_socket() as usize,
            SOL_SOCKET,
            SO_REUSEADDR,
            (&enabled as *const i32).cast::<u8>(),
            std::mem::size_of::<i32>() as i32,
        );
    }
}

#[cfg(unix)]
fn set_udp_reuse_addr(sock: &StdUdpSocket) {
    use std::os::unix::io::AsRawFd;
    extern "C" {
        fn setsockopt(
            sockfd: i32,
            level: i32,
            optname: i32,
            optval: *const u8,
            optlen: u32,
        ) -> i32;
    }
    #[cfg(any(
        target_os = "macos",
        target_os = "ios",
        target_os = "freebsd",
        target_os = "openbsd",
        target_os = "netbsd"
    ))]
    const SOL_SOCKET: i32 = 0xffff;
    #[cfg(not(any(
        target_os = "macos",
        target_os = "ios",
        target_os = "freebsd",
        target_os = "openbsd",
        target_os = "netbsd"
    )))]
    const SOL_SOCKET: i32 = 1;
    #[cfg(any(
        target_os = "macos",
        target_os = "ios",
        target_os = "freebsd",
        target_os = "openbsd",
        target_os = "netbsd"
    ))]
    const SO_REUSEADDR: i32 = 0x0004;
    #[cfg(not(any(
        target_os = "macos",
        target_os = "ios",
        target_os = "freebsd",
        target_os = "openbsd",
        target_os = "netbsd"
    )))]
    const SO_REUSEADDR: i32 = 2;
    let enabled: i32 = 1;
    unsafe {
        let _ = setsockopt(
            sock.as_raw_fd(),
            SOL_SOCKET,
            SO_REUSEADDR,
            (&enabled as *const i32).cast::<u8>(),
            std::mem::size_of::<i32>() as u32,
        );
    }
}

async fn send_udp_broadcast_raw(sock: &UdpSocket, local_ips: &[Ipv4Addr], packet: &DiscoveryPacket) {
    let Ok(bytes) = serde_json::to_vec(packet) else {
        return;
    };
    if bytes.len() > MAX_UDP_PACKET_BYTES {
        return;
    }
    let mut targets: HashSet<SocketAddr> = HashSet::new();
    targets.insert(SocketAddr::from((Ipv4Addr::BROADCAST, DISCOVERY_PORT)));
    for ip in local_ips {
        let [a, b, c, _] = ip.octets();
        targets.insert(SocketAddr::from((Ipv4Addr::new(a, b, c, 255), DISCOVERY_PORT)));
    }
    for target in targets {
        let _ = sock.send_to(&bytes, target).await;
    }
}

async fn discover_local_ipv4_addrs() -> Vec<Ipv4Addr> {
    tokio::task::spawn_blocking(|| {
        let mut set: HashSet<Ipv4Addr> = HashSet::new();
        // 无流量 UDP connect 读取默认出口 IPv4。
        if let Ok(sock) = StdUdpSocket::bind("0.0.0.0:0") {
            if sock.connect("223.5.5.5:80").is_ok() {
                if let Ok(SocketAddr::V4(addr)) = sock.local_addr() {
                    let ip = *addr.ip();
                    if is_routable_lan_ipv4(ip) {
                        set.insert(ip);
                    }
                }
            }
        }
        // 启动/手动刷新时解析一次多网卡 IPv4（不在后台常驻轮询子进程）。
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            if let Ok(out) = std::process::Command::new("ipconfig")
                .creation_flags(0x08000000)
                .output()
            {
                let text = String::from_utf8_lossy(&out.stdout);
                for line in text.lines() {
                    if !line.contains("IPv4") {
                        continue;
                    }
                    if let Some(ip_part) = line.rsplit(':').next() {
                        if let Ok(ip) = ip_part.trim().parse::<Ipv4Addr>() {
                            if is_routable_lan_ipv4(ip) {
                                set.insert(ip);
                            }
                        }
                    }
                }
            }
        }
        let mut list: Vec<Ipv4Addr> = set.into_iter().collect();
        list.sort();
        list
    })
    .await
    .unwrap_or_default()
}

fn is_routable_lan_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    if octets[0] == 127 || (octets[0] == 169 && octets[1] == 254) || octets[0] == 0 {
        return false;
    }
    ip.is_private()
}

fn load_or_create_profile(path: &PathBuf) -> PersistedProfile {
    if let Ok(bytes) = fs::read(path) {
        if let Ok(mut profile) = serde_json::from_slice::<PersistedProfile>(&bytes) {
            if profile.peer_id.trim().is_empty() {
                profile.peer_id = Uuid::new_v4().to_string();
            }
            if profile.nickname.trim().is_empty() {
                profile.nickname = default_nickname();
            }
            return profile;
        }
    }
    let profile = PersistedProfile {
        peer_id: Uuid::new_v4().to_string(),
        nickname: default_nickname(),
        muted: false,
        firewall_hint_dismissed: false,
        background_enabled: true,
    };
    save_profile(path, &profile);
    profile
}

fn save_profile(path: &PathBuf, profile: &PersistedProfile) {
    if let Ok(bytes) = serde_json::to_vec_pretty(profile) {
        let _ = fs::write(path, bytes);
    }
}

fn detect_device_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .map(|s| sanitize_short(&s, 48))
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "桌面设备".to_owned())
}

fn default_nickname() -> String {
    let host = detect_device_name();
    if host != "桌面设备" {
        return sanitize_nickname(&host);
    }
    let suffix = &Uuid::new_v4().simple().to_string()[..4];
    format!("摸鱼队友-{suffix}")
}

fn generate_room_code() -> String {
    let bytes = *Uuid::new_v4().as_bytes();
    let num = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    format!("{:06}", 100_000 + (num % 900_000))
}

fn normalize_status(raw: &str) -> &str {
    match raw {
        "idle" | "in_game" | "dnd" | "stealth" => raw,
        _ => "idle",
    }
}

fn sanitize_nickname(raw: &str) -> String {
    sanitize_short(raw, 24)
}

fn sanitize_short(raw: &str, max_chars: usize) -> String {
    raw.trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(max_chars)
        .collect()
}

fn sha256_hex(input: &[u8]) -> String {
    let d = digest(&SHA256, input);
    let mut out = String::with_capacity(d.as_ref().len() * 2);
    for b in d.as_ref() {
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn normalize_nickname_for_check(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.trim().chars() {
        let normalized = if ('\u{FF01}'..='\u{FF5E}').contains(&ch) {
            char::from_u32(ch as u32 - 0xFEE0).unwrap_or(ch)
        } else if ch == '\u{3000}' {
            ' '
        } else {
            ch
        };
        if matches!(normalized, '\u{200B}' | '\u{200C}' | '\u{200D}' | '\u{FEFF}') {
            continue;
        }
        if ('\u{4E00}'..='\u{9FFF}').contains(&normalized) || normalized.is_ascii_alphanumeric() {
            out.push(normalized.to_ascii_lowercase());
        }
    }
    out
}

fn is_blocked_nickname(normalized: &str, block_hashes: &[&str], extra_words: &[String]) -> bool {
    if normalized.is_empty() {
        return false;
    }
    let chars: Vec<char> = normalized.chars().collect();
    let max_win = chars.len().min(12);
    for len in 2..=max_win {
        for start in 0..=(chars.len() - len) {
            let slice: String = chars[start..start + len].iter().collect();
            let salted = format!("{NICK_HASH_SALT}{slice}");
            let h = sha256_hex(salted.as_bytes());
            if block_hashes.iter().any(|blocked| *blocked == h) {
                return true;
            }
        }
    }
    if chars.len() > 12 {
        let salted = format!("{NICK_HASH_SALT}{normalized}");
        let h = sha256_hex(salted.as_bytes());
        if block_hashes.iter().any(|blocked| *blocked == h) {
            return true;
        }
    }
    for word in extra_words {
        let nw = normalize_nickname_for_check(word);
        if !nw.is_empty() && normalized.contains(&nw) {
            return true;
        }
    }
    false
}

fn load_extra_blocklist(data_dir: &Path) -> Vec<String> {
    let path = data_dir.join(BLOCKLIST_FILE_NAME);
    let Ok(bytes) = fs::read(path) else {
        return Vec::new();
    };
    serde_json::from_slice::<Vec<String>>(&bytes)
        .unwrap_or_default()
        .into_iter()
        .map(|w| normalize_nickname_for_check(&w))
        .filter(|w| !w.is_empty())
        .collect()
}

fn validate_nickname(raw: &str, extra_words: &[String]) -> Result<String, String> {
    let trimmed = raw.trim();
    let normalized = normalize_nickname_for_check(trimmed);
    if is_blocked_nickname(&normalized, BLOCKED_NICK_HASHES, extra_words) {
        return Err("昵称包含不允许的敏感词，请更换合规中文名".to_owned());
    }
    if trimmed.to_ascii_lowercase().starts_with("dev_") {
        return Err("昵称不能使用默认设备前缀，请更换合规中文名".to_owned());
    }
    let char_count = trimmed.chars().count();
    if !(2..=8).contains(&char_count) {
        return Err("昵称长度需为 2~8 个字符".to_owned());
    }
    if !trimmed
        .chars()
        .all(|c| ('\u{4E00}'..='\u{9FFF}').contains(&c) || c.is_ascii_alphanumeric())
    {
        return Err("昵称仅支持中文、英文字母和数字".to_owned());
    }
    if !trimmed
        .chars()
        .any(|c| ('\u{4E00}'..='\u{9FFF}').contains(&c))
    {
        return Err("昵称须包含至少 1 个中文字符".to_owned());
    }
    Ok(trimmed.to_owned())
}

fn calc_total_due(principal: i64, interest_rate: u8) -> i64 {
    principal.saturating_add(
        principal
            .saturating_mul(interest_rate as i64)
            .saturating_add(99)
            / 100,
    )
}

fn is_loan_overdue(loan: &LoanRecord, now: u64) -> bool {
    loan.status == "active"
        && (loan.repay_due_at.is_some_and(|d| now > d)
            || loan.repay_rounds.is_some_and(|r| loan.rounds_elapsed >= r))
}

fn validate_loan_terms(
    amount: i64,
    interest_rate: u8,
    repay_mode: &str,
    repay_days: Option<u32>,
    repay_rounds: Option<u32>,
    now: u64,
) -> Result<(i64, u8, String, Option<u32>, Option<u32>, Option<u64>), String> {
    if !(1..=MAX_LOAN_AMOUNT).contains(&amount) {
        return Err(format!("借款金额需在 1~{MAX_LOAN_AMOUNT} 之间"));
    }
    if !matches!(interest_rate, 0 | 5 | 10) {
        return Err("利率仅支持 0%、5% 或 10%".to_owned());
    }
    match repay_mode {
        "days" => {
            let days = repay_days.unwrap_or(7);
            if !(1..=30).contains(&days) {
                return Err("按天还款周期需在 1~30 天之间".to_owned());
            }
            let due_at = now.saturating_add((days as u64).saturating_mul(MS_PER_DAY));
            Ok((amount, interest_rate, "days".to_owned(), Some(days), None, Some(due_at)))
        }
        "rounds" => {
            let rounds = repay_rounds.unwrap_or(10);
            if !(3..=50).contains(&rounds) {
                return Err("按局还款周期需在 3~50 局之间".to_owned());
            }
            Ok((amount, interest_rate, "rounds".to_owned(), None, Some(rounds), None))
        }
        _ => Err("还款方式仅支持 days 或 rounds".to_owned()),
    }
}

fn apply_loan_extension(
    loan: &mut LoanRecord,
    extra_days: Option<u32>,
    extra_rounds: Option<u32>,
    now: u64,
) -> Result<(), String> {
    match loan.repay_mode.as_str() {
        "days" => {
            let days = extra_days
                .filter(|d| (1..=30).contains(d))
                .ok_or_else(|| "展期天数需在 1~30 天之间".to_owned())?;
            let base = loan.repay_due_at.unwrap_or(now).max(now);
            loan.repay_due_at = Some(base.saturating_add((days as u64).saturating_mul(MS_PER_DAY)));
            loan.repay_days = Some(loan.repay_days.unwrap_or(0).saturating_add(days).min(365));
            loan.updated_at = now;
            Ok(())
        }
        "rounds" => {
            let rounds = extra_rounds
                .filter(|r| (1..=50).contains(r))
                .ok_or_else(|| "展期局数需在 1~50 局之间".to_owned())?;
            let base = loan.repay_rounds.unwrap_or(0).max(loan.rounds_elapsed);
            loan.repay_rounds = Some(base.checked_add(rounds).ok_or_else(|| "展期局数超出范围".to_owned())?);
            loan.updated_at = now;
            Ok(())
        }
        _ => Err("不支持的还款周期类型".to_owned()),
    }
}

fn is_zero_i64(value: &i64) -> bool { *value == 0 }

fn queue_loan_operation(loan: &mut LoanRecord, path: &str, peer_id: &str, body: &mut Value) {
    body["authToken"] = json!(loan.auth_token);
    body["operationId"] = json!(Uuid::new_v4().to_string());
    loan.pending_operations.push(json!({ "path": path, "peerId": peer_id, "body": body }));
    loan.pending_sync = true;
}

fn upsert_loan(loans: &mut Vec<LoanRecord>, record: LoanRecord) {
    if let Some(pos) = loans.iter().position(|l| l.loan_id == record.loan_id) {
        loans[pos] = record;
    } else {
        loans.push(record);
    }
    trim_loans(loans);
}

fn trim_loans(loans: &mut Vec<LoanRecord>) {
    if loans.len() <= MAX_LOANS {
        return;
    }
    loans.sort_by(|a, b| {
        let active_a = matches!(a.status.as_str(), "pending" | "active") || a.pending_sync;
        let active_b = matches!(b.status.as_str(), "pending" | "active") || b.pending_sync;
        active_b
            .cmp(&active_a)
            .then_with(|| b.updated_at.cmp(&a.updated_at))
    });
    let mut kept = 0;
    loans.retain(|l| {
        kept += 1;
        kept <= MAX_LOANS || matches!(l.status.as_str(), "pending" | "active") || l.pending_sync || !l.pending_operations.is_empty()
    });
}

fn compute_ledger_checksum(balance: i64, loans: &[LoanRecord], updated_at: u64) -> String {
    let payload = json!({
        "balance": balance,
        "loans": loans,
        "updatedAt": updated_at,
    });
    let bytes = serde_json::to_vec(&payload).unwrap_or_default();
    sha256_hex(&bytes)
}

fn verify_ledger_checksum(ledger: &EconomyLedgerFile) -> bool {
    if ledger.checksum.is_empty() {
        return false;
    }
    let expected = compute_ledger_checksum(ledger.balance, &ledger.loans, ledger.updated_at);
    constant_time_eq(&ledger.checksum, &expected)
}

fn load_ledger(path: &Path) -> EconomyLedgerFile {
    let Ok(bytes) = fs::read(path) else {
        return EconomyLedgerFile::default();
    };
    let Ok(mut ledger) = serde_json::from_slice::<EconomyLedgerFile>(&bytes) else {
        return EconomyLedgerFile::default();
    };
    if !verify_ledger_checksum(&ledger) {
        return EconomyLedgerFile::default();
    }
    ledger.balance = ledger.balance.clamp(DEBT_LIMIT, MAX_BALANCE);
    trim_loans(&mut ledger.loans);
    ledger
}

fn save_ledger(path: &Path, ledger: &mut EconomyLedgerFile) -> Result<(), String> {
    let result = (|| -> Result<(), String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|_| "创建账本目录失败".to_owned())?;
        }
        ledger.balance = ledger.balance.clamp(DEBT_LIMIT, MAX_BALANCE);
        trim_loans(&mut ledger.loans);
        ledger.updated_at = now_ms();
        ledger.checksum = compute_ledger_checksum(ledger.balance, &ledger.loans, ledger.updated_at);
        let tmp = path.with_extension("json.tmp");
        let bytes = serde_json::to_vec_pretty(ledger).map_err(|_| "序列化账本失败".to_owned())?;
        fs::write(&tmp, bytes).map_err(|_| "写入账本失败".to_owned())?;
        fs::OpenOptions::new().write(true).open(&tmp).and_then(|f| f.sync_all())
            .map_err(|_| "同步账本到磁盘失败".to_owned())?;
        fs::rename(&tmp, path).map_err(|_| "替换账本失败".to_owned())?;
        Ok(())
    })();
    if result.is_err() { *ledger = load_ledger(path); }
    result
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

// ======================= 单元测试 =======================

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("opsdeck-lan-test-{tag}-{}", Uuid::new_v4()));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    async fn spawn_test_server(engine: &LanArcade) -> (u16, JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        {
            let mut st = engine.0.state.lock().await;
            st.running = true;
            st.signal_port = port;
            st.local_ips = vec![Ipv4Addr::new(127, 0, 0, 1)];
        }
        let router = engine.build_router();
        let handle = tokio::spawn(async move {
            let service = router.into_make_service_with_connect_info::<SocketAddr>();
            let _ = axum::serve(listener, service).await;
        });
        (port, handle)
    }

    #[test]
    fn test_parse_udp_packet_filters() {
        let self_id = "self-peer";
        let valid = serde_json::to_vec(&json!({
            "magic": DISCOVERY_MAGIC,
            "ver": 1,
            "kind": "announce",
            "peerId": "other-peer",
            "nickname": "贷方测试",
            "deviceName": "PC-01",
            "signalPort": 43991,
            "status": "idle"
        }))
        .unwrap();
        assert!(parse_udp_packet(&valid, self_id).is_some());

        let bad_magic = serde_json::to_vec(&json!({
            "magic": "WRONG",
            "ver": 1,
            "kind": "announce",
            "peerId": "other-peer"
        }))
        .unwrap();
        assert!(parse_udp_packet(&bad_magic, self_id).is_none());

        let bad_ver = serde_json::to_vec(&json!({
            "magic": DISCOVERY_MAGIC,
            "ver": 2,
            "kind": "announce",
            "peerId": "other-peer"
        }))
        .unwrap();
        assert!(parse_udp_packet(&bad_ver, self_id).is_none());

        let from_self = serde_json::to_vec(&json!({
            "magic": DISCOVERY_MAGIC,
            "ver": 1,
            "kind": "announce",
            "peerId": self_id
        }))
        .unwrap();
        assert!(parse_udp_packet(&from_self, self_id).is_none());

        let oversized = vec![b' '; MAX_UDP_PACKET_BYTES + 1];
        assert!(parse_udp_packet(&oversized, self_id).is_none());
    }

    #[test]
    fn test_is_lan_ip() {
        assert!(is_lan_ip("192.168.1.10".parse().unwrap()));
        assert!(is_lan_ip("10.0.0.5".parse().unwrap()));
        assert!(is_lan_ip("172.16.8.9".parse().unwrap()));
        assert!(is_lan_ip("127.0.0.1".parse().unwrap()));
        assert!(is_lan_ip("169.254.12.34".parse().unwrap()));
        assert!(is_lan_ip("::ffff:192.168.3.4".parse().unwrap()));
        assert!(is_lan_ip("::1".parse().unwrap()));

        assert!(!is_lan_ip("8.8.8.8".parse().unwrap()));
        assert!(!is_lan_ip("114.114.114.114".parse().unwrap()));
        assert!(!is_lan_ip("172.32.0.1".parse().unwrap()));
        assert!(!is_lan_ip("::ffff:8.8.8.8".parse().unwrap()));
    }

    #[tokio::test]
    async fn test_invite_rejected_when_dnd_stealth_in_game() {
        let dir = temp_dir("status");
        let target = LanArcade::new_for_test(dir.clone(), "受邀者");
        let (port, server) = spawn_test_server(&target).await;
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let url = format!("http://127.0.0.1:{port}/lan/invite");

        for (status, expected) in [("dnd", "dnd"), ("stealth", "stealth"), ("in_game", "busy")] {
            target
                .handle_host_call("lan.setProfile", &json!({ "status": status }), false)
                .await
                .unwrap();
            let resp: Value = client
                .post(&url)
                .json(&json!({
                    "inviteId": format!("inv-{status}"),
                    "roomId": "room-1",
                    "hostPeerId": "host-1",
                    "hostPort": 43991
                }))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            assert_eq!(resp["delivery"], expected);
            let inv = target
                .handle_host_call("lan.getInvite", &json!({}), true)
                .await
                .unwrap();
            assert!(inv["invite"].is_null());
        }

        // 邀请弹窗越权拦截。
        assert!(target
            .handle_host_call("lan.createRoom", &json!({ "gameKey": "gomoku" }), true)
            .await
            .is_err());

        server.abort();
        let _ = fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn test_atomic_seat_locking_prevents_overfill() {
        let dir = temp_dir("seats");
        let host = LanArcade::new_for_test(dir.clone(), "房主");
        let (port, server) = spawn_test_server(&host).await;
        let created = host
            .handle_host_call(
                "lan.createRoom",
                &json!({ "gameKey": "gomoku", "gameTitle": "五子棋", "maxPlayers": 2 }),
                false,
            )
            .await
            .unwrap();
        let room_id = created["room"]["roomId"].as_str().unwrap().to_owned();
        let now = now_ms();
        {
            let mut st = host.0.state.lock().await;
            let room = st.room.as_mut().unwrap();
            for idx in 1..=3 {
                room.snapshot.invites.push(OutgoingInvite {
                    invite_id: format!("inv-{idx}"),
                    peer_id: format!("guest-{idx}"),
                    peer_name: format!("访客{idx}"),
                    device_name: "PC".to_owned(),
                    peer_ip: Some("127.0.0.1".to_owned()),
                    status: "pending".to_owned(),
                    reason: None,
                    created_at: now,
                    expires_at: now + INVITE_TIMEOUT_MS,
                });
            }
        }
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let reply_url = format!("http://127.0.0.1:{port}/lan/invite-reply");

        let req = |idx: u8| {
            let c = client.clone();
            let u = reply_url.clone();
            let r = room_id.clone();
            async move {
                c.post(u)
                    .json(&json!({
                        "inviteId": format!("inv-{idx}"),
                        "roomId": r,
                        "peerId": format!("guest-{idx}"),
                        "nickname": format!("访客{idx}"),
                        "deviceName": "PC",
                        "decision": "accept"
                    }))
                    .send()
                    .await
                    .unwrap()
                    .json::<Value>()
                    .await
                    .unwrap()
            }
        };

        let (r1, r2, r3) = tokio::join!(req(1), req(2), req(3));
        let results = [r1, r2, r3];
        let accepted: Vec<&Value> = results
            .iter()
            .filter(|v| v["accepted"].as_bool() == Some(true))
            .collect();
        let full: Vec<&Value> = results
            .iter()
            .filter(|v| v["accepted"].as_bool() == Some(false) && v["reason"] == "room_full")
            .collect();
        assert_eq!(accepted.len(), 1);
        assert_eq!(accepted[0]["seat"], 1);
        assert_eq!(full.len(), 2);
        assert!(full.iter().all(|v| v.get("room").is_none()));

        server.abort();
        let _ = fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn test_invite_reply_rejects_unauthorized_expired_cancelled_and_wrong_ip() {
        let dir = temp_dir("invite-auth");
        let host = LanArcade::new_for_test(dir.clone(), "房主");
        let mut events = host.subscribe();
        let (port, server) = spawn_test_server(&host).await;
        let created = host
            .handle_host_call(
                "lan.createRoom",
                &json!({ "gameKey": "gomoku", "gameTitle": "五子棋", "maxPlayers": 4 }),
                false,
            )
            .await
            .unwrap();
        let room_id = created["room"]["roomId"].as_str().unwrap().to_owned();
        let now = now_ms();
        {
            let mut st = host.0.state.lock().await;
            let room = st.room.as_mut().unwrap();
            room.snapshot.invites.push(OutgoingInvite {
                invite_id: "inv-ok".to_owned(),
                peer_id: "guest-ok".to_owned(),
                peer_name: "合法访客".to_owned(),
                device_name: "PC".to_owned(),
                peer_ip: Some("::1".to_owned()), // 验证 IPv6 loopback 与 127.0.0.1 兼容。
                status: "pending".to_owned(),
                reason: None,
                created_at: now,
                expires_at: now + INVITE_TIMEOUT_MS,
            });
            room.snapshot.invites.push(OutgoingInvite {
                invite_id: "inv-wrong-ip".to_owned(),
                peer_id: "guest-ip".to_owned(),
                peer_name: "错IP访客".to_owned(),
                device_name: "PC".to_owned(),
                peer_ip: Some("192.168.99.88".to_owned()),
                status: "pending".to_owned(),
                reason: None,
                created_at: now,
                expires_at: now + INVITE_TIMEOUT_MS,
            });
            room.snapshot.invites.push(OutgoingInvite {
                invite_id: "inv-cancelled".to_owned(),
                peer_id: "guest-cancel".to_owned(),
                peer_name: "已取消访客".to_owned(),
                device_name: "PC".to_owned(),
                peer_ip: Some("127.0.0.1".to_owned()),
                status: "cancelled".to_owned(),
                reason: Some("cancelled".to_owned()),
                created_at: now,
                expires_at: now + INVITE_TIMEOUT_MS,
            });
            room.snapshot.invites.push(OutgoingInvite {
                invite_id: "inv-expired".to_owned(),
                peer_id: "guest-exp".to_owned(),
                peer_name: "已过期访客".to_owned(),
                device_name: "PC".to_owned(),
                peer_ip: Some("127.0.0.1".to_owned()),
                status: "pending".to_owned(),
                reason: None,
                created_at: now.saturating_sub(INVITE_TIMEOUT_MS + 1000),
                expires_at: now.saturating_sub(1),
            });
        }

        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let reply_url = format!("http://127.0.0.1:{port}/lan/invite-reply");
        let send_reply = |invite_id: &str, peer_id: &str| {
            let c = client.clone();
            let u = reply_url.clone();
            let r = room_id.clone();
            let inv = invite_id.to_owned();
            let pid = peer_id.to_owned();
            async move {
                let resp = c
                    .post(u)
                    .json(&json!({
                        "inviteId": inv,
                        "roomId": r,
                        "peerId": pid,
                        "nickname": "访客",
                        "deviceName": "PC",
                        "decision": "accept"
                    }))
                    .send()
                    .await
                    .unwrap();
                let status = resp.status();
                let body = resp.json::<Value>().await.unwrap();
                (status, body)
            }
        };

        // 1) 从未创建的邀请
        let (st1, b1) = send_reply("inv-missing", "guest-x").await;
        assert_eq!(st1, StatusCode::FORBIDDEN);
        assert_eq!(b1["ok"], false);
        assert_eq!(b1["accepted"], false);
        assert_eq!(b1["reason"], "unauthorized");
        assert!(b1.get("room").is_none());

        // 2) peerId 不匹配
        let (st2, b2) = send_reply("inv-ok", "guest-impostor").await;
        assert_eq!(st2, StatusCode::FORBIDDEN);
        assert_eq!(b2["accepted"], false);
        assert_eq!(b2["reason"], "unauthorized");
        assert!(b2.get("room").is_none());

        // 3) 来源 IP 不匹配
        let (st3, b3) = send_reply("inv-wrong-ip", "guest-ip").await;
        assert_eq!(st3, StatusCode::FORBIDDEN);
        assert_eq!(b3["accepted"], false);
        assert_eq!(b3["reason"], "unauthorized");
        assert!(b3.get("room").is_none());

        // 4) 已取消
        let (st4, b4) = send_reply("inv-cancelled", "guest-cancel").await;
        assert_eq!(st4, StatusCode::OK);
        assert_eq!(b4["accepted"], false);
        assert_eq!(b4["reason"], "cancelled");
        assert!(b4.get("room").is_none());

        // 5) 已过期 -> 状态置为 timeout 并推送 invite_status
        let (st5, b5) = send_reply("inv-expired", "guest-exp").await;
        assert_eq!(st5, StatusCode::OK);
        assert_eq!(b5["accepted"], false);
        assert_eq!(b5["reason"], "expired");
        assert!(b5.get("room").is_none());
        let mut saw_timeout_event = false;
        while let Ok(ev) = events.try_recv() {
            if ev["event"] == "invite_status"
                && ev["data"]["inviteId"] == "inv-expired"
                && ev["data"]["peerId"] == "guest-exp"
                && ev["data"]["status"] == "timeout"
            {
                saw_timeout_event = true;
            }
        }
        assert!(saw_timeout_event, "expired invite should emit timeout invite_status");

        // 以上失败均未占座
        let snap_before = host.snapshot().await;
        assert_eq!(snap_before["room"]["members"].as_array().unwrap().len(), 1);

        // 6) 合法邀请（含 ::1 与 127.0.0.1 loopback 兼容）首次接受成功，颁发独立 wsToken 且不泄漏房间令牌
        let (st6, b6) = send_reply("inv-ok", "guest-ok").await;
        assert_eq!(st6, StatusCode::OK);
        assert_eq!(b6["accepted"], true);
        assert_eq!(b6["seat"], 1);
        assert_eq!(b6["room"]["myRole"], "guest");
        assert_eq!(b6["room"]["mySeat"], 1);
        assert_eq!(b6["room"]["roomToken"], "");
        assert!(b6["wsToken"].as_str().map(|s| !s.is_empty()).unwrap_or(false));

        // 7) 重复接受同一邀请被拒且不返回 roomToken/wsToken
        let (st7, b7) = send_reply("inv-ok", "guest-ok").await;
        assert_eq!(st7, StatusCode::BAD_REQUEST);
        assert_eq!(b7["accepted"], false);
        assert_eq!(b7["reason"], "invalid_invite");
        assert!(b7.get("room").is_none());
        assert!(b7.get("wsToken").is_none());

        server.abort();
        let _ = fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn test_ws_auth_blocks_host_impersonation_wrong_token_and_ip() {
        let dir_h = temp_dir("ws-auth-h");
        let dir_g = temp_dir("ws-auth-g");
        let host = LanArcade::new_for_test(dir_h.clone(), "房主");
        let guest = LanArcade::new_for_test(dir_g.clone(), "访客");
        let (host_port, host_server) = spawn_test_server(&host).await;
        let (_guest_port, guest_server) = spawn_test_server(&guest).await;

        let created = host
            .handle_host_call(
                "lan.createRoom",
                &json!({ "gameKey": "gomoku", "gameTitle": "五子棋", "maxPlayers": 4 }),
                false,
            )
            .await
            .unwrap();
        let room_id = created["room"]["roomId"].as_str().unwrap().to_owned();
        let host_peer_id = created["room"]["hostPeerId"].as_str().unwrap().to_owned();
        let host_room_token = created["room"]["roomToken"].as_str().unwrap().to_owned();

        // 模拟向访客发出邀请并验证 /lan/invite 载荷绝不含 roomToken
        let probed = host
            .handle_host_call(
                "lan.probePeer",
                &json!({ "host": "127.0.0.1", "port": _guest_port }),
                false,
            )
            .await
            .unwrap();
        let guest_peer_id = probed["peer"]["peerId"].as_str().unwrap().to_owned();
        let inv_res = host
            .handle_host_call("lan.invitePeer", &json!({ "peerId": guest_peer_id }), false)
            .await
            .unwrap();
        let invite_id = inv_res["invite"]["inviteId"].as_str().unwrap().to_owned();
        let guest_inv = guest
            .handle_host_call("lan.getInvite", &json!({}), true)
            .await
            .unwrap();
        assert!(guest_inv["invite"].get("roomToken").is_none());

        // 访客接受邀请取得专属 wsToken
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let reply_body: Value = client
            .post(format!("http://127.0.0.1:{host_port}/lan/invite-reply"))
            .json(&json!({
                "inviteId": invite_id,
                "roomId": room_id,
                "peerId": guest_peer_id,
                "nickname": "访客",
                "deviceName": "PC",
                "decision": "accept"
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(reply_body["accepted"], true);
        assert_eq!(reply_body["room"]["roomToken"], "");
        let guest_ws_token = reply_body["wsToken"].as_str().unwrap().to_owned();
        assert_ne!(guest_ws_token, host_room_token);

        let try_ws = |peer_id: &str, token: &str| {
            let url = format!(
                "ws://127.0.0.1:{host_port}/lan/room-ws?roomId={room_id}&token={token}&peerId={peer_id}"
            );
            async move { tokio_tungstenite::connect_async(&url).await }
        };

        // 1) 禁止冒用房主身份（即使持有 host_room_token 或 guest_ws_token）
        let err_host_1 = try_ws(&host_peer_id, &host_room_token).await.unwrap_err();
        match err_host_1 {
            tokio_tungstenite::tungstenite::Error::Http(resp) => {
                assert_eq!(resp.status().as_u16(), 403);
            }
            other => panic!("expected 403 for host impersonation, got {other:?}"),
        }
        let err_host_2 = try_ws(&host_peer_id, &guest_ws_token).await.unwrap_err();
        match err_host_2 {
            tokio_tungstenite::tungstenite::Error::Http(resp) => {
                assert_eq!(resp.status().as_u16(), 403);
            }
            other => panic!("expected 403 for host impersonation with guest token, got {other:?}"),
        }

        // 2) 禁止使用共享房主令牌冒充访客
        let err_shared = try_ws(&guest_peer_id, &host_room_token).await.unwrap_err();
        match err_shared {
            tokio_tungstenite::tungstenite::Error::Http(resp) => {
                assert_eq!(resp.status().as_u16(), 403);
            }
            other => panic!("expected 403 for shared room_token on ws, got {other:?}"),
        }

        // 3) 绑定 IP 不匹配时拒绝
        {
            let mut st = host.0.state.lock().await;
            let room = st.room.as_mut().unwrap();
            room.member_auth.get_mut(&guest_peer_id).unwrap().bound_ip =
                "192.168.88.77".to_owned();
        }
        let err_ip = try_ws(&guest_peer_id, &guest_ws_token).await.unwrap_err();
        match err_ip {
            tokio_tungstenite::tungstenite::Error::Http(resp) => {
                assert_eq!(resp.status().as_u16(), 403);
            }
            other => panic!("expected 403 for wrong bound ip, got {other:?}"),
        }

        // 4) 恢复匹配 IP 后合法访客连接成功
        {
            let mut st = host.0.state.lock().await;
            let room = st.room.as_mut().unwrap();
            room.member_auth.get_mut(&guest_peer_id).unwrap().bound_ip = "127.0.0.1".to_owned();
        }
        let (ws_ok, _) = try_ws(&guest_peer_id, &guest_ws_token).await.unwrap();
        drop(ws_ok);

        // 5) 成员被移除/凭证撤销后拒绝重连
        {
            let mut st = host.0.state.lock().await;
            let room = st.room.as_mut().unwrap();
            room.member_auth.remove(&guest_peer_id);
        }
        let err_revoked = try_ws(&guest_peer_id, &guest_ws_token).await.unwrap_err();
        match err_revoked {
            tokio_tungstenite::tungstenite::Error::Http(resp) => {
                assert_eq!(resp.status().as_u16(), 403);
            }
            other => panic!("expected 403 for revoked member, got {other:?}"),
        }

        host_server.abort();
        guest_server.abort();
        let _ = fs::remove_dir_all(dir_h);
        let _ = fs::remove_dir_all(dir_g);
    }

    #[tokio::test]
    async fn test_reconnect_recovers_missed_start_restart_actions_and_aborts_on_gap() {
        let dir_h = temp_dir("resync-h");
        let host = LanArcade::new_for_test(dir_h.clone(), "房主");
        let (host_port, host_server) = spawn_test_server(&host).await;
        let created = host
            .handle_host_call(
                "lan.createRoom",
                &json!({ "gameKey": "gomoku", "gameTitle": "五子棋", "maxPlayers": 2 }),
                false,
            )
            .await
            .unwrap();
        let room_id = created["room"]["roomId"].as_str().unwrap().to_owned();
        let guest_id = "guest-resync".to_owned();
        let guest_tok = "guest-tok-resync".to_owned();
        {
            let mut st = host.0.state.lock().await;
            let room = st.room.as_mut().unwrap();
            room.snapshot.members.push(RoomMember {
                peer_id: guest_id.clone(),
                nickname: "访客".to_owned(),
                device_name: "PC".to_owned(),
                seat: 1,
                role: "guest".to_owned(),
                connected: false,
                is_ai: None,
                ready: Some(true),
            });
            room.member_auth.insert(
                guest_id.clone(),
                MemberAuth {
                    token: guest_tok.clone(),
                    bound_ip: "127.0.0.1".to_owned(),
                },
            );
        }

        // 先开第 1 局并走 2 步（模拟访客在 lobby 断线期间房主开局并落子）。
        {
            let mut st = host.0.state.lock().await;
            let room = st.room.as_mut().unwrap();
            room.snapshot.members[1].connected = true;
        }
        host.handle_host_call(
            "lan.startGame",
            &json!({ "initData": { "seed": 111 } }),
            false,
        )
        .await
        .unwrap();
        host.handle_host_call(
            "lan.sendAction",
            &json!({ "actionType": "move", "payload": { "x": 1, "y": 1 } }),
            false,
        )
        .await
        .unwrap();
        host.handle_host_call(
            "lan.sendAction",
            &json!({ "actionType": "move", "payload": { "x": 2, "y": 2 } }),
            false,
        )
        .await
        .unwrap();

        let connect_and_read = |round_id: u64, last_seq: u64, expected: usize| {
            let room_id = room_id.clone();
            let guest_tok = guest_tok.clone();
            let guest_id = guest_id.clone();
            async move {
                let url = format!(
                    "ws://127.0.0.1:{host_port}/lan/room-ws?roomId={room_id}&token={guest_tok}&peerId={guest_id}&roundId={round_id}&lastSeq={last_seq}"
                );
                let (stream, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
                let (_, mut reader) = stream.split();
                let mut msgs = Vec::new();
                for _ in 0..expected {
                    let item = tokio::time::timeout(Duration::from_secs(2), reader.next())
                        .await
                        .unwrap()
                        .unwrap()
                        .unwrap();
                    if let WsClientMessage::Text(txt) = item {
                        msgs.push(serde_json::from_str::<Value>(txt.as_str()).unwrap());
                    }
                }
                msgs
            }
        };

        // 1) 从 round=0 重连 -> 收到 recovered game_start(round=1, seed=111) + seq=1,2 + room_state
        let msgs1 = connect_and_read(0, 0, 4).await;
        assert_eq!(msgs1[0]["type"], "game_start");
        assert_eq!(msgs1[0]["roundId"], 1);
        assert_eq!(msgs1[0]["recovered"], true);
        assert_eq!(msgs1[0]["initData"]["seed"], 111);
        assert_eq!(msgs1[0]["room"]["myRole"], "guest");
        assert_eq!(msgs1[0]["room"]["mySeat"], 1);
        assert_eq!(msgs1[1]["type"], "game_action");
        assert_eq!(msgs1[1]["seq"], 1);
        assert_eq!(msgs1[1]["replayed"], true);
        assert_eq!(msgs1[2]["type"], "game_action");
        assert_eq!(msgs1[2]["seq"], 2);
        assert_eq!(msgs1[2]["replayed"], true);
        assert_eq!(msgs1[3]["type"], "room_state");
        assert_eq!(msgs1[3]["room"]["roundId"], 1);

        // 2) 房主重开第 2 局并走 1 步，同时记录 1 步访客自身动作；访客持旧 round=1, lastSeq=2 重连 -> 全量补发均带 replayed=true
        host.handle_host_call(
            "lan.startGame",
            &json!({ "initData": { "seed": 222 } }),
            false,
        )
        .await
        .unwrap();
        host.handle_host_call(
            "lan.sendAction",
            &json!({ "actionType": "move", "payload": { "x": 7, "y": 7 } }),
            false,
        )
        .await
        .unwrap();
        {
            let mut st = host.0.state.lock().await;
            let room = st.room.as_mut().unwrap();
            let seq = room.next_action_seq;
            let guest_msg = json!({
                "type": "game_action",
                "roomId": room.snapshot.room_id,
                "roundId": room.round_id,
                "seq": seq,
                "fromPeerId": guest_id,
                "fromSeat": 1,
                "actionType": "move",
                "payload": { "x": 9, "y": 9 },
                "ts": now_ms(),
            })
            .to_string();
            room.next_action_seq = room.next_action_seq.saturating_add(1);
            room.record_action(room.round_id, seq, guest_msg);
        }
        let msgs2 = connect_and_read(1, 2, 4).await;
        assert_eq!(msgs2[0]["type"], "game_start");
        assert_eq!(msgs2[0]["roundId"], 2);
        assert_eq!(msgs2[0]["initData"]["seed"], 222);
        assert_eq!(msgs2[1]["type"], "game_action");
        assert_eq!(msgs2[1]["seq"], 1);
        assert_eq!(msgs2[1]["payload"]["x"], 7);
        assert_eq!(msgs2[1]["replayed"], true);
        assert_eq!(msgs2[2]["type"], "game_action");
        assert_eq!(msgs2[2]["seq"], 2);
        assert_eq!(msgs2[2]["fromPeerId"], guest_id);
        assert_eq!(msgs2[2]["payload"]["x"], 9);
        assert_eq!(msgs2[2]["replayed"], true);
        assert_eq!(msgs2[3]["type"], "room_state");
        assert_eq!(msgs2[3]["room"]["roundId"], 2);

        // 3) 同局补发：第 2 局再走 1 步，访客以 round=2, lastSeq=2 重连 -> 不重发 game_start，只补 seq=3 且不附加 replayed
        host.handle_host_call(
            "lan.sendAction",
            &json!({ "actionType": "move", "payload": { "x": 8, "y": 8 } }),
            false,
        )
        .await
        .unwrap();
        let msgs3 = connect_and_read(2, 2, 2).await;
        assert_eq!(msgs3[0]["type"], "game_action");
        assert_eq!(msgs3[0]["seq"], 3);
        assert_eq!(msgs3[0]["payload"]["x"], 8);
        assert!(msgs3[0].get("replayed").is_none());
        assert_eq!(msgs3[1]["type"], "room_state");
        assert_eq!(msgs3[1]["room"]["roundId"], 2);

        // 4) 动作缓冲溢出（无法恢复）-> 明确中止对局回大厅，下发 game_end(resync_failed) + room_state(lobby)
        {
            let mut st = host.0.state.lock().await;
            let room = st.room.as_mut().unwrap();
            room.action_log.clear();
            room.action_log_truncated = true;
        }
        let msgs4 = connect_and_read(2, 0, 2).await;
        assert_eq!(msgs4[0]["type"], "game_end");
        assert_eq!(msgs4[0]["reason"], "resync_failed");
        assert_eq!(msgs4[1]["type"], "room_state");
        assert_eq!(msgs4[1]["room"]["phase"], "lobby");

        // 5) 离线期间房主结束对局：访客持 round=2 重连 -> 收到 ended_while_offline + room_state(lobby)
        let msgs5 = connect_and_read(2, 0, 2).await;
        assert_eq!(msgs5[0]["type"], "game_end");
        assert_eq!(msgs5[0]["reason"], "ended_while_offline");
        assert_eq!(msgs5[1]["type"], "room_state");
        assert_eq!(msgs5[1]["room"]["phase"], "lobby");

        host_server.abort();
        let _ = fs::remove_dir_all(dir_h);
    }

    #[tokio::test]
    async fn test_guest_receives_correct_role_and_seat_on_game_start() {
        let dir = temp_dir("guest-role");
        let guest = LanArcade::new_for_test(dir.clone(), "访客B");
        let mut events = guest.subscribe();
        let guest_id = guest.0.state.lock().await.profile.peer_id.clone();

        let room_snapshot = RoomSnapshot {
            room_id: "room-role-1".to_owned(),
            room_code: "123456".to_owned(),
            room_token: "secret-tok".to_owned(),
            game_key: "gomoku".to_owned(),
            game_title: "五子棋".to_owned(),
            max_players: 2,
            host_peer_id: "host-a".to_owned(),
            host_ip: "127.0.0.1".to_owned(),
            host_port: 43991,
            my_role: "guest".to_owned(),
            my_seat: 1,
            phase: "lobby".to_owned(),
            round_id: 0,
            fill_with_ai: false,
            boss_control: None,
            spectators: Vec::new(),
            paused_for_reconnect: None,
            allow_spectate: Some(true),
            members: vec![
                RoomMember {
                    peer_id: "host-a".to_owned(),
                    nickname: "房主A".to_owned(),
                    device_name: "PC-A".to_owned(),
                    seat: 0,
                    role: "host".to_owned(),
                    connected: true,
                    is_ai: None,
                    ready: Some(true),
                },
                RoomMember {
                    peer_id: guest_id.clone(),
                    nickname: "访客B".to_owned(),
                    device_name: "PC-B".to_owned(),
                    seat: 1,
                    role: "guest".to_owned(),
                    connected: true,
                    is_ai: None,
                    ready: Some(true),
                },
            ],
            invites: Vec::new(),
        };
        {
            let mut st = guest.0.state.lock().await;
            st.room = Some(RoomState::new_guest(room_snapshot.clone()));
        }

        // 模拟收到房主未按目标定制的原始 game_start（里面带着 myRole="host", mySeat=0）。
        let mut host_raw_room = room_snapshot;
        host_raw_room.my_role = "host".to_owned();
        host_raw_room.my_seat = 0;
        host_raw_room.phase = "playing".to_owned();
        let closed = guest
            .handle_guest_ws_message(
                "room-role-1",
                json!({
                    "type": "game_start",
                    "roomId": "room-role-1",
                    "gameKey": "gomoku",
                    "initData": { "seed": 42 },
                    "room": host_raw_room,
                    "ts": now_ms(),
                }),
            )
            .await;
        assert!(!closed);

        let snap = guest.snapshot().await;
        assert_eq!(snap["room"]["myRole"], "guest");
        assert_eq!(snap["room"]["mySeat"], 1);
        assert_eq!(snap["room"]["phase"], "playing");
        assert_eq!(snap["room"]["roomToken"], "secret-tok");

        let mut saw_game_start = false;
        let mut saw_room_state = false;
        while let Ok(ev) = events.try_recv() {
            if ev["event"] == "game_start" {
                assert_eq!(ev["data"]["room"]["myRole"], "guest");
                assert_eq!(ev["data"]["room"]["mySeat"], 1);
                assert_eq!(ev["data"]["initData"]["seed"], 42);
                saw_game_start = true;
            } else if ev["event"] == "room_state" {
                assert_eq!(ev["data"]["room"]["myRole"], "guest");
                assert_eq!(ev["data"]["room"]["mySeat"], 1);
                saw_room_state = true;
            }
        }
        assert!(saw_game_start && saw_room_state);

        let _ = fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn test_ai_fill_and_sparse_seats() {
        let dir = temp_dir("ai-fill");
        let host = LanArcade::new_for_test(dir.clone(), "房主");
        host.handle_host_call(
            "lan.createRoom",
            &json!({ "gameKey": "bomberman", "gameTitle": "泡泡堂", "maxPlayers": 4 }),
            false,
        )
        .await
        .unwrap();

        // 在稀疏座位 seat=2 插入一名已连接真人访客，留空 seat=1 与 seat=3。
        {
            let mut st = host.0.state.lock().await;
            let room = st.room.as_mut().unwrap();
            room.snapshot.members.push(RoomMember {
                peer_id: "real-seat-2".to_owned(),
                nickname: "真人C".to_owned(),
                device_name: "PC-C".to_owned(),
                seat: 2,
                role: "guest".to_owned(),
                connected: true,
                is_ai: None,
                ready: Some(true),
            });
        }

        host.handle_host_call("lan.fillWithAi", &json!({ "fill": true }), false)
            .await
            .unwrap();
        let started = host
            .handle_host_call(
                "lan.startGame",
                &json!({ "initData": { "round": 1 } }),
                false,
            )
            .await
            .unwrap();
        let members = started["room"]["members"].as_array().unwrap();
        assert_eq!(members.len(), 4);
        assert_eq!(members[0]["seat"], 0);
        assert_eq!(members[1]["seat"], 1);
        assert_eq!(members[1]["peerId"], "ai-seat-1");
        assert_eq!(members[1]["nickname"], "AI 电脑 2");
        assert_eq!(members[1]["isAi"], true);
        assert_eq!(members[2]["seat"], 2);
        assert_eq!(members[2]["peerId"], "real-seat-2");
        assert_eq!(members[3]["seat"], 3);
        assert_eq!(members[3]["peerId"], "ai-seat-3");
        assert_eq!(members[3]["nickname"], "AI 电脑 4");
        assert_eq!(members[3]["isAi"], true);

        // phase == "playing" 时允许房主直接重开本局，保留真人并复用 AI 座位不重复生成。
        let restarted = host
            .handle_host_call(
                "lan.startGame",
                &json!({ "initData": { "round": 2 } }),
                false,
            )
            .await
            .unwrap();
        assert_eq!(restarted["room"]["phase"], "playing");
        assert_eq!(restarted["room"]["members"].as_array().unwrap().len(), 4);

        // 结束回到 lobby 后应自动清理所有临时 AI 成员。
        let ended = host
            .handle_host_call("lan.endGame", &json!({ "reason": "host_ended" }), false)
            .await
            .unwrap();
        assert_eq!(ended["room"]["phase"], "lobby");
        let after_members = ended["room"]["members"].as_array().unwrap();
        assert_eq!(after_members.len(), 2);
        assert!(after_members
            .iter()
            .all(|m| m.get("isAi").and_then(Value::as_bool) != Some(true)));

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_http_and_ws_rate_limiters() {
        let mut http_rl = HttpRateLimiter::new();
        let ip: IpAddr = "192.168.1.50".parse().unwrap();
        for _ in 0..HTTP_RATE_LIMIT_MAX_PER_SEC {
            assert!(http_rl.allow(ip));
        }
        assert!(!http_rl.allow(ip));
        // 其他 IP 不受影响。
        assert!(http_rl.allow("192.168.1.51".parse().unwrap()));

        let mut ws_rl = RateLimiter::new();
        let k1 = extract_rate_limit_target_key(&json!({ "seat": 1 }));
        let k2 = extract_rate_limit_target_key(&json!({ "seat": 2 }));
        assert!(ws_rl.allow("host-1", "pvp_state", k1.clone()));
        assert!(!ws_rl.allow("host-1", "pvp_state", k1));
        assert!(ws_rl.allow("host-1", "pvp_state", k2));
        assert_eq!(
            extract_rate_limit_target_key(&json!({ "who": "p2" })),
            Some("who:p2".to_owned())
        );
        assert_eq!(
            extract_rate_limit_target_key(&json!({ "idx": 3 })),
            Some("idx:3".to_owned())
        );
        assert_eq!(
            extract_rate_limit_target_key(&json!({ "id": "stroke-9" })),
            Some("id:stroke-9".to_owned())
        );
    }

    #[tokio::test]
    async fn test_loopback_http_and_ws_roundtrip() {
        let dir_h = temp_dir("host");
        let dir_g = temp_dir("guest");
        let host = LanArcade::new_for_test(dir_h.clone(), "房主A");
        let guest = LanArcade::new_for_test(dir_g.clone(), "访客B");
        let (host_port, host_server) = spawn_test_server(&host).await;
        let (guest_port, guest_server) = spawn_test_server(&guest).await;

        let mut host_events = host.subscribe();
        let mut guest_events = guest.subscribe();

        // 房主探测访客 (/lan/info)。
        let probed = host
            .handle_host_call(
                "lan.probePeer",
                &json!({ "host": "127.0.0.1", "port": guest_port }),
                false,
            )
            .await
            .unwrap();
        let guest_peer_id = probed["peer"]["peerId"].as_str().unwrap().to_owned();

        // 房主建房并邀请访客 (/lan/invite)。
        host.handle_host_call(
            "lan.createRoom",
            &json!({ "gameKey": "chess", "gameTitle": "象棋", "maxPlayers": 2 }),
            false,
        )
        .await
        .unwrap();
        let inv_res = host
            .handle_host_call("lan.invitePeer", &json!({ "peerId": guest_peer_id }), false)
            .await
            .unwrap();
        assert_eq!(inv_res["invite"]["status"], "pending");
        let invite_id = inv_res["invite"]["inviteId"].as_str().unwrap().to_owned();

        // 验证受邀端收到 invite_incoming 事件且静音开关可热同步到 current_invite。
        let mut saw_invite_incoming = false;
        while let Ok(ev) = guest_events.try_recv() {
            if ev["event"] == "invite_incoming" {
                saw_invite_incoming = true;
            }
        }
        assert!(saw_invite_incoming, "guest should receive invite_incoming");
        guest
            .handle_host_call("lan.setProfile", &json!({ "muted": true }), false)
            .await
            .unwrap();
        let inv_after_mute = guest
            .handle_host_call("lan.getInvite", &json!({}), true)
            .await
            .unwrap();
        assert_eq!(inv_after_mute["invite"]["muted"], true);
        guest
            .handle_host_call("lan.setProfile", &json!({ "muted": false }), false)
            .await
            .unwrap();

        // 访客接受邀请 (/lan/invite-reply) 并消费 pendingJoin（自动连接 /lan/room-ws）。
        let reply = guest
            .handle_host_call(
                "lan.replyInvite",
                &json!({ "inviteId": invite_id, "decision": "accept" }),
                true,
            )
            .await
            .unwrap();
        assert_eq!(reply["accepted"], true);

        // 验证房主收到扁平字段 invite_status，受邀端收到 pending_join。
        let mut saw_pending_join = false;
        while let Ok(ev) = guest_events.try_recv() {
            if ev["event"] == "pending_join" {
                assert_eq!(ev["data"]["pendingJoin"]["seat"], 1);
                saw_pending_join = true;
            }
        }
        assert!(saw_pending_join, "guest should receive pending_join event");
        let mut saw_accepted_status = false;
        while let Ok(ev) = host_events.try_recv() {
            if ev["event"] == "invite_status"
                && ev["data"]["inviteId"] == invite_id
                && ev["data"]["peerId"] == guest_peer_id
                && ev["data"]["status"] == "accepted"
            {
                saw_accepted_status = true;
            }
        }
        assert!(saw_accepted_status, "host should receive flat invite_status");

        let consumed = guest
            .handle_host_call("lan.consumePendingJoin", &json!({}), false)
            .await
            .unwrap();
        assert!(consumed["pendingJoin"].is_object());

        // 等待房主确认访客 WS 已连上。
        let mut guest_connected = false;
        for _ in 0..30 {
            let snap = host.snapshot().await;
            let connected = snap["room"]["members"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter(|m| m["connected"].as_bool() == Some(true))
                        .count()
                })
                .unwrap_or(0);
            if connected >= 2 {
                guest_connected = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(guest_connected, "guest websocket should connect to host");

        // 房主开始对局并互发 game_action。
        host.handle_host_call("lan.startGame", &json!({}), false)
            .await
            .unwrap();
        host.handle_host_call(
            "lan.sendAction",
            &json!({ "actionType": "move", "payload": { "x": 3, "y": 4 } }),
            false,
        )
        .await
        .unwrap();
        guest
            .handle_host_call(
                "lan.sendAction",
                &json!({ "actionType": "move", "payload": { "x": 5, "y": 6 } }),
                false,
            )
            .await
            .unwrap();

        let mut guest_got_move = false;
        let _ = tokio::time::timeout(Duration::from_secs(2), async {
            while let Ok(ev) = guest_events.recv().await {
                if ev["event"] == "game_action" && ev["data"]["payload"]["x"] == 3 {
                    guest_got_move = true;
                    break;
                }
            }
        })
        .await;
        assert!(guest_got_move, "guest should receive host game_action");

        let mut host_got_move = false;
        let _ = tokio::time::timeout(Duration::from_secs(2), async {
            while let Ok(ev) = host_events.recv().await {
                if ev["event"] == "game_action" && ev["data"]["payload"]["x"] == 5 {
                    host_got_move = true;
                    break;
                }
            }
        })
        .await;
        assert!(host_got_move, "host should receive guest game_action");

        let snap = guest.snapshot().await;
        assert_eq!(snap["muted"], false);
        assert_eq!(snap["backgroundEnabled"], true);

        let _ = host.handle_host_call("lan.leaveRoom", &json!({}), false).await;
        assert!(host_port > 0);
        host_server.abort();
        guest_server.abort();
        let _ = fs::remove_dir_all(dir_h);
        let _ = fs::remove_dir_all(dir_g);
    }

    #[tokio::test]
    async fn test_boss_control_monotonic_round_reset_and_compat() {
        let dir = temp_dir("boss-ctrl");
        let host = LanArcade::new_for_test(dir.clone(), "房主");
        let mut events = host.subscribe();

        // 创建普通联机房间；大厅态应省略 bossControl，且禁止发起 boss_stealth。
        let created = host
            .handle_host_call(
                "lan.createRoom",
                &json!({ "gameKey": "gomoku", "gameTitle": "五子棋", "maxPlayers": 2 }),
                false,
            )
            .await
            .unwrap();
        assert!(created["room"].get("bossControl").is_none());
        let room_id = created["room"]["roomId"].as_str().unwrap().to_owned();

        // 兼容旧版不包含 bossControl 字段的 RoomSnapshot JSON。
        let parsed_legacy: RoomSnapshot = serde_json::from_value(created["room"].clone()).unwrap();
        assert!(parsed_legacy.boss_control.is_none());

        let lobby_err = host
            .handle_host_call(
                "lan.sendAction",
                &json!({ "actionType": "boss_stealth", "payload": { "paused": true } }),
                false,
            )
            .await
            .unwrap_err();
        assert_eq!(lobby_err, "仅普通联机对局中可操作");

        host.handle_host_call("lan.fillWithAi", &json!({ "fill": true }), false)
            .await
            .unwrap();
        host.handle_host_call("lan.startGame", &json!({ "initData": {} }), false)
            .await
            .unwrap();

        let bad_payload = host
            .handle_host_call(
                "lan.sendAction",
                &json!({ "actionType": "boss_stealth", "payload": { "paused": "yes" } }),
                false,
            )
            .await
            .unwrap_err();
        assert_eq!(bad_payload, "缺少有效的 paused 布尔值");

        // 连续两次控制应生成严格递增 controlSeq，且不采信前端伪造 controlSeq（roomId/roundId 须严格匹配当前上下文）。
        let r1 = host
            .handle_host_call(
                "lan.sendAction",
                &json!({
                    "actionType": "boss_stealth",
                    "payload": {
                        "paused": true,
                        "roomId": room_id,
                        "roundId": 1,
                        "controlSeq": 999
                    }
                }),
                false,
            )
            .await
            .unwrap();
        assert_eq!(r1["ok"], true);
        assert_eq!(r1["bossControl"]["roundId"], 1);
        assert_eq!(r1["bossControl"]["controlSeq"], 1);
        assert_eq!(r1["bossControl"]["paused"], true);

        let r2 = host
            .handle_host_call(
                "lan.sendAction",
                &json!({
                    "actionType": "boss_stealth",
                    "payload": { "paused": false, "roomId": room_id, "roundId": 1 }
                }),
                false,
            )
            .await
            .unwrap();
        assert_eq!(r2["bossControl"]["roundId"], 1);
        assert_eq!(r2["bossControl"]["controlSeq"], 2);
        assert_eq!(r2["bossControl"]["paused"], false);

        let snap = host.snapshot().await;
        assert_eq!(snap["room"]["bossControl"]["controlSeq"], 2);
        assert_eq!(snap["room"]["bossControl"]["paused"], false);

        let mut saw_room_state_with_ctrl = false;
        while let Ok(ev) = events.try_recv() {
            if ev["event"] == "room_state"
                && ev["data"]["room"]["bossControl"]["controlSeq"] == 2
            {
                saw_room_state_with_ctrl = true;
            }
        }
        assert!(saw_room_state_with_ctrl);

        // 结束对局应清空 boss_control，新开第二局后 controlSeq 从 1 重新起算。
        let ended = host
            .handle_host_call("lan.endGame", &json!({ "reason": "done" }), false)
            .await
            .unwrap();
        assert!(ended["room"].get("bossControl").is_none());

        host.handle_host_call("lan.startGame", &json!({ "initData": {} }), false)
            .await
            .unwrap();
        let r3 = host
            .handle_host_call(
                "lan.sendAction",
                &json!({
                    "actionType": "boss_stealth",
                    "payload": { "paused": true, "roomId": room_id, "roundId": 2 }
                }),
                false,
            )
            .await
            .unwrap();
        assert_eq!(r3["bossControl"]["roundId"], 2);
        assert_eq!(r3["bossControl"]["controlSeq"], 1);

        // 休闲厅 lounge 禁止 boss_stealth。
        let _ = host.handle_host_call("lan.leaveRoom", &json!({}), false).await;
        host.handle_host_call(
            "lan.createRoom",
            &json!({ "gameKey": "lounge", "gameTitle": "摸鱼大厅", "maxPlayers": 4 }),
            false,
        )
        .await
        .unwrap();
        host.handle_host_call("lan.fillWithAi", &json!({ "fill": true }), false)
            .await
            .unwrap();
        host.handle_host_call("lan.startGame", &json!({ "initData": {} }), false)
            .await
            .unwrap();
        let lounge_err = host
            .handle_host_call(
                "lan.sendAction",
                &json!({ "actionType": "boss_stealth", "payload": { "paused": true } }),
                false,
            )
            .await
            .unwrap_err();
        assert_eq!(lounge_err, "仅普通联机对局中可操作");

        let _ = fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn test_boss_stealth_guest_rejected_congested_retry_and_ws_sync() {
        let dir_h = temp_dir("boss-host");
        let dir_g = temp_dir("boss-guest");
        let host = LanArcade::new_for_test(dir_h.clone(), "房主");
        let guest = LanArcade::new_for_test(dir_g.clone(), "访客");
        let mut host_events = host.subscribe();
        let mut guest_events = guest.subscribe();
        let host_id = host.0.state.lock().await.profile.peer_id.clone();
        let guest_id = guest.0.state.lock().await.profile.peer_id.clone();

        let created = host
            .handle_host_call(
                "lan.createRoom",
                &json!({ "gameKey": "gomoku", "gameTitle": "五子棋", "maxPlayers": 2 }),
                false,
            )
            .await
            .unwrap();
        let room_id = created["room"]["roomId"].as_str().unwrap().to_owned();

        // 给房主接入一个容量为 1 且已填满的访客通道，验证拥堵时不静默丢包并可靠补发最新 room_state。
        let (tx, mut rx) = mpsc::channel::<String>(1);
        tx.try_send(json!({ "type": "pong" }).to_string()).unwrap();
        {
            let mut st = host.0.state.lock().await;
            let room = st.room.as_mut().unwrap();
            room.snapshot.members.push(RoomMember {
                peer_id: guest_id.clone(),
                nickname: "访客".to_owned(),
                device_name: "PC-G".to_owned(),
                seat: 1,
                role: "guest".to_owned(),
                connected: true,
                is_ai: None,
                ready: Some(true),
            });
            room.member_senders.insert(guest_id.clone(), tx);
            room.member_conn_gen.insert(guest_id.clone(), 1);
            room.round_id = 1;
            room.snapshot.round_id = 1;
            room.snapshot.phase = "playing".to_owned();
        }

        // 房主 WS 入口应直接忽略访客伪造的 boss_stealth。
        handle_host_incoming_ws_msg(
            &host,
            &room_id,
            &guest_id,
            1,
            json!({
                "type": "game_action",
                "actionType": "boss_stealth",
                "payload": { "paused": true }
            }),
            false,
        )
        .await;
        {
            let st = host.0.state.lock().await;
            let room = st.room.as_ref().unwrap();
            assert!(room.snapshot.boss_control.is_none());
            assert_eq!(room.next_action_seq, 1);
        }
        while let Ok(ev) = host_events.try_recv() {
            assert_ne!(ev["data"]["actionType"], "boss_stealth");
        }

        // 房主缺失/过期 roomId 或 roundId 的 boss_stealth 均应被拒绝，且不得修改 boss_control 或 next_action_seq。
        for (payload, expected_err) in [
            (
                json!({ "paused": true, "roundId": 1 }),
                "房间上下文已变更，忽略过期全员伪装请求",
            ),
            (
                json!({ "paused": true, "roomId": "stale-room", "roundId": 1 }),
                "房间上下文已变更，忽略过期全员伪装请求",
            ),
            (
                json!({ "paused": true, "roomId": room_id }),
                "回合上下文已变更，忽略过期全员伪装请求",
            ),
            (
                json!({ "paused": true, "roomId": room_id, "roundId": 999 }),
                "回合上下文已变更，忽略过期全员伪装请求",
            ),
        ] {
            let err = host
                .handle_host_call(
                    "lan.sendAction",
                    &json!({ "actionType": "boss_stealth", "payload": payload }),
                    false,
                )
                .await
                .unwrap_err();
            assert_eq!(err, expected_err);
            let st = host.0.state.lock().await;
            let room = st.room.as_ref().unwrap();
            assert!(room.snapshot.boss_control.is_none());
            assert_eq!(room.next_action_seq, 1);
        }

        // 房主发出 boss_stealth；因访客队列已满，释放占位帧后应收到异步补发的 room_state。
        let res = host
            .handle_host_call(
                "lan.sendAction",
                &json!({
                    "actionType": "boss_stealth",
                    "payload": { "paused": true, "roomId": room_id, "roundId": 1 }
                }),
                false,
            )
            .await
            .unwrap();
        assert_eq!(res["bossControl"]["controlSeq"], 1);
        let first = tokio::time::timeout(Duration::from_secs(1), rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(serde_json::from_str::<Value>(&first).unwrap()["type"], "pong");
        let retried = tokio::time::timeout(Duration::from_secs(2), rx.recv())
            .await
            .unwrap()
            .unwrap();
        let retried_json: Value = serde_json::from_str(&retried).unwrap();
        assert_eq!(retried_json["type"], "room_state");
        assert_eq!(retried_json["room"]["bossControl"]["controlSeq"], 1);
        assert_eq!(retried_json["room"]["bossControl"]["paused"], true);

        // 配置访客房间快照并验证访客本机调用 boss_stealth 被拒绝。
        let mut guest_room: RoomSnapshot =
            serde_json::from_value(host.snapshot().await["room"].clone()).unwrap();
        guest_room.my_role = "guest".to_owned();
        guest_room.my_seat = 1;
        guest_room.boss_control = None;
        {
            let mut st = guest.0.state.lock().await;
            st.room = Some(RoomState::new_guest(guest_room.clone()));
        }
        let guest_err = guest
            .handle_host_call(
                "lan.sendAction",
                &json!({ "actionType": "boss_stealth", "payload": { "paused": true } }),
                false,
            )
            .await
            .unwrap_err();
        assert_eq!(guest_err, "仅房主可控制全员伪装");

        // 访客应忽略非房主来源的 boss_stealth。
        guest
            .handle_guest_ws_message(
                &room_id,
                json!({
                    "type": "game_action",
                    "roomId": room_id,
                    "roundId": 1,
                    "seq": 1,
                    "fromPeerId": "spoofed-peer",
                    "actionType": "boss_stealth",
                    "payload": { "paused": true, "controlSeq": 1, "roundId": 1, "ts": 100 },
                    "ts": 100
                }),
            )
            .await;
        assert!(guest.snapshot().await["room"].get("bossControl").is_none());

        // 访客收到房主权威 boss_stealth 后，应立即写入 snapshot.boss_control。
        guest
            .handle_guest_ws_message(
                &room_id,
                json!({
                    "type": "game_action",
                    "roomId": room_id,
                    "roundId": 1,
                    "seq": 2,
                    "fromPeerId": host_id,
                    "actionType": "boss_stealth",
                    "payload": { "paused": true, "controlSeq": 3, "roundId": 1, "ts": 200 },
                    "ts": 200
                }),
            )
            .await;
        let g_snap = guest.snapshot().await;
        assert_eq!(g_snap["room"]["bossControl"]["controlSeq"], 3);
        assert_eq!(g_snap["room"]["bossControl"]["paused"], true);
        let mut saw_guest_action = false;
        while let Ok(ev) = guest_events.try_recv() {
            if ev["event"] == "game_action" && ev["data"]["actionType"] == "boss_stealth" {
                saw_guest_action = true;
            }
        }
        assert!(saw_guest_action);

        // 同局旧 room_state（无 bossControl）不得回退访客已同步的权威状态。
        let mut stale_room = guest_room.clone();
        stale_room.boss_control = None;
        guest
            .handle_guest_ws_message(
                &room_id,
                json!({ "type": "room_state", "room": stale_room }),
            )
            .await;
        assert_eq!(
            guest.snapshot().await["room"]["bossControl"]["controlSeq"],
            3
        );

        // 收到大厅态 room_state 应清空 boss_control。
        let mut lobby_room = guest_room;
        lobby_room.phase = "lobby".to_owned();
        guest
            .handle_guest_ws_message(
                &room_id,
                json!({ "type": "room_state", "room": lobby_room }),
            )
            .await;
        assert!(guest.snapshot().await["room"].get("bossControl").is_none());

        let _ = fs::remove_dir_all(dir_h);
        let _ = fs::remove_dir_all(dir_g);
    }

    #[tokio::test]
    async fn test_boss_stealth_retry_reserve_latest_cancel_and_timeout_evict() {
        let dir = temp_dir("boss-retry-evict");
        let host = LanArcade::new_for_test(dir.clone(), "房主");
        let mut host_events = host.subscribe();
        let guest_id = "guest-retry-peer".to_owned();

        let created = host
            .handle_host_call(
                "lan.createRoom",
                &json!({ "gameKey": "gomoku", "gameTitle": "五子棋", "maxPlayers": 2 }),
                false,
            )
            .await
            .unwrap();
        let room_id = created["room"]["roomId"].as_str().unwrap().to_owned();

        // a) 拥堵期间状态更新：reserve() 等待释放后应补发最新 room_state，而不是旧快照。
        let (tx_a, mut rx_a) = mpsc::channel::<String>(1);
        tx_a.try_send(json!({ "type": "pong" }).to_string()).unwrap();
        {
            let mut st = host.0.state.lock().await;
            let room = st.room.as_mut().unwrap();
            room.snapshot.members.push(RoomMember {
                peer_id: guest_id.clone(),
                nickname: "访客".to_owned(),
                device_name: "PC-G".to_owned(),
                seat: 1,
                role: "guest".to_owned(),
                connected: true,
                is_ai: None,
                ready: Some(true),
            });
            room.member_senders.insert(guest_id.clone(), tx_a.clone());
            room.member_conn_gen.insert(guest_id.clone(), 1);
            room.next_conn_gen = 2;
            room.round_id = 1;
            room.snapshot.round_id = 1;
            room.snapshot.phase = "playing".to_owned();
            room.next_boss_control(true, 100);
        }
        let task_a = tokio::spawn(retry_boss_control_state_or_evict(
            host.0.clone(),
            guest_id.clone(),
            tx_a,
            room_id.clone(),
            1,
            Some(1),
            Duration::from_secs(2),
        ));
        tokio::time::sleep(Duration::from_millis(50)).await;
        {
            let mut st = host.0.state.lock().await;
            st.room.as_mut().unwrap().next_boss_control(false, 200);
        }
        let placeholder = rx_a.recv().await.unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&placeholder).unwrap()["type"],
            "pong"
        );
        assert!(task_a.await.unwrap());
        let latest_raw = tokio::time::timeout(Duration::from_secs(1), rx_a.recv())
            .await
            .unwrap()
            .unwrap();
        let latest: Value = serde_json::from_str(&latest_raw).unwrap();
        assert_eq!(latest["type"], "room_state");
        assert_eq!(latest["room"]["bossControl"]["controlSeq"], 2);
        assert_eq!(latest["room"]["bossControl"]["paused"], false);

        // b) reserve() 等待期间回合结束：持锁复核失败后应丢弃 permit 且不发送旧帧。
        let (tx_b, mut rx_b) = mpsc::channel::<String>(1);
        tx_b.try_send(json!({ "type": "pong" }).to_string()).unwrap();
        {
            let mut st = host.0.state.lock().await;
            let room = st.room.as_mut().unwrap();
            room.member_senders.insert(guest_id.clone(), tx_b.clone());
            room.member_conn_gen.insert(guest_id.clone(), 2);
            room.next_conn_gen = 3;
        }
        let task_b = tokio::spawn(retry_boss_control_state_or_evict(
            host.0.clone(),
            guest_id.clone(),
            tx_b,
            room_id.clone(),
            1,
            Some(2),
            Duration::from_secs(2),
        ));
        tokio::time::sleep(Duration::from_millis(50)).await;
        {
            let mut st = host.0.state.lock().await;
            let room = st.room.as_mut().unwrap();
            room.snapshot.phase = "lobby".to_owned();
            room.reset_round_buffer();
        }
        let _ = rx_b.recv().await.unwrap();
        assert!(!task_b.await.unwrap());
        assert!(
            tokio::time::timeout(Duration::from_millis(120), rx_b.recv())
                .await
                .is_err()
        );

        // c) 队列持续拥堵超时：应摘除发送通道、关闭断线信号、推进代际并标记离线发送 grace 事件。
        let (tx_c, mut rx_c) = mpsc::channel::<String>(1);
        let (disconnect_tx, mut disconnect_rx) = oneshot::channel::<()>();
        tx_c.try_send(json!({ "type": "pong" }).to_string()).unwrap();
        {
            let mut st = host.0.state.lock().await;
            let room = st.room.as_mut().unwrap();
            room.snapshot.phase = "playing".to_owned();
            room.round_id = 2;
            room.snapshot.round_id = 2;
            room.member_senders.insert(guest_id.clone(), tx_c.clone());
            room.member_disconnect.insert(guest_id.clone(), disconnect_tx);
            room.member_conn_gen.insert(guest_id.clone(), 3);
            room.next_conn_gen = 4;
        }
        while host_events.try_recv().is_ok() {}
        let ok = retry_boss_control_state_or_evict(
            host.0.clone(),
            guest_id.clone(),
            tx_c,
            room_id.clone(),
            2,
            Some(3),
            Duration::from_millis(80),
        )
        .await;
        assert!(!ok);
        {
            let st = host.0.state.lock().await;
            let room = st.room.as_ref().unwrap();
            assert!(!room.member_senders.contains_key(&guest_id));
            assert!(!room.member_disconnect.contains_key(&guest_id));
            assert_eq!(room.member_conn_gen.get(&guest_id).copied(), Some(4));
            assert!(room
                .snapshot
                .members
                .iter()
                .any(|m| m.peer_id == guest_id && !m.connected));
        }
        assert!(matches!(
            disconnect_rx.try_recv(),
            Err(oneshot::error::TryRecvError::Closed)
        ));
        assert_eq!(
            serde_json::from_str::<Value>(&rx_c.recv().await.unwrap()).unwrap()["type"],
            "pong"
        );
        assert!(rx_c.recv().await.is_none());

        let mut saw_peer_left_grace = false;
        let mut saw_offline_room_state = false;
        while let Ok(ev) = host_events.try_recv() {
            if ev["event"] == "peer_left"
                && ev["data"]["peerId"] == guest_id
                && ev["data"]["grace"] == true
            {
                saw_peer_left_grace = true;
            }
            if ev["event"] == "room_state" {
                if let Some(members) = ev["data"]["room"]["members"].as_array() {
                    if members
                        .iter()
                        .any(|m| m["peerId"] == guest_id && m["connected"] == false)
                    {
                        saw_offline_room_state = true;
                    }
                }
            }
        }
        assert!(saw_peer_left_grace);
        assert!(saw_offline_room_state);

        let _ = fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn test_resync_round_host_emit_truncated_abort_and_context_reject() {
        let dir_h = temp_dir("resync-cmd-h");
        let dir_g = temp_dir("resync-cmd-g");
        let host = LanArcade::new_for_test(dir_h.clone(), "房主");
        let guest = LanArcade::new_for_test(dir_g.clone(), "访客");
        let mut host_events = host.subscribe();

        let created = host
            .handle_host_call(
                "lan.createRoom",
                &json!({ "gameKey": "tankbattle", "gameTitle": "坦克大战", "maxPlayers": 2 }),
                false,
            )
            .await
            .unwrap();
        let room_id = created["room"]["roomId"].as_str().unwrap().to_owned();
        host.handle_host_call("lan.fillWithAi", &json!({ "fill": true }), false)
            .await
            .unwrap();
        host.handle_host_call("lan.startGame", &json!({ "initData": { "seed": 77 } }), false)
            .await
            .unwrap();
        host.handle_host_call(
            "lan.sendAction",
            &json!({ "actionType": "tk_fire", "payload": { "idx": 0, "x": 10, "y": 20, "dir": 0 } }),
            false,
        )
        .await
        .unwrap();
        while host_events.try_recv().is_ok() {}

        // 过期 roomId / roundId 必须拒绝。
        assert!(host
            .handle_host_call(
                "lan.resyncRound",
                &json!({ "roomId": "stale-room", "roundId": 1 }),
                false,
            )
            .await
            .is_err());
        assert!(host
            .handle_host_call(
                "lan.resyncRound",
                &json!({ "roomId": room_id, "roundId": 2 }),
                false,
            )
            .await
            .is_err());

        // 房主主动重同步应有序发射 recovered game_start -> replayed game_action -> room_state 尾哨兵。
        let res = host
            .handle_host_call(
                "lan.resyncRound",
                &json!({ "roomId": room_id, "roundId": 1 }),
                false,
            )
            .await
            .unwrap();
        assert_eq!(res["ok"], true);
        assert_eq!(res["mode"], "host_emit");
        let ev1 = host_events.try_recv().unwrap();
        let ev2 = host_events.try_recv().unwrap();
        let ev3 = host_events.try_recv().unwrap();
        assert_eq!(ev1["event"], "game_start");
        assert_eq!(ev1["data"]["recovered"], true);
        assert_eq!(ev1["data"]["initData"]["seed"], 77);
        assert_eq!(ev2["event"], "game_action");
        assert_eq!(ev2["data"]["replayed"], true);
        assert_eq!(ev2["data"]["actionType"], "tk_fire");
        assert_eq!(ev3["event"], "room_state");

        // 缓冲截断时，房主重同步必须中止本局并回到大厅。
        {
            let mut st = host.0.state.lock().await;
            st.room.as_mut().unwrap().action_log_truncated = true;
        }
        let aborted = host
            .handle_host_call(
                "lan.resyncRound",
                &json!({ "roomId": room_id, "roundId": 1 }),
                false,
            )
            .await
            .unwrap();
        assert_eq!(aborted["ok"], false);
        assert_eq!(aborted["reason"], "resync_failed");
        assert_eq!(host.snapshot().await["room"]["phase"], "lobby");

        // 访客端调用 resyncRound 会标记 force_full_resync 并清零 last_received_seq 以触发 roundId=0/lastSeq=0 全量补发。
        let mut guest_room: RoomSnapshot =
            serde_json::from_value(host.snapshot().await["room"].clone()).unwrap();
        guest_room.my_role = "guest".to_owned();
        guest_room.my_seat = 1;
        guest_room.phase = "playing".to_owned();
        guest_room.round_id = 3;
        {
            let mut st = guest.0.state.lock().await;
            let mut rs = RoomState::new_guest(guest_room);
            rs.round_id = 3;
            rs.last_received_seq = 12;
            st.room = Some(rs);
        }
        let g_res = guest
            .handle_host_call(
                "lan.resyncRound",
                &json!({ "roomId": room_id, "roundId": 3 }),
                false,
            )
            .await
            .unwrap();
        assert_eq!(g_res["ok"], true);
        assert_eq!(g_res["mode"], "guest_reconnect");
        {
            let mut st = guest.0.state.lock().await;
            let rs = st.room.as_mut().unwrap();
            assert!(rs.force_full_resync);
            assert_eq!(rs.last_received_seq, 0);
            rs.abort_guest();
        }

        let _ = fs::remove_dir_all(dir_h);
        let _ = fs::remove_dir_all(dir_g);
    }

    #[tokio::test]
    async fn test_spectate_readonly_replay_and_leave() {
        let dir_h = temp_dir("spec-host");
        let dir_s = temp_dir("spec-viewer");
        let host = LanArcade::new_for_test(dir_h.clone(), "房主");
        let viewer = LanArcade::new_for_test(dir_s.clone(), "观众甲");

        let host_port = bind_http_only(&host).await;
        let created = host
            .handle_host_call(
                "lan.createRoom",
                &json!({ "gameKey": "xiangqi", "gameTitle": "中国象棋", "maxPlayers": 2 }),
                false,
            )
            .await
            .unwrap();
        let room_id = created["room"]["roomId"].as_str().unwrap().to_owned();
        host.handle_host_call("lan.fillWithAi", &json!({ "fill": true }), false)
            .await
            .unwrap();
        host.handle_host_call("lan.startGame", &json!({ "initData": { "seed": 42 } }), false)
            .await
            .unwrap();
        host.handle_host_call(
            "lan.sendAction",
            &json!({ "actionType": "move", "payload": { "fr": 7, "fc": 7, "tr": 7, "tc": 4 } }),
            false,
        )
        .await
        .unwrap();

        // /lan/info 应返回可观战房间摘要
        let info = viewer
            .handle_host_call(
                "lan.getPeerRoomInfo",
                &json!({ "host": "127.0.0.1", "port": host_port }),
                false,
            )
            .await
            .unwrap();
        assert_eq!(info["room"]["roomId"], room_id);
        assert_eq!(info["room"]["allowSpectate"], true);

        // 观战加入应获得只读角色 myRole=spectator / mySeat=255
        let mut viewer_events = viewer.subscribe();
        let spec_res = viewer
            .handle_host_call(
                "lan.spectateRoom",
                &json!({ "host": "127.0.0.1", "port": host_port, "roomId": room_id }),
                false,
            )
            .await
            .unwrap();
        assert_eq!(spec_res["room"]["myRole"], "spectator");
        assert_eq!(spec_res["room"]["mySeat"], 255);

        // 等待观战 WS 收到重放开局与历史动作
        let mut saw_start = false;
        let mut saw_move = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        while tokio::time::Instant::now() < deadline && (!saw_start || !saw_move) {
            if let Ok(Ok(ev)) =
                tokio::time::timeout(Duration::from_millis(300), viewer_events.recv()).await
            {
                if ev["event"] == "game_start" && ev["data"]["spectator"] == true {
                    saw_start = true;
                }
                if ev["event"] == "game_action"
                    && ev["data"]["actionType"] == "move"
                    && ev["data"]["replayed"] == true
                {
                    saw_move = true;
                }
            }
        }
        assert!(saw_start, "spectator must receive recovered game_start");
        assert!(saw_move, "spectator must receive replayed game_action");

        // 观战本地调用 sendAction（非 chat）必须被拒绝
        let err = viewer
            .handle_host_call(
                "lan.sendAction",
                &json!({ "actionType": "move", "payload": { "fr": 0, "fc": 0, "tr": 0, "tc": 1 } }),
                false,
            )
            .await
            .unwrap_err();
        assert!(err.contains("只读"), "unexpected err: {err}");

        // 纵深防御：即使绕过客户端直接调 WS 处理函数，观战动作仍被丢弃，不影响房主动作序号
        let seq_before = host.0.state.lock().await.room.as_ref().unwrap().next_action_seq;
        let viewer_id = viewer.0.state.lock().await.profile.peer_id.clone();
        handle_host_incoming_ws_msg(
            &host,
            &room_id,
            &viewer_id,
            255,
            json!({ "type": "game_action", "actionType": "move", "payload": { "cheat": true } }),
            true,
        )
        .await;
        let seq_after = host.0.state.lock().await.room.as_ref().unwrap().next_action_seq;
        assert_eq!(seq_before, seq_after, "spectator WS action must be dropped");

        // 退出观战后房主 spectators 列表清空
        viewer.handle_host_call("lan.leaveRoom", &json!({}), false).await.unwrap();
        let wait_deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        while tokio::time::Instant::now() < wait_deadline {
            let cnt = host
                .0
                .state
                .lock()
                .await
                .room
                .as_ref()
                .unwrap()
                .snapshot
                .spectators
                .len();
            if cnt == 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        assert_eq!(
            host.0.state.lock().await.room.as_ref().unwrap().snapshot.spectators.len(),
            0
        );

        let _ = fs::remove_dir_all(dir_h);
        let _ = fs::remove_dir_all(dir_s);
    }

    #[tokio::test]
    async fn test_spectator_resync_reconnect_no_403_and_receives_live_updates() {
        let dir_h = temp_dir("spec-resync-host");
        let dir_s = temp_dir("spec-resync-viewer");
        let host = LanArcade::new_for_test(dir_h.clone(), "房主");
        let viewer = LanArcade::new_for_test(dir_s.clone(), "观众乙");

        let host_port = bind_http_only(&host).await;
        let created = host
            .handle_host_call(
                "lan.createRoom",
                &json!({ "gameKey": "xiangqi", "gameTitle": "中国象棋", "maxPlayers": 2 }),
                false,
            )
            .await
            .unwrap();
        let room_id = created["room"]["roomId"].as_str().unwrap().to_owned();
        host.handle_host_call("lan.fillWithAi", &json!({ "fill": true }), false)
            .await
            .unwrap();
        let started = host
            .handle_host_call("lan.startGame", &json!({ "initData": { "seed": 99 } }), false)
            .await
            .unwrap();
        let round_id = started["room"]["roundId"].as_u64().unwrap();
        host.handle_host_call(
            "lan.sendAction",
            &json!({ "actionType": "move", "payload": { "fr": 6, "fc": 0, "tr": 5, "tc": 0 } }),
            false,
        )
        .await
        .unwrap();

        let mut viewer_events = viewer.subscribe();
        let spec_res = viewer
            .handle_host_call(
                "lan.spectateRoom",
                &json!({ "host": "127.0.0.1", "port": host_port, "roomId": room_id }),
                false,
            )
            .await
            .unwrap();
        assert_eq!(spec_res["room"]["myRole"], "spectator");
        let old_token = viewer
            .0
            .state
            .lock()
            .await
            .room
            .as_ref()
            .unwrap()
            .snapshot
            .room_token
            .clone();

        // 等待首次观战重放结束（含 game_start 与尾部哨兵 room_state）
        let mut init_start = false;
        let mut init_move = false;
        let init_deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        while tokio::time::Instant::now() < init_deadline && (!init_start || !init_move) {
            if let Ok(Ok(ev)) =
                tokio::time::timeout(Duration::from_millis(300), viewer_events.recv()).await
            {
                if ev["event"] == "game_start" && ev["data"]["recovered"] == true {
                    init_start = true;
                }
                if ev["event"] == "game_action" && ev["data"]["replayed"] == true {
                    init_move = true;
                }
            }
        }
        assert!(init_start && init_move, "initial spectator replay must succeed");

        // 触发观战端重同步：必须走 spectator_reconnect 并重新签发凭证，绝不能触发 rejected_403。
        let resync = viewer
            .handle_host_call(
                "lan.resyncRound",
                &json!({ "roomId": room_id, "roundId": round_id }),
                false,
            )
            .await
            .unwrap();
        assert_eq!(resync["ok"], true);
        assert_eq!(resync["mode"], "spectator_reconnect");
        let new_token = viewer
            .0
            .state
            .lock()
            .await
            .room
            .as_ref()
            .unwrap()
            .snapshot
            .room_token
            .clone();
        assert_ne!(old_token, new_token, "spectator reconnect must rotate token");

        let mut saw_resync_start = false;
        let mut saw_resync_move = false;
        let mut saw_room_closed = false;
        let resync_deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        while tokio::time::Instant::now() < resync_deadline
            && (!saw_resync_start || !saw_resync_move)
        {
            if let Ok(Ok(ev)) =
                tokio::time::timeout(Duration::from_millis(300), viewer_events.recv()).await
            {
                if ev["event"] == "room_closed" {
                    saw_room_closed = true;
                    break;
                }
                if ev["event"] == "game_start" && ev["data"]["recovered"] == true {
                    saw_resync_start = true;
                }
                if ev["event"] == "game_action"
                    && ev["data"]["actionType"] == "move"
                    && ev["data"]["replayed"] == true
                {
                    saw_resync_move = true;
                }
            }
        }
        assert!(!saw_room_closed, "spectator resync must not close room with 403");
        assert!(saw_resync_start && saw_resync_move, "spectator must receive replayed state after resync");

        // 重连后房主继续落子，观战端应实时收到非重放动作。
        host.handle_host_call(
            "lan.sendAction",
            &json!({ "actionType": "move", "payload": { "fr": 6, "fc": 2, "tr": 5, "tc": 2 } }),
            false,
        )
        .await
        .unwrap();
        let mut saw_live_move = false;
        let live_deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        while tokio::time::Instant::now() < live_deadline && !saw_live_move {
            if let Ok(Ok(ev)) =
                tokio::time::timeout(Duration::from_millis(300), viewer_events.recv()).await
            {
                if ev["event"] == "room_closed" {
                    saw_room_closed = true;
                    break;
                }
                if ev["event"] == "game_action"
                    && ev["data"]["actionType"] == "move"
                    && ev["data"]["payload"]["fc"] == 2
                {
                    saw_live_move = true;
                }
            }
        }
        assert!(!saw_room_closed, "spectator must stay connected after live move");
        assert!(saw_live_move, "spectator must receive live move after resync");

        // 退出观战后房主 spectators 列表清空
        viewer.handle_host_call("lan.leaveRoom", &json!({}), false).await.unwrap();
        let wait_deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        while tokio::time::Instant::now() < wait_deadline {
            let cnt = host
                .0
                .state
                .lock()
                .await
                .room
                .as_ref()
                .unwrap()
                .snapshot
                .spectators
                .len();
            if cnt == 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        assert_eq!(
            host.0.state.lock().await.room.as_ref().unwrap().snapshot.spectators.len(),
            0
        );

        let _ = fs::remove_dir_all(dir_h);
        let _ = fs::remove_dir_all(dir_s);
    }

    #[tokio::test]
    async fn test_spectator_auto_reconnect_after_ws_drop_reissues_token() {
        let dir_h = temp_dir("spec-drop-host");
        let dir_s = temp_dir("spec-drop-viewer");
        let host = LanArcade::new_for_test(dir_h.clone(), "房主");
        let viewer = LanArcade::new_for_test(dir_s.clone(), "观众丙");

        let host_port = bind_http_only(&host).await;
        let created = host
            .handle_host_call(
                "lan.createRoom",
                &json!({ "gameKey": "xiangqi", "gameTitle": "中国象棋", "maxPlayers": 2 }),
                false,
            )
            .await
            .unwrap();
        let room_id = created["room"]["roomId"].as_str().unwrap().to_owned();
        host.handle_host_call("lan.fillWithAi", &json!({ "fill": true }), false)
            .await
            .unwrap();
        host.handle_host_call("lan.startGame", &json!({ "initData": { "seed": 77 } }), false)
            .await
            .unwrap();
        host.handle_host_call(
            "lan.sendAction",
            &json!({ "actionType": "move", "payload": { "fr": 6, "fc": 0, "tr": 5, "tc": 0 } }),
            false,
        )
        .await
        .unwrap();

        let mut viewer_events = viewer.subscribe();
        let spec_res = viewer
            .handle_host_call(
                "lan.spectateRoom",
                &json!({ "host": "127.0.0.1", "port": host_port, "roomId": room_id }),
                false,
            )
            .await
            .unwrap();
        assert_eq!(spec_res["room"]["myRole"], "spectator");
        let viewer_id = viewer.0.state.lock().await.profile.peer_id.clone();
        let old_token = viewer
            .0
            .state
            .lock()
            .await
            .room
            .as_ref()
            .unwrap()
            .snapshot
            .room_token
            .clone();

        let mut init_start = false;
        let mut init_move = false;
        let init_deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        while tokio::time::Instant::now() < init_deadline && (!init_start || !init_move) {
            if let Ok(Ok(ev)) =
                tokio::time::timeout(Duration::from_millis(300), viewer_events.recv()).await
            {
                if ev["event"] == "game_start" && ev["data"]["recovered"] == true {
                    init_start = true;
                }
                if ev["event"] == "game_action" && ev["data"]["replayed"] == true {
                    init_move = true;
                }
            }
        }
        assert!(init_start && init_move, "initial spectator replay must succeed");

        // 模拟普通网络闪断：房主断开旧 WS 并触发收尾，使 spectator_auth 被删除、旧凭证彻底失效。
        let dtx = {
            let mut st = host.0.state.lock().await;
            st.room
                .as_mut()
                .unwrap()
                .spectator_disconnect
                .remove(&viewer_id)
                .expect("viewer disconnect sender must exist")
        };
        let _ = dtx.send(());
        let drop_deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        while tokio::time::Instant::now() < drop_deadline {
            let has_auth = host
                .0
                .state
                .lock()
                .await
                .room
                .as_ref()
                .unwrap()
                .spectator_auth
                .contains_key(&viewer_id);
            if !has_auth {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(
            !host
                .0
                .state
                .lock()
                .await
                .room
                .as_ref()
                .unwrap()
                .spectator_auth
                .contains_key(&viewer_id),
            "old spectator_auth must be cleared before auto-reconnect"
        );

        // 不调用 lan.resyncRound，等待观战端自动重连并重新签发凭证。
        let mut saw_grace = false;
        let mut saw_reconn_start = false;
        let mut saw_reconn_move = false;
        let mut saw_room_closed = false;
        let reconn_deadline = tokio::time::Instant::now() + Duration::from_secs(4);
        while tokio::time::Instant::now() < reconn_deadline
            && (!saw_reconn_start || !saw_reconn_move)
        {
            if let Ok(Ok(ev)) =
                tokio::time::timeout(Duration::from_millis(300), viewer_events.recv()).await
            {
                if ev["event"] == "room_closed" {
                    saw_room_closed = true;
                    break;
                }
                if ev["event"] == "peer_left" && ev["data"]["grace"] == true {
                    saw_grace = true;
                }
                if ev["event"] == "game_start" && ev["data"]["recovered"] == true {
                    saw_reconn_start = true;
                }
                if ev["event"] == "game_action"
                    && ev["data"]["actionType"] == "move"
                    && ev["data"]["replayed"] == true
                {
                    saw_reconn_move = true;
                }
            }
        }
        assert!(saw_grace, "viewer must enter grace reconnect on WS drop");
        assert!(!saw_room_closed, "auto-reconnect must not fail with rejected_403");
        assert!(
            saw_reconn_start && saw_reconn_move,
            "viewer must receive replayed state after auto-reconnect"
        );
        let new_token = viewer
            .0
            .state
            .lock()
            .await
            .room
            .as_ref()
            .unwrap()
            .snapshot
            .room_token
            .clone();
        assert_ne!(old_token, new_token, "auto-reconnect must reissue spectator token");

        host.handle_host_call(
            "lan.sendAction",
            &json!({ "actionType": "move", "payload": { "fr": 6, "fc": 4, "tr": 5, "tc": 4 } }),
            false,
        )
        .await
        .unwrap();
        let mut saw_live_move = false;
        let live_deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        while tokio::time::Instant::now() < live_deadline && !saw_live_move {
            if let Ok(Ok(ev)) =
                tokio::time::timeout(Duration::from_millis(300), viewer_events.recv()).await
            {
                if ev["event"] == "game_action"
                    && ev["data"]["actionType"] == "move"
                    && ev["data"]["payload"]["fc"] == 4
                {
                    saw_live_move = true;
                }
            }
        }
        assert!(saw_live_move, "viewer must receive live move after auto-reconnect");

        viewer.handle_host_call("lan.leaveRoom", &json!({}), false).await.unwrap();
        let wait_deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        while tokio::time::Instant::now() < wait_deadline {
            let cnt = host
                .0
                .state
                .lock()
                .await
                .room
                .as_ref()
                .unwrap()
                .snapshot
                .spectators
                .len();
            if cnt == 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        assert_eq!(
            host.0.state.lock().await.room.as_ref().unwrap().snapshot.spectators.len(),
            0
        );

        let _ = fs::remove_dir_all(dir_h);
        let _ = fs::remove_dir_all(dir_s);
    }

    #[tokio::test]
    async fn test_spectator_auto_reconnect_closes_when_spectate_disabled() {
        let dir_h = temp_dir("spec-deny-host");
        let dir_s = temp_dir("spec-deny-viewer");
        let host = LanArcade::new_for_test(dir_h.clone(), "房主");
        let viewer = LanArcade::new_for_test(dir_s.clone(), "观众丁");

        let host_port = bind_http_only(&host).await;
        let created = host
            .handle_host_call(
                "lan.createRoom",
                &json!({ "gameKey": "xiangqi", "gameTitle": "中国象棋", "maxPlayers": 2 }),
                false,
            )
            .await
            .unwrap();
        let room_id = created["room"]["roomId"].as_str().unwrap().to_owned();
        host.handle_host_call("lan.fillWithAi", &json!({ "fill": true }), false)
            .await
            .unwrap();
        host.handle_host_call("lan.startGame", &json!({ "initData": { "seed": 88 } }), false)
            .await
            .unwrap();

        let mut viewer_events = viewer.subscribe();
        viewer
            .handle_host_call(
                "lan.spectateRoom",
                &json!({ "host": "127.0.0.1", "port": host_port, "roomId": room_id }),
                false,
            )
            .await
            .unwrap();
        let viewer_id = viewer.0.state.lock().await.profile.peer_id.clone();

        let init_deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        let mut init_start = false;
        while tokio::time::Instant::now() < init_deadline && !init_start {
            if let Ok(Ok(ev)) =
                tokio::time::timeout(Duration::from_millis(300), viewer_events.recv()).await
            {
                if ev["event"] == "game_start" {
                    init_start = true;
                }
            }
        }
        assert!(init_start, "initial spectator start must arrive");

        // 房主关闭观战权限并断开旧 WS，重连重签返回 403 时应立即结束观战避免死循环。
        let dtx = {
            let mut st = host.0.state.lock().await;
            let room = st.room.as_mut().unwrap();
            room.snapshot.allow_spectate = Some(false);
            room.spectator_disconnect
                .remove(&viewer_id)
                .expect("viewer disconnect sender must exist")
        };
        let _ = dtx.send(());

        let mut closed_reason = None;
        let close_deadline = tokio::time::Instant::now() + Duration::from_secs(4);
        while tokio::time::Instant::now() < close_deadline && closed_reason.is_none() {
            if let Ok(Ok(ev)) =
                tokio::time::timeout(Duration::from_millis(300), viewer_events.recv()).await
            {
                if ev["event"] == "room_closed" {
                    closed_reason = ev["data"]["reason"].as_str().map(str::to_owned);
                }
            }
        }
        assert_eq!(closed_reason.as_deref(), Some("rejected_403"));
        assert!(viewer.0.state.lock().await.room.is_none());

        let _ = fs::remove_dir_all(dir_h);
        let _ = fs::remove_dir_all(dir_s);
    }

    #[tokio::test]
    async fn test_match_persistence_and_20min_host_crash_recovery() {
        let dir_h = temp_dir("recover-host");
        let host = LanArcade::new_for_test(dir_h.clone(), "房主R");
        let host_id = host.0.state.lock().await.profile.peer_id.clone();

        let created = host
            .handle_host_call(
                "lan.createRoom",
                &json!({ "gameKey": "gomoku", "gameTitle": "五子棋", "maxPlayers": 2 }),
                false,
            )
            .await
            .unwrap();
        let room_id = created["room"]["roomId"].as_str().unwrap().to_owned();
        let room_token = created["room"]["roomToken"].as_str().unwrap().to_owned();

        // 模拟一位已授权访客入座
        {
            let mut st = host.0.state.lock().await;
            let room = st.room.as_mut().unwrap();
            room.snapshot.members.push(RoomMember {
                peer_id: "guest-x".to_owned(),
                nickname: "访客X".to_owned(),
                device_name: "PC-X".to_owned(),
                seat: 1,
                role: "guest".to_owned(),
                connected: true,
                is_ai: None,
                ready: Some(true),
            });
            room.member_auth.insert(
                "guest-x".to_owned(),
                MemberAuth {
                    token: "guest-tok-999".to_owned(),
                    bound_ip: "127.0.0.1".to_owned(),
                },
            );
        }

        host.handle_host_call("lan.startGame", &json!({ "initData": { "boardSize": 15 } }), false)
            .await
            .unwrap();
        host.handle_host_call(
            "lan.sendAction",
            &json!({ "actionType": "move", "payload": { "r": 7, "c": 7 } }),
            false,
        )
        .await
        .unwrap();

        // 确认磁盘上已写入 20 分钟有效期的对局记录
        let list_res = host.handle_host_call("lan.listMatchRecords", &json!({}), false).await.unwrap();
        let records = list_res["records"].as_array().unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0]["recoverable"], true);
        assert_eq!(records[0]["actionCount"], 1);
        assert!(
            records[0]["reconnectExpiresAt"].as_u64().unwrap() > now_ms() + 19 * 60 * 1000,
            "reconnect TTL should be ~20 minutes"
        );

        // 模拟整个桌面端闪退后重启：用相同 data_dir 与 peer_id 创建新实例
        let mut restarted_profile = load_or_create_profile(&dir_h.join(PROFILE_FILE_NAME));
        restarted_profile.peer_id = host_id.clone();
        restarted_profile.nickname = host.0.state.lock().await.profile.nickname.clone();
        let restarted = LanArcade::build_internal(None, dir_h.join(PROFILE_FILE_NAME), restarted_profile);

        let snap = restarted.snapshot().await;
        let rec_list = snap["recoverableMatches"].as_array().unwrap();
        assert_eq!(rec_list.len(), 1);
        assert_eq!(rec_list[0]["roomId"], room_id);

        let mut events = restarted.subscribe();
        let resumed = restarted
            .handle_host_call("lan.resumeMatch", &json!({ "roomId": room_id }), false)
            .await
            .unwrap();
        assert_eq!(resumed["ok"], true);
        assert_eq!(resumed["mode"], "host_resumed");
        assert_eq!(resumed["room"]["roomToken"], room_token);
        assert!(resumed["room"]["pausedForReconnect"].is_object());

        // 校验访客凭证已完整恢复，且恢复时回放了历史动作
        {
            let st = restarted.0.state.lock().await;
            let room = st.room.as_ref().unwrap();
            assert_eq!(
                room.member_auth.get("guest-x").map(|a| a.token.as_str()),
                Some("guest-tok-999")
            );
            assert_eq!(room.action_log.len(), 1);
        }
        let ev1 = events.try_recv().unwrap();
        let ev2 = events.try_recv().unwrap();
        assert_eq!(ev1["event"], "game_start");
        assert_eq!(ev1["data"]["recovered"], true);
        assert_eq!(ev2["event"], "game_action");
        assert_eq!(ev2["data"]["replayed"], true);

        // 结束对局后状态变为 completed，不可再恢复，但历史记录仍保留；删除后清空
        restarted
            .handle_host_call("lan.endGame", &json!({ "reason": "finished" }), false)
            .await
            .unwrap();
        let after_end = restarted.handle_host_call("lan.listMatchRecords", &json!({}), false).await.unwrap();
        assert_eq!(after_end["records"][0]["phase"], "completed");
        assert_eq!(after_end["records"][0]["recoverable"], false);
        assert!(
            restarted
                .handle_host_call("lan.resumeMatch", &json!({ "roomId": room_id }), false)
                .await
                .is_err()
        );
        restarted
            .handle_host_call("lan.deleteMatchRecord", &json!({ "roomId": room_id }), false)
            .await
            .unwrap();
        let after_del = restarted.handle_host_call("lan.listMatchRecords", &json!({}), false).await.unwrap();
        assert!(after_del["records"].as_array().unwrap().is_empty());

        let _ = fs::remove_dir_all(dir_h);
    }

    async fn bind_http_only(engine: &LanArcade) -> u16 {
        let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        {
            let mut st = engine.0.state.lock().await;
            st.signal_port = port;
            st.local_ips = vec![Ipv4Addr::new(127, 0, 0, 1)];
            st.running = true;
        }
        let router = engine.build_router();
        tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                router.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await;
        });
        port
    }

    #[test]
    fn test_nickname_guard_normalization_hashes_and_rules() {
        // 验证内置屏蔽列表均为合法的 64 位小写 SHA-256 摘要（不包含任何明文）
        assert_eq!(BLOCKED_NICK_HASHES.len(), 19);
        for h in BLOCKED_NICK_HASHES {
            assert_eq!(h.len(), 64);
            assert!(h.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()));
        }

        // 用无敏感合成短语验证加盐哈希与全角/零宽/分隔符归一化拦截
        let synthetic_phrase = "示例禁词";
        let synthetic_hash = sha256_hex(format!("{NICK_HASH_SALT}{synthetic_phrase}").as_bytes());
        let block_list = [synthetic_hash.as_str()];
        assert!(is_blocked_nickname(&normalize_nickname_for_check("示例禁词"), &block_list, &[]));
        assert!(is_blocked_nickname(&normalize_nickname_for_check("示·例\u{200B} 禁\u{3000}词"), &block_list, &[]));
        assert!(is_blocked_nickname(&normalize_nickname_for_check("ＡＢ_Ｃ-1"), &[], &["abc1".to_owned()]));
        assert_eq!(normalize_nickname_for_check("Ａ\u{200B}·Ｂ 01"), "ab01");

        // 本地扩展屏蔽词拦截角色词/拼音占位
        let extra = vec!["测试角色词".to_owned(), "testpinyin".to_owned()];
        assert!(validate_nickname("测试角色词", &extra).is_err());
        assert!(validate_nickname("testpinyin", &extra).is_err());

        // 拒绝纯英文、dev_ 前缀、含标点、长度越界
        assert!(validate_nickname("ascii", &[]).is_err());
        assert!(validate_nickname("dev_123", &[]).is_err());
        assert!(validate_nickname("测·试", &[]).is_err());
        assert!(validate_nickname("明", &[]).is_err());
        assert!(validate_nickname("摸鱼测试一二三四五", &[]).is_err());

        // 接受合规中文昵称
        assert_eq!(validate_nickname("借方测试", &[]).unwrap(), "借方测试");
        assert_eq!(validate_nickname("摸鱼测试01", &[]).unwrap(), "摸鱼测试01");
    }

    #[tokio::test]
    async fn test_loan_ledger_lifecycle_and_persistence() {
        let dir_b = temp_dir("loan-borrower");
        let dir_l = temp_dir("loan-lender");
        let borrower = LanArcade::new_for_test(dir_b.clone(), "借方测试");
        let lender = LanArcade::new_for_test(dir_l.clone(), "贷方测试");
        let port_b = bind_http_only(&borrower).await;
        let port_l = bind_http_only(&lender).await;

        let borrower_id = borrower.0.state.lock().await.profile.peer_id.clone();
        let lender_id = lender.0.state.lock().await.profile.peer_id.clone();
        {
            let mut st_b = borrower.0.state.lock().await;
            st_b.peers.insert(
                lender_id.clone(),
                PeerInfo {
                    peer_id: lender_id.clone(),
                    nickname: "贷方测试".to_owned(),
                    device_name: "PC-L".to_owned(),
                    ip: "127.0.0.1".to_owned(),
                    signal_port: port_l,
                    status: "idle".to_owned(),
                    game_key: String::new(),
                    room_id: String::new(),
                    last_seen_ms: now_ms(),
                    manual: Some(true),
                },
            );
        }
        {
            let mut st_l = lender.0.state.lock().await;
            st_l.peers.insert(
                borrower_id.clone(),
                PeerInfo {
                    peer_id: borrower_id.clone(),
                    nickname: "借方测试".to_owned(),
                    device_name: "PC-B".to_owned(),
                    ip: "127.0.0.1".to_owned(),
                    signal_port: port_b,
                    status: "idle".to_owned(),
                    game_key: String::new(),
                    room_id: String::new(),
                    last_seen_ms: now_ms(),
                    manual: Some(true),
                },
            );
        }

        // 余额非负时不允许申请借款
        assert!(
            borrower
                .handle_host_call(
                    "lan.requestLoan",
                    &json!({ "lenderPeerId": lender_id, "amount": 500 }),
                    false
                )
                .await
                .is_err()
        );

        // 同步负余额（超出下限应被 clamp 至 -2000）
        let sync_res = borrower
            .handle_host_call("lan.syncEconomyBalance", &json!({ "balance": -9999 }), false)
            .await
            .unwrap();
        assert_eq!(sync_res["balance"], DEBT_LIMIT);

        // 借款申请 -> 双方生成 pending 记录
        let req_res = borrower
            .handle_host_call(
                "lan.requestLoan",
                &json!({ "lenderPeerId": lender_id, "amount": 100, "note": "周转一下" }),
                false,
            )
            .await
            .unwrap();
        let loan_id = req_res["loan"]["loanId"].as_str().unwrap().to_owned();
        assert_eq!(req_res["loan"]["status"], "pending");

        lender.handle_host_call("lan.syncEconomyBalance", &json!({ "balance": 500 }), false).await.unwrap();
        // 出借方审批：5% 利率 + 按天 7 天周期
        let decide_res = lender
            .handle_host_call(
                "lan.decideLoan",
                &json!({
                    "loanId": loan_id,
                    "decision": "approve",
                    "amount": 100,
                    "repayMode": "days",
                    "repayDays": 7,
                    "interestRate": 5
                }),
                false,
            )
            .await
            .unwrap();
        assert_eq!(decide_res["synced"], true);
        assert_eq!(decide_res["loan"]["totalDue"], 105);
        assert_eq!(decide_res["loan"]["remaining"], 105);
        assert_eq!(decide_res["loan"]["status"], "active");

        borrower.handle_host_call("lan.syncEconomyBalance", &json!({ "balance": 100 }), false).await.unwrap();
        // 部分还款 40
        let repay1 = borrower
            .handle_host_call("lan.repayLoan", &json!({ "loanId": loan_id, "amount": 40 }), false)
            .await
            .unwrap();
        assert_eq!(repay1["synced"], true);
        assert_eq!(repay1["loan"]["remaining"], 65);
        assert_eq!(repay1["loan"]["status"], "active");

        // 无凭据伪造还款被拒绝；累计还款重复发送不会重复扣债或入账。
        let forged = lender.0.http_client.post(format_http_url("127.0.0.1", port_l, "/lan/loan/repay"))
            .json(&json!({ "loanId": loan_id, "senderPeerId": borrower_id, "operationId": Uuid::new_v4().to_string(), "paidTotal": 100 }))
            .send().await.unwrap();
        assert_eq!(forged.status(), StatusCode::FORBIDDEN);
        let replay = json!({ "loanId": loan_id, "senderPeerId": borrower_id, "authToken": req_res["loan"]["authToken"],
            "operationId": Uuid::new_v4().to_string(), "paidTotal": 40 });
        for _ in 0..2 {
            let result = lender.0.http_client.post(format_http_url("127.0.0.1", port_l, "/lan/loan/repay"))
                .json(&replay).send().await.unwrap().json::<Value>().await.unwrap();
            assert_eq!(result["loan"]["remaining"], 65);
        }
        assert_eq!(lender.0.state.lock().await.ledger.balance, 440);
        assert!(lender.handle_host_call("lan.extendLoan", &json!({ "loanId": loan_id, "extraDays": u64::MAX }), false).await.is_err());
        // 展期 3 天
        let old_due = repay1["loan"]["repayDueAt"].as_u64().unwrap();
        let ext = lender
            .handle_host_call("lan.extendLoan", &json!({ "loanId": loan_id, "extraDays": 3 }), false)
            .await
            .unwrap();
        assert_eq!(ext["synced"], true);
        assert!(ext["loan"]["repayDueAt"].as_u64().unwrap() >= old_due + 3 * MS_PER_DAY - 2000);

        borrower.handle_host_call("lan.syncEconomyBalance", &json!({ "balance": 100 }), false).await.unwrap();
        // 结清剩余 65
        let repay2 = borrower
            .handle_host_call("lan.repayLoan", &json!({ "loanId": loan_id, "amount": 100 }), false)
            .await
            .unwrap();
        assert_eq!(repay2["synced"], true);
        assert_eq!(repay2["loan"]["remaining"], 0);
        assert_eq!(repay2["loan"]["status"], "repaid");

        borrower.handle_host_call("lan.syncEconomyBalance", &json!({ "balance": -100 }), false).await.unwrap();
        // 再发起一笔按局借款并测试免债
        let req2 = borrower
            .handle_host_call(
                "lan.requestLoan",
                &json!({ "lenderPeerId": lender_id, "amount": 50 }),
                false,
            )
            .await
            .unwrap();
        let loan2_id = req2["loan"]["loanId"].as_str().unwrap().to_owned();
        lender
            .handle_host_call(
                "lan.decideLoan",
                &json!({
                    "loanId": loan2_id,
                    "decision": "approve",
                    "repayMode": "rounds",
                    "repayRounds": 5,
                    "interestRate": 10
                }),
                false,
            )
            .await
            .unwrap();
        // 同一局重复上报仅累计一次，且局数同步给出借方。
        for _ in 0..2 {
            borrower.handle_host_call("lan.syncEconomyBalance", &json!({ "balance": -50, "completedMatchId": "round:1" }), false).await.unwrap();
        }
        assert_eq!(lender.0.state.lock().await.ledger.loans.iter().find(|l| l.loan_id == loan2_id).unwrap().rounds_elapsed, 1);
        let offline_peer = lender.0.state.lock().await.peers.remove(&borrower_id).unwrap();
        let forg = lender
            .handle_host_call("lan.forgiveLoan", &json!({ "loanId": loan2_id }), false)
            .await
            .unwrap();
        assert_eq!(forg["synced"], false);
        let offline_ledger = load_ledger(&dir_l.join(LEDGER_FILE_NAME));
        assert_eq!(offline_ledger.loans.iter().find(|l| l.loan_id == loan2_id).unwrap().pending_operations.len(), 1);
        lender.0.state.lock().await.peers.insert(borrower_id.clone(), offline_peer);
        lender.handle_host_call("lan.getEconomyLedger", &json!({}), false).await.unwrap();
        assert!(lender.0.state.lock().await.ledger.loans.iter().find(|l| l.loan_id == loan2_id).unwrap().pending_operations.is_empty());
        assert_eq!(borrower.0.state.lock().await.ledger.loans.iter().find(|l| l.loan_id == loan2_id).unwrap().status, "forgiven");
        let mut many_active = Vec::new();
        for index in 0..=MAX_LOANS {
            let mut loan = offline_ledger.loans[0].clone();
            loan.loan_id = format!("active-{index}"); loan.status = "active".to_owned(); many_active.push(loan);
        }
        trim_loans(&mut many_active);
        assert_eq!(many_active.len(), MAX_LOANS + 1);
        assert_eq!(forg["loan"]["status"], "forgiven");
        assert_eq!(forg["loan"]["remaining"], 0);

        // /lan/loan/sync 对账接口应返回该两笔记录
        let sync_resp = lender
            .0
            .http_client
            .post(format_http_url("127.0.0.1", port_b, "/lan/loan/sync"))
            .json(&json!({ "peerId": lender_id, "loanId": loan_id, "authToken": req_res["loan"]["authToken"] }))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        assert_eq!(sync_resp["loans"].as_array().unwrap().len(), 1);

        // 重启后从磁盘重载账本并校验完整性（篡改应被 checksum 检测拦截）
        let reloaded = load_ledger(&dir_b.join(LEDGER_FILE_NAME));
        assert_eq!(reloaded.balance, -50);
        assert_eq!(reloaded.loans.len(), 2);

        let mut tampered: Value = serde_json::from_slice(&fs::read(dir_b.join(LEDGER_FILE_NAME)).unwrap()).unwrap();
        tampered["balance"] = json!(999_999);
        fs::write(dir_b.join(LEDGER_FILE_NAME), serde_json::to_vec(&tampered).unwrap()).unwrap();
        let after_tamper = load_ledger(&dir_b.join(LEDGER_FILE_NAME));
        assert_eq!(after_tamper.balance, 0);
        assert!(after_tamper.loans.is_empty());

        let _ = fs::remove_dir_all(dir_b);
        let _ = fs::remove_dir_all(dir_l);
    }
}
