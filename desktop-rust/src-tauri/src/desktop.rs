use crate::sync_util::MutexRecover;
// 作者：Lethe；创建日期：2026-12-11。
// 桌面能力仅由经过同源校验的本机网关调用，不向业务服务器开放系统权限。
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
    time::Instant,
};
use tauri::{
    window::{ProgressBarState, ProgressBarStatus},
    Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_autostart::ManagerExt as AutostartExt;
use tauri_plugin_global_shortcut::GlobalShortcutExt;
use tauri_plugin_notification::NotificationExt;

#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Preferences {
    pub open_at_login: bool,
    pub start_hidden: bool,
    pub close_action: String,
    pub global_shortcut: String,
    pub notifications: bool,
    pub sound: bool,
    pub sound_name: String,
    pub tray_blink: bool,
    pub taskbar_flash: bool,
    pub show_unread_count: bool,
    pub quiet_enabled: bool,
    pub quiet_start: String,
    pub quiet_end: String,
    pub zoom_factor: f64,
    pub unload_when_idle: bool,
    pub unload_after_minutes: u32,
    pub suspend_in_background: bool,
    pub aurora_glow: bool,
    pub background_palette: String,
    pub desktop_pet: bool,
    pub seasonal_mode: String,
    pub seasonal_theme_id: String,
    pub seasonal_prompt_enabled: bool,
    pub seasonal_decorations: bool,
    pub seasonal_full_theme: bool,
    pub seasonal_snowfall: bool,
    pub seasonal_accepted_season: String,
    pub seasonal_dismissed_season: String,
    pub seasonal_last_version: String,
    pub active_theme_pack: String,
    pub active_palette_pack: String,
    pub active_palette_id: String,
    pub active_seasonal_pack: String,
    pub auto_check_updates: bool,
    pub auto_download_updates: bool,
    pub update_channel: String,
    pub auto_clean_updates: bool,
    pub data_directory: String,
    pub log_directory: String,
    pub updates_directory: String,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            open_at_login: false,
            start_hidden: false,
            close_action: "tray".into(),
            global_shortcut: "CommandOrControl+Alt+O".into(),
            notifications: true,
            sound: true,
            sound_name: "system".into(),
            tray_blink: true,
            taskbar_flash: true,
            show_unread_count: true,
            quiet_enabled: false,
            quiet_start: "22:00".into(),
            quiet_end: "08:00".into(),
            zoom_factor: 1.0,
            unload_when_idle: true,
            unload_after_minutes: 10,
            suspend_in_background: true,
            aurora_glow: true,
            background_palette: String::new(),
            desktop_pet: true,
            seasonal_mode: "auto".into(),
            seasonal_theme_id: String::new(),
            seasonal_prompt_enabled: true,
            seasonal_decorations: true,
            seasonal_full_theme: true,
            seasonal_snowfall: true,
            seasonal_accepted_season: String::new(),
            seasonal_dismissed_season: String::new(),
            seasonal_last_version: String::new(),
            active_theme_pack: String::new(),
            active_palette_pack: String::new(),
            active_palette_id: String::new(),
            active_seasonal_pack: String::new(),
            auto_check_updates: true,
            auto_download_updates: true,
            update_channel: "stable".into(),
            auto_clean_updates: true,
            data_directory: String::new(),
            log_directory: String::new(),
            updates_directory: String::new(),
        }
    }
}
pub struct DesktopState {
    base_data: PathBuf,
    data: PathBuf,
    gateway_origin: Mutex<String>,
    market_open: Mutex<()>,
    pending_market_plugin: Mutex<Option<Value>>,
    prefs: Mutex<Preferences>,
    warning: Mutex<String>,
    unread: std::sync::atomic::AtomicUsize,
    blink_state: Mutex<(bool, u64)>,
    tray_generation: std::sync::atomic::AtomicU64,
    last_cpu: Mutex<Option<(Instant, HashMap<u32, f64>)>>,
    metrics_cache: Mutex<MetricsCache>,
    just_updated: Mutex<Option<Value>>,
    notified_updates: Mutex<HashSet<String>>,
}

/// 解析应用数据根目录：若用户曾迁移应用数据目录，优先读取基础目录下的重定向指针。
pub fn resolve_data_dir(base_data: &Path) -> PathBuf {
    let pointer = base_data.join("storage-redirect.json");
    if let Ok(raw) = fs::read(&pointer) {
        if let Ok(val) = serde_json::from_slice::<Value>(&raw) {
            if let Some(dir) = val.get("dataDirectory").and_then(Value::as_str) {
                let path = PathBuf::from(dir.trim());
                if path.is_absolute() && fs::create_dir_all(&path).is_ok() {
                    return path;
                }
            }
        }
    }
    base_data.to_path_buf()
}

pub fn init(app: &tauri::AppHandle, base_data: PathBuf, data: PathBuf) {
    let prefs = fs::read(data.join("desktop-settings.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Preferences>(&bytes).ok())
        .map(normalize_seasonal_prefs)
        .filter(|value| validate(value).is_ok())
        .unwrap_or_default();
    app.manage(DesktopState {
        base_data,
        data,
        gateway_origin: Mutex::new(String::new()),
        market_open: Mutex::new(()),
        pending_market_plugin: Mutex::new(None),
        prefs: Mutex::new(prefs.clone()),
        warning: Mutex::new(String::new()),
        unread: std::sync::atomic::AtomicUsize::new(0),
        blink_state: Mutex::new((false, 0)),
        tray_generation: std::sync::atomic::AtomicU64::new(0),
        last_cpu: Mutex::new(None),
        metrics_cache: Mutex::new(MetricsCache::default()),
        just_updated: Mutex::new(None),
        notified_updates: Mutex::new(HashSet::new()),
    });
    if !prefs.global_shortcut.is_empty() {
        if app
            .global_shortcut()
            .register(prefs.global_shortcut.as_str())
            .is_err()
        {
            *app.state::<DesktopState>().warning.recover_lock() =
                "唤起快捷键被其他程序占用，请在设置中修改。".into();
        }
    }
    if prefs.auto_clean_updates {
        let _ = clean_old_updates(app);
    }
    ensure_windows_notification_aumid(app);
    check_and_notify_completed_update(app);
    log(app, "桌面程序已启动");
}

/// 确保 Windows 注册了当前应用的 AppUserModelID（AUMID），使 WinRT 系统右下角 Toast 通知能够稳定弹出。
fn ensure_windows_notification_aumid(app: &tauri::AppHandle) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        #[link(name = "shell32")]
        extern "system" {
            fn SetCurrentProcessExplicitAppUserModelID(app_id: *const u16) -> i32;
        }

        let identifier = app.config().identifier.clone();
        if identifier.is_empty() {
            return;
        }
        let wide: Vec<u16> = identifier.encode_utf16().chain(Some(0)).collect();
        unsafe {
            let _ = SetCurrentProcessExplicitAppUserModelID(wide.as_ptr());
        }

        let reg_key = format!(r"HKCU\Software\Classes\AppUserModelId\{identifier}");
        let mut commands: Vec<Vec<String>> = vec![
            vec![
                "add".into(),
                reg_key.clone(),
                "/v".into(),
                "DisplayName".into(),
                "/t".into(),
                "REG_SZ".into(),
                "/d".into(),
                "云舵".into(),
                "/f".into(),
            ],
            vec![
                "add".into(),
                reg_key.clone(),
                "/v".into(),
                "IconBackgroundColor".into(),
                "/t".into(),
                "REG_SZ".into(),
                "/d".into(),
                "0".into(),
                "/f".into(),
            ],
        ];
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                let icon_path = dir.join("icon.ico");
                if icon_path.exists() {
                    commands.push(vec![
                        "add".into(),
                        reg_key,
                        "/v".into(),
                        "IconUri".into(),
                        "/t".into(),
                        "REG_SZ".into(),
                        "/d".into(),
                        icon_path.to_string_lossy().to_string(),
                        "/f".into(),
                    ]);
                }
            }
        }
        let settings_key = format!(
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Notifications\Settings\{identifier}"
        );
        commands.push(vec![
            "add".into(),
            settings_key,
            "/v".into(),
            "ShowInActionCenter".into(),
            "/t".into(),
            "REG_DWORD".into(),
            "/d".into(),
            "1".into(),
            "/f".into(),
        ]);

        for args in commands {
            let _ = std::process::Command::new("reg.exe")
                .args(args)
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = app;
}

/// 静默更新启动前写入一次性标记，新版启动后自动弹出系统通知与更新内容弹窗。
pub fn record_pending_update_notice(
    app: &tauri::AppHandle,
    from_version: &str,
    to_version: &str,
    published_at: &str,
    notes: &str,
    release_url: &str,
    releases: &[Value],
) {
    let state = app.state::<DesktopState>();
    let marker = state.base_data.join("pending-update-notice.json");
    let body = json!({
        "fromVersion": from_version,
        "toVersion": to_version,
        "publishedAt": published_at,
        "notes": notes,
        "releaseUrl": release_url,
        "releases": releases,
        "at": std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs()
    });
    if let Ok(raw) = serde_json::to_vec_pretty(&body) {
        let _ = fs::write(&marker, raw);
    }
}

fn check_and_notify_completed_update(app: &tauri::AppHandle) {
    let state = app.state::<DesktopState>();
    let marker = state.base_data.join("pending-update-notice.json");
    let Ok(raw) = fs::read(&marker) else {
        return;
    };
    let Ok(val) = serde_json::from_slice::<Value>(&raw) else {
        let _ = fs::remove_file(&marker);
        return;
    };
    let to_version = val.get("toVersion").and_then(Value::as_str).unwrap_or("");
    let from_version = val.get("fromVersion").and_then(Value::as_str).unwrap_or("");
    let current = app.package_info().version.to_string();
    if to_version.is_empty() || compare_semver_simple(&current, to_version) < 0 {
        return;
    }
    let _ = fs::remove_file(&marker);
    let summary = if !from_version.is_empty() && from_version != current {
        format!("已自动升级至 v{current}（原 v{from_version}），现可继续使用。")
    } else {
        format!("已自动升级至最新版本 v{current}，现可继续使用。")
    };
    let published_at = val.get("publishedAt").and_then(Value::as_str).unwrap_or("");
    let notes = val.get("notes").and_then(Value::as_str).unwrap_or("");
    let release_url = val.get("releaseUrl").and_then(Value::as_str).unwrap_or("");
    let releases = val
        .get("releases")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    *state.just_updated.recover_lock() = Some(json!({
        "fromVersion": from_version,
        "version": current,
        "publishedAt": published_at,
        "notes": notes,
        "releaseUrl": release_url,
        "releases": releases,
        "message": summary
    }));
    let handle = app.clone();
    let body_text = summary.clone();
    // 稍微延迟 1.2 秒待托盘与窗口初始化完成后弹出系统通知，确保用户清晰看到。
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
        let prefs = preferences(&handle);
        if !prefs.notifications || is_quiet_now(&prefs) {
            log(&handle, "静默更新完成系统通知已按通知开关或免打扰时段跳过");
            return;
        }
        let mut builder = handle
            .notification()
            .builder()
            .title("云舵已静默更新完成")
            .body(body_text);
        if !prefs.sound || prefs.sound_name != "system" {
            builder = builder.silent();
        }
        if let Err(err) = builder.show() {
            log(&handle, &format!("静默更新系统通知发送失败：{err}"));
        } else {
            log(&handle, "静默更新系统通知已送达操作系统");
        }
        if prefs.sound && prefs.sound_name != "system" {
            system_sound(&prefs.sound_name);
        }
    });
    log(app, &format!("静默更新完成通知已触发：{summary}"));
}

/// 获取本机当前时刻对应的当日分钟数（0..1440），用于后台原生通知判断免打扰时段。
fn current_local_minute() -> u32 {
    #[cfg(target_os = "windows")]
    {
        #[repr(C)]
        #[derive(Default)]
        struct SystemTimeWin {
            year: u16,
            month: u16,
            day_of_week: u16,
            day: u16,
            hour: u16,
            minute: u16,
            second: u16,
            milliseconds: u16,
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn GetLocalTime(lp_system_time: *mut SystemTimeWin);
        }
        let mut st = SystemTimeWin::default();
        unsafe { GetLocalTime(&mut st) };
        return u32::from(st.hour) * 60 + u32::from(st.minute);
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(out) = Command::new("date").arg("+%H:%M").output() {
            if let Ok(text) = std::str::from_utf8(&out.stdout) {
                if let Some(m) = minute(text.trim()) {
                    return m;
                }
            }
        }
        let secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        ((secs / 60) % 1440) as u32
    }
}

/// 判断给定分钟数是否落在用户配置的免打扰时段内（起止相同视为全天免打扰）。
fn is_quiet_minute(prefs: &Preferences, minutes: u32) -> bool {
    if !prefs.quiet_enabled {
        return false;
    }
    let start = minute(&prefs.quiet_start).unwrap_or(1320);
    let end = minute(&prefs.quiet_end).unwrap_or(480);
    start == end
        || if start < end {
            minutes >= start && minutes < end
        } else {
            minutes >= start || minutes < end
        }
}

pub(crate) fn is_quiet_now(prefs: &Preferences) -> bool {
    prefs.quiet_enabled && is_quiet_minute(prefs, current_local_minute())
}

fn should_notify_update(prefs: &Preferences, foreground: bool, minutes: u32) -> bool {
    prefs.notifications && !foreground && !is_quiet_minute(prefs, minutes)
}

fn should_notify_update_available(prefs: &Preferences, is_manual: bool) -> bool {
    !prefs.auto_download_updates || is_manual
}

#[cfg(target_os = "windows")]
fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

#[cfg(target_os = "windows")]
fn show_windows_protocol_toast(app_id: &str, title: &str, body: &str, launch_url: &str, silent: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let audio = if silent { r#"<audio silent="true"/>"# } else { "" };
    let xml = format!(
        r#"<toast launch="{}" activationType="protocol"><visual><binding template="ToastGeneric"><text>{}</text><text>{}</text></binding></visual>{}</toast>"#,
        xml_escape(launch_url),
        xml_escape(title),
        xml_escape(body),
        audio
    );
    let ps_xml = xml.replace('\'', "''");
    let ps_app_id = app_id.replace('\'', "''");
    let script = format!(
        "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null; \
         [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null; \
         $doc = New-Object Windows.Data.Xml.Dom.XmlDocument; \
         $doc.LoadXml('{ps_xml}'); \
         $toast = [Windows.UI.Notifications.ToastNotification]::new($doc); \
         [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{ps_app_id}').Show($toast)"
    );
    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("无法启动 PowerShell 通知：{e}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    Ok(())
}

/// 检测到已安装插件有可用更新时弹出系统通知，点击后经 opsdeck:// 协议直达插件市场「可更新」视图。
pub fn notify_plugin_updates(app: &tauri::AppHandle, channel: &str, updates: &[(String, String, String)]) {
    if updates.is_empty() {
        return;
    }
    let prefs = preferences(app);
    if !prefs.notifications || is_quiet_now(&prefs) {
        return;
    }
    let market_focused = app
        .get_webview_window("plugin-market")
        .map(|w| w.is_focused().unwrap_or(false) && w.is_visible().unwrap_or(false))
        .unwrap_or(false);
    if market_focused {
        return;
    }
    let mut parts: Vec<String> = updates
        .iter()
        .map(|(id, _, ver)| format!("{id}@{ver}"))
        .collect();
    parts.sort();
    let dedup_key = format!("plugin-updates:{channel}:{}", parts.join(","));

    let state = app.state::<DesktopState>();
    let persist_path = state.base_data.join("notified-plugin-updates.json");
    let mut persisted: Vec<String> = fs::read(&persist_path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    if persisted.iter().any(|k| k == &dedup_key) {
        return;
    }
    let inserted = state.notified_updates.recover_lock().insert(dedup_key.clone());
    if !inserted {
        return;
    }
    persisted.push(dedup_key);
    if persisted.len() > 100 {
        let drop_count = persisted.len() - 100;
        persisted.drain(0..drop_count);
    }
    if let Ok(bytes) = serde_json::to_vec(&persisted) {
        let tmp = persist_path.with_extension("tmp");
        let _ = fs::write(&tmp, bytes).and_then(|_| fs::rename(tmp, &persist_path));
    }

    let title = if updates.len() == 1 {
        format!("插件有更新：{}", updates[0].1)
    } else {
        format!("发现 {} 个插件可更新", updates.len())
    };
    let body = if updates.len() == 1 {
        format!("v{} 已发布，点击打开插件市场即可更新。", updates[0].2)
    } else {
        let names = updates.iter().take(3).map(|(_, n, _)| n.as_str()).collect::<Vec<_>>().join("、");
        if updates.len() > 3 {
            format!("{names} 等 {} 个插件有新版本，点击打开插件市场一键更新。", updates.len())
        } else {
            format!("{names} 有新版本，点击打开插件市场一键更新。")
        }
    };
    let clean_channel = if channel == "beta" { "beta" } else { "stable" };
    let launch_url = format!("opsdeck://plugins/market?channel={clean_channel}&view=updates");
    let silent = !prefs.sound || prefs.sound_name != "system";
    let custom_sound = if prefs.sound && prefs.sound_name != "system" {
        Some(prefs.sound_name.clone())
    } else {
        None
    };
    let flash_taskbar = prefs.taskbar_flash;
    let app_handle = app.clone();
    std::thread::spawn(move || {
        ensure_windows_notification_aumid(&app_handle);

        #[cfg(target_os = "windows")]
        let shown_via_protocol = show_windows_protocol_toast(
            &app_handle.config().identifier,
            &title,
            &body,
            &launch_url,
            silent,
        )
        .is_ok();
        #[cfg(not(target_os = "windows"))]
        let shown_via_protocol = false;

        if !shown_via_protocol {
            let _ = launch_url;
            let mut builder = app_handle.notification().builder().title(title).body(body);
            if silent {
                builder = builder.silent();
            }
            if let Err(err) = builder.show() {
                log(&app_handle, &format!("插件更新系统通知发送失败：{err}"));
            } else {
                log(&app_handle, "插件更新系统通知已送达操作系统");
            }
        } else {
            log(&app_handle, "插件更新可点击系统通知已送达操作系统");
        }
        if let Some(name) = custom_sound {
            system_sound(&name);
        }
        if flash_taskbar {
            if let Some(window) = app_handle.get_webview_window("main") {
                let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
            }
        }
    });
}

fn maybe_send_update_notification(
    app: &tauri::AppHandle,
    dedup_key: String,
    title: String,
    body: String,
    log_label: &str,
) {
    let prefs = preferences(app);
    let foreground = app
        .get_webview_window("main")
        .map(|w| w.is_focused().unwrap_or(false) && w.is_visible().unwrap_or(false))
        .unwrap_or(false);
    if !should_notify_update(&prefs, foreground, current_local_minute()) {
        return;
    }
    let should_send = app
        .try_state::<DesktopState>()
        .map(|s| s.notified_updates.recover_lock().insert(dedup_key))
        .unwrap_or(false);
    if !should_send {
        return;
    }
    ensure_windows_notification_aumid(app);
    let mut builder = app.notification().builder().title(title).body(body);
    if !prefs.sound || prefs.sound_name != "system" {
        builder = builder.silent();
    }
    if let Err(err) = builder.show() {
        log(app, &format!("{log_label}发送失败：{err}"));
    } else {
        log(app, &format!("{log_label}已送达操作系统"));
    }
    if prefs.sound && prefs.sound_name != "system" {
        system_sound(&prefs.sound_name);
    }
    if prefs.taskbar_flash {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
        }
    }
}

/// 检测到新版本且未启用自动静默下载（或需手动安装）时，在后台发送一次系统通知。
pub fn notify_update_available(
    app: &tauri::AppHandle,
    channel: &str,
    version: &str,
    current: &str,
    is_manual: bool,
) {
    let prefs = preferences(app);
    // 开启自动下载且支持静默升级时，改为等待下载校验完成后统一提醒，避免同版本连续弹两次通知。
    if !should_notify_update_available(&prefs, is_manual) {
        return;
    }
    let body = if is_manual {
        format!("当前版本 v{current}，打开云舵即可下载安装包手动升级。")
    } else {
        format!("当前版本 v{current}，打开云舵即可下载并重启升级。")
    };
    maybe_send_update_notification(
        app,
        format!("available:{channel}:{version}"),
        format!("发现云舵新版本 v{version}"),
        body,
        "新版本系统通知",
    );
}

/// 更新包静默下载并校验完成后，在后台按通道+版本去重发送一次系统通知提醒用户重启更新。
pub fn notify_update_downloaded(
    app: &tauri::AppHandle,
    channel: &str,
    version: &str,
    is_manual: bool,
) {
    let body = if is_manual {
        "更新包已校验完成，打开云舵即可打开安装包手动升级。".to_owned()
    } else {
        "更新包已静默下载并校验完成，打开云舵点击“重启并更新”即可升级。".to_owned()
    };
    maybe_send_update_notification(
        app,
        format!("downloaded:{channel}:{version}"),
        format!("云舵新版本 v{version} 已下载完成"),
        body,
        "更新包就绪系统通知",
    );
}
pub fn preferences(app: &tauri::AppHandle) -> Preferences {
    app.state::<DesktopState>().prefs.recover_lock().clone()
}
pub fn snapshot(app: &tauri::AppHandle) -> Value {
    let mut prefs = preferences(app);
    let state = app.state::<DesktopState>();
    prefs.open_at_login = app.autolaunch().is_enabled().unwrap_or(prefs.open_at_login);
    json!({
        "preferences": prefs,
        "warning": *state.warning.recover_lock(),
        "version": app.package_info().version.to_string(),
        "unread": state.unread.load(std::sync::atomic::Ordering::Relaxed),
        "platform": std::env::consts::OS,
        "justUpdated": state.just_updated.recover_lock().clone()
    })
}
fn minute(value: &str) -> Option<u32> {
    let (hour, minute) = value.split_once(':')?;
    let (hour, minute) = (hour.parse::<u32>().ok()?, minute.parse::<u32>().ok()?);
    if hour < 24 && minute < 60 {
        Some(hour * 60 + minute)
    } else {
        None
    }
}
/// 校验节日主题 ID 是否属于受支持的多节日白名单（与 internal/app/holidays/registry.json 对齐）。
pub fn is_valid_holiday_id(raw: &str) -> bool {
    matches!(
        raw,
        "spring_festival"
            | "new_year"
            | "dragon_boat"
            | "mid_autumn"
            | "national_day"
            | "halloween"
            | "christmas"
    )
}

/// 兼容旧版 `seasonalMode: "christmas"`，自动迁移为 `manual` + `christmas`。
fn normalize_seasonal_prefs(mut prefs: Preferences) -> Preferences {
    if prefs.seasonal_mode == "christmas" {
        prefs.seasonal_mode = "manual".into();
        if prefs.seasonal_theme_id.is_empty() {
            prefs.seasonal_theme_id = "christmas".into();
        }
    }
    prefs
}

fn validate(prefs: &Preferences) -> Result<(), String> {
    if !["stable", "beta"].contains(&prefs.update_channel.as_str()) {
        return Err("更新通道必须为稳定版或抢先版".into());
    }
    if !["auto", "manual", "off"].contains(&prefs.seasonal_mode.as_str())
        || (!prefs.seasonal_theme_id.is_empty() && !is_valid_holiday_id(&prefs.seasonal_theme_id))
        || prefs.seasonal_accepted_season.len() > 64
        || prefs.seasonal_dismissed_season.len() > 64
        || prefs.seasonal_last_version.len() > 64
    {
        return Err("节日主题设置格式不正确".into());
    }
    if !["tray", "quit"].contains(&prefs.close_action.as_str())
        || !prefs.zoom_factor.is_finite()
        || !(0.8..=1.5).contains(&prefs.zoom_factor)
        || !(5..=120).contains(&prefs.unload_after_minutes)
        || minute(&prefs.quiet_start).is_none()
        || minute(&prefs.quiet_end).is_none()
        || prefs.global_shortcut.len() > 80
        || ![
            "system",
            "chime",
            "dingdong",
            "droplet",
            "windbell",
            "marimba",
            "pulse",
            "soft",
            "starlight",
        ]
        .contains(&prefs.sound_name.as_str())
    {
        return Err("桌面设置格式不正确".into());
    }
    for (label, value) in [
        ("应用数据目录", prefs.data_directory.as_str()),
        ("日志目录", prefs.log_directory.as_str()),
        ("更新包目录", prefs.updates_directory.as_str()),
    ] {
        if !value.is_empty()
            && (!Path::new(value).is_absolute() || value.chars().any(char::is_control))
        {
            return Err(format!("{label}必须是完整的本机路径"));
        }
    }
    for value in [
        prefs.active_theme_pack.as_str(),
        prefs.active_palette_pack.as_str(),
        prefs.active_palette_id.as_str(),
        prefs.active_seasonal_pack.as_str(),
    ] {
        if value.len() > 100 || value.chars().any(char::is_control) {
            return Err("外观扩展包配置格式不正确".into());
        }
    }
    Ok(())
}
fn write_settings_files(data_dir: &Path, prefs: &Preferences) -> Result<(), String> {
    let encoded = serde_json::to_vec_pretty(prefs).map_err(|_| "设置无法编码")?;
    let temporary = data_dir.join("desktop-settings.tmp");
    fs::write(&temporary, &encoded)
        .and_then(|_| fs::rename(&temporary, data_dir.join("desktop-settings.json")))
        .map_err(|_| "桌面设置保存失败")?;
    // 若用户已迁移应用数据目录（如一键迁 D 盘）但尚未重启，同步原子写入新目录，避免后续修改重启后丢失。
    if !prefs.data_directory.is_empty() {
        let redirect_dir = PathBuf::from(prefs.data_directory.trim());
        if redirect_dir.is_absolute() && redirect_dir != data_dir {
            fs::create_dir_all(&redirect_dir).map_err(|_| "应用数据目录无法创建")?;
            let redirect_tmp = redirect_dir.join("desktop-settings.tmp");
            fs::write(&redirect_tmp, &encoded)
                .and_then(|_| fs::rename(&redirect_tmp, redirect_dir.join("desktop-settings.json")))
                .map_err(|_| "同步写入迁移后的应用数据设置失败")?;
        }
    }
    Ok(())
}

pub fn save(app: &tauri::AppHandle, prefs: Preferences) -> Result<(), String> {
    let prefs = normalize_seasonal_prefs(prefs);
    validate(&prefs)?;
    let old = preferences(app);
    if prefs.global_shortcut != old.global_shortcut && !prefs.global_shortcut.is_empty() {
        app.global_shortcut()
            .register(prefs.global_shortcut.as_str())
            .map_err(|_| "快捷键格式无效或已被占用")?;
    }
    let previous_startup = app.autolaunch().is_enabled().unwrap_or(old.open_at_login);
    let changed_startup = prefs.open_at_login != previous_startup;
    let result = (|| -> Result<(), String> {
        if changed_startup {
            (if prefs.open_at_login {
                app.autolaunch().enable()
            } else {
                app.autolaunch().disable()
            })
            .map_err(|_| "无法更新开机启动项")?;
        }
        let state = app.state::<DesktopState>();
        if !prefs.log_directory.is_empty() {
            fs::create_dir_all(&prefs.log_directory).map_err(|_| "日志目录无法创建")?;
        }
        if !prefs.updates_directory.is_empty() {
            fs::create_dir_all(&prefs.updates_directory).map_err(|_| "更新包目录无法创建")?;
        }
        write_settings_files(&state.data, &prefs)?;
        Ok(())
    })();
    if result.is_err() {
        if prefs.global_shortcut != old.global_shortcut && !prefs.global_shortcut.is_empty() {
            let _ = app
                .global_shortcut()
                .unregister(prefs.global_shortcut.as_str());
        }
        if changed_startup {
            let _ = if previous_startup {
                app.autolaunch().enable()
            } else {
                app.autolaunch().disable()
            };
        }
        return result;
    }
    if prefs.global_shortcut != old.global_shortcut && !old.global_shortcut.is_empty() {
        let _ = app
            .global_shortcut()
            .unregister(old.global_shortcut.as_str());
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_zoom(1.0);
    }
    let channel_changed = prefs.update_channel != old.update_channel;
    *app.state::<DesktopState>().prefs.recover_lock() = prefs;
    if channel_changed {
        crate::updater::invalidate(app);
    }
    *app.state::<DesktopState>().warning.recover_lock() = String::new();
    log(app, "桌面设置已保存");
    send(app, "preferences", snapshot(app));
    Ok(())
}

/// 原子更新外观扩展包相关的 4 个偏好字段并广播最新桌面设置快照。
pub fn update_theme_preferences(
    app: &tauri::AppHandle,
    active_theme_pack: String,
    active_palette_pack: String,
    active_palette_id: String,
    active_seasonal_pack: String,
) -> Result<Preferences, String> {
    let mut prefs = preferences(app);
    prefs.active_theme_pack = active_theme_pack;
    prefs.active_palette_pack = active_palette_pack;
    prefs.active_palette_id = active_palette_id;
    prefs.active_seasonal_pack = active_seasonal_pack;
    validate(&prefs)?;
    let state = app.state::<DesktopState>();
    write_settings_files(&state.data, &prefs)?;
    *state.prefs.recover_lock() = prefs.clone();
    send(app, "preferences", snapshot(app));
    Ok(prefs)
}
pub fn send(app: &tauri::AppHandle, action: &str, value: Value) {
    if let Some(window) = app.get_webview_window("main") {
        let detail = json!({ "action": action, "value": value });
        let _ = window.eval(format!(
            "window.dispatchEvent(new CustomEvent('yunduo:desktop', {{ detail: {detail} }}))"
        ));
    }
}
pub fn set_gateway_origin(app: &tauri::AppHandle, origin: String) {
    if let Some(state) = app.try_state::<DesktopState>() {
        *state.gateway_origin.recover_lock() = origin;
    }
}

pub fn gateway_origin(app: &tauri::AppHandle) -> Option<String> {
    let origin = app
        .try_state::<DesktopState>()?
        .gateway_origin
        .recover_lock()
        .clone();
    if origin.is_empty() {
        None
    } else {
        Some(origin)
    }
}

/// 插件市场使用固定窗口标识，所有入口复用同一个窗口，不唤起主工作台。
pub fn open_plugin_market(app: &tauri::AppHandle) -> Result<(), String> {
    open_plugin_market_with_target(app, None, None, false, None)
}

/// 打开插件市场并可选指定初始页签（"plugins" | "themes"）。
pub fn open_plugin_market_tab(app: &tauri::AppHandle, tab: Option<&str>) -> Result<(), String> {
    let clean_tab = tab.filter(|t| matches!(*t, "plugins" | "themes"));
    if let Some(raw) = tab {
        if !raw.is_empty() && clean_tab.is_none() {
            return Err("市场页签参数无效".into());
        }
    }
    open_plugin_market_with_target(app, None, None, false, clean_tab)
}

/// 打开插件市场并直接定位到「可更新」筛选视图（供系统更新通知点击调用）。
pub fn open_plugin_market_updates(
    app: &tauri::AppHandle,
    channel: Option<&str>,
) -> Result<(), String> {
    let clean_channel = channel.filter(|c| matches!(*c, "stable" | "beta"));
    open_plugin_market_with_target(app, None, clean_channel, true, Some("plugins"))
}

/// 通过深链等外部入口打开插件市场并定位到指定插件详情弹窗，不自动静默安装。
pub fn open_plugin_market_for_plugin(
    app: &tauri::AppHandle,
    plugin_id: &str,
    channel: Option<&str>,
) -> Result<(), String> {
    if !crate::plugin_package::valid_id(plugin_id) {
        return Err("插件编号无效".into());
    }
    let clean_channel = channel.filter(|c| matches!(*c, "stable" | "beta"));
    open_plugin_market_with_target(app, Some(plugin_id), clean_channel, false, Some("plugins"))
}

/// 恢复并临时置顶再取消，确保跨进程深链调起时窗口直接压过浏览器等前台窗口，且不永久霸占最前。
fn bring_window_to_front(window: &tauri::WebviewWindow) -> Result<(), String> {
    let _ = window.unminimize();
    let _ = window.set_always_on_top(true);
    window.show().map_err(|_| "无法显示插件市场")?;
    let focus_result = window.set_focus().map_err(|_| "无法聚焦插件市场".to_owned());
    let _ = window.set_always_on_top(false);
    let _ = window.request_user_attention(None);
    focus_result
}

fn market_window_title(tab: Option<&str>) -> &'static str {
    if tab == Some("themes") {
        "云舵 · 外观市场"
    } else {
        "云舵 · 插件市场"
    }
}

fn open_plugin_market_with_target(
    app: &tauri::AppHandle,
    plugin_id: Option<&str>,
    channel: Option<&str>,
    updates_view: bool,
    tab: Option<&str>,
) -> Result<(), String> {
    let state = app.state::<DesktopState>();
    let _guard = state.market_open.recover_lock();
    if let Some(id) = plugin_id {
        *state.pending_market_plugin.recover_lock() =
            Some(json!({ "id": id, "channel": channel.unwrap_or(""), "tab": tab.unwrap_or("plugins") }));
    } else if updates_view {
        *state.pending_market_plugin.recover_lock() =
            Some(json!({ "view": "updates", "channel": channel.unwrap_or(""), "tab": tab.unwrap_or("plugins") }));
    } else if let Some(t) = tab {
        *state.pending_market_plugin.recover_lock() = Some(json!({ "tab": t }));
    }
    if let Some(window) = app.get_webview_window("plugin-market") {
        let _ = window.eval(&crate::gateway::appearance_sync_script());
        if let Some(t) = tab {
            let _ = window.set_title(market_window_title(Some(t)));
            let payload = json!({ "tab": t });
            let _ = window.eval(format!(
                "window.dispatchEvent(new CustomEvent('yunduo:market-tab', {{ detail: {} }}))",
                payload
            ));
        }
        if let Some(id) = plugin_id {
            let payload = json!({ "id": id, "channel": channel.unwrap_or("") });
            let _ = window.eval(format!(
                "window.dispatchEvent(new CustomEvent('yunduo:open-plugin-detail', {{ detail: {} }}))",
                payload
            ));
        } else if updates_view {
            let payload = json!({ "channel": channel.unwrap_or("") });
            let _ = window.eval(format!(
                "window.dispatchEvent(new CustomEvent('yunduo:open-plugin-updates', {{ detail: {} }}))",
                payload
            ));
        }
        return bring_window_to_front(&window);
    }
    let origin = gateway_origin(app).ok_or("本机桌面服务尚未就绪")?;
    let allowed_origin = origin.clone();
    let mut entry = format!("{origin}/?desktopMarket=1");
    if let Ok(mut parsed) = url::Url::parse(&entry) {
        let mut modified = false;
        {
            let mut pairs = parsed.query_pairs_mut();
            if let Some(t) = tab {
                pairs.append_pair("tab", t);
                modified = true;
            }
            if let Some(id) = plugin_id {
                pairs.append_pair("plugin", id);
                modified = true;
            }
            if updates_view {
                pairs.append_pair("view", "updates");
                modified = true;
            }
            if let Some(ch) = channel {
                pairs.append_pair("channel", ch);
                modified = true;
            }
        }
        if modified {
            entry = parsed.into();
        }
    }
    let window = WebviewWindowBuilder::new(
        app,
        "plugin-market",
        WebviewUrl::External(entry.parse().map_err(|_| "插件市场地址无效")?),
    )
    .title(market_window_title(tab))
    .inner_size(1080.0, 760.0)
    .min_inner_size(760.0, 540.0)
    .center()
    .prevent_overflow()
    .decorations(false)
    .visible(false)
    .initialization_script(&crate::gateway::appearance_sync_script())
    .on_navigation(move |url| url.origin().ascii_serialization() == allowed_origin)
    .build()
    .map_err(|_| "无法创建插件市场窗口")?;
    let _ = window.set_zoom(1.0);
    bring_window_to_front(&window)
}

/// 统一构建主工作台窗口，供首次启动与取消更新后返回主界面复用。
pub fn create_main_window(
    app: &tauri::AppHandle,
    entry_url: &str,
    origin: &str,
    visible: bool,
) -> tauri::Result<tauri::WebviewWindow> {
    let allowed_origin = origin.to_owned();
    let requires_transparency = crate::themes::active_requires_transparency(app);
    let mut builder = WebviewWindowBuilder::new(
        app,
        "main",
        WebviewUrl::External(entry_url.parse().map_err(tauri::Error::InvalidUrl)?),
    )
    // 让 Windows 文件拖放交给页面处理，供单包、批量 JAR 和 ZIP 上传区接收文件。
    .disable_drag_drop_handler()
    .title("云舵")
    .inner_size(1280.0, 800.0)
    .min_inner_size(960.0, 600.0)
    .center()
    .prevent_overflow()
    .decorations(false)
    .visible(visible)
    .on_navigation(move |url| url.origin().ascii_serialization() == allowed_origin);
    // 默认关闭透明窗口以消除 Windows DWM 额外合成与四角三角；仅当已启用主题包显式声明需要透明时开启。
    if requires_transparency {
        builder = builder
            .transparent(true)
            .background_color(tauri::window::Color(0, 0, 0, 0));
        #[cfg(target_os = "macos")]
        {
            use tauri::window::{Effect, EffectState, EffectsBuilder};
            // macOS 26 使用系统透镜材质，旧系统回退到窗口后方的原生毛玻璃。
            builder = builder.effects(
                EffectsBuilder::new()
                    .effects([Effect::LiquidGlassClear, Effect::UnderWindowBackground])
                    .state(EffectState::Active)
                    .radius(32.0)
                    .build(),
            );
        }
    }
    // 按缩放后的可用区域设置初始窗口，避开任务栏并保留桌面边距。
    if let Some(monitor) = app.primary_monitor()? {
        let area = monitor.work_area();
        let scale = monitor.scale_factor();
        let available_width = area.size.width as f64 / scale;
        let available_height = area.size.height as f64 / scale;
        let width = (available_width * 0.9).min(1440.0).round();
        let height = (available_height * 0.9).min(900.0).round();
        builder = builder
            .inner_size(width, height)
            .min_inner_size(960.0_f64.min(width), 600.0_f64.min(height))
            .position(
                area.position.x as f64 / scale + (available_width - width) / 2.0,
                area.position.y as f64 / scale + (available_height - height) / 2.0,
            );
    }
    let window = builder.build()?;
    let _ = window.set_zoom(1.0);
    crate::themes::mark_transparency_applied(app, requires_transparency);
    Ok(window)
}

/// 进入独立更新窗口模式：先创建并聚焦更新窗口，再彻底关闭主窗口、托盘与插件窗口，释放占用资源。
pub fn open_updater_window(app: &tauri::AppHandle) -> Result<(), String> {
    let origin = gateway_origin(app).ok_or_else(|| "桌面网关尚未就绪".to_owned())?;
    let updater = if let Some(existing) = app.get_webview_window("updater") {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        existing
    } else {
        let allowed_origin = origin.clone();
        let url = format!("{origin}/?desktopUpdater=1")
            .parse()
            .map_err(|_| "更新窗口地址无效".to_owned())?;
        let window = WebviewWindowBuilder::new(app, "updater", WebviewUrl::External(url))
            .title("云舵更新")
            .inner_size(460.0, 320.0)
            .resizable(false)
            .maximizable(false)
            .center()
            .decorations(false)
            .skip_taskbar(false)
            .visible(true)
            .initialization_script(&crate::gateway::appearance_sync_script())
            .on_navigation(move |nav| nav.origin().ascii_serialization() == allowed_origin)
            .build()
            .map_err(|err| format!("无法打开独立更新窗口：{err}"))?;
        let _ = window.show();
        let _ = window.set_focus();
        window
    };

    // 确保更新窗口已存在后再销毁其余窗口，防止瞬时无窗口导致进程提前退出。
    for (label, win) in app.webview_windows() {
        if label != "updater" {
            let _ = win.destroy();
        }
    }
    let _ = updater.set_focus();
    Ok(())
}

/// 退出独立更新窗口并重建主工作台窗口（用于下载失败或用户取消更新时返回）。
pub fn restore_main_window(app: &tauri::AppHandle) -> Result<(), String> {
    let origin = gateway_origin(app).ok_or_else(|| "桌面网关尚未就绪".to_owned())?;
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.unminimize();
        let _ = main_win.show();
        let _ = main_win.set_focus();
    } else {
        let main_win = create_main_window(app, &format!("{origin}/"), &origin, true)
            .map_err(|err| format!("无法重新打开主窗口：{err}"))?;
        let _ = main_win.show();
        let _ = main_win.set_focus();
    }
    if let Some(updater) = app.get_webview_window("updater") {
        let _ = updater.destroy();
    }
    Ok(())
}

/// 同步更新独立更新窗口在 Windows 任务栏上的进度条。
pub fn set_updater_taskbar_progress(
    app: &tauri::AppHandle,
    status: ProgressBarStatus,
    progress: Option<u64>,
) {
    let Some(window) = app.get_webview_window("updater") else {
        return;
    };
    let _ = window.set_progress_bar(ProgressBarState {
        status: Some(status),
        progress,
    });
}

pub fn show(app: &tauri::AppHandle) {
    // 正在执行独立窗口更新时，托盘/快捷键/单实例唤起均聚焦到更新窗口，避免重新拉起主窗口。
    if let Some(updater) = app.get_webview_window("updater") {
        let _ = updater.unminimize();
        let _ = updater.show();
        let _ = updater.set_focus();
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = window.request_user_attention(None);
    }
    acknowledge(app);
    send(app, "resume", Value::Null);
}
pub fn acknowledge(app: &tauri::AppHandle) {
    if let Some(tray) = app.tray_by_id("yunduo") {
        if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/icon.png")) {
            let _ = tray.set_icon(Some(icon));
        }
    }
    if let Some(state) = app.try_state::<DesktopState>() {
        let mut blink = state.blink_state.recover_lock();
        blink.0 = false;
        blink.1 = blink.1.wrapping_add(1);
    }
}
pub fn install_tray(app: &tauri::AppHandle, origin: String) -> tauri::Result<()> {
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/icon.png"))?;
    let builder = TrayIconBuilder::with_id("yunduo")
        .icon(icon)
        .tooltip("云舵 · 部署与运维工作台")
        .show_menu_on_left_click(false);
    #[cfg(target_os = "linux")]
    let builder = {
        use tauri::menu::{Menu, MenuItem};
        let open = MenuItem::with_id(app, "open", "打开云舵", true, None::<&str>)?;
        let settings = MenuItem::with_id(app, "settings", "桌面设置", true, None::<&str>)?;
        let market = MenuItem::with_id(app, "plugin-market", "插件市场", true, None::<&str>)?;
        let quit = MenuItem::with_id(app, "quit", "退出云舵", true, None::<&str>)?;
        builder
            .menu(&Menu::with_items(app, &[&open, &market, &settings, &quit])?)
            .on_menu_event(|app, event| {
                let _ = action(app, event.id.as_ref(), Value::Null);
            })
    };
    builder
        .on_tray_icon_event(move |tray, event| {
            let app = tray.app_handle();
            match event {
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } => show(app),
                TrayIconEvent::Click {
                    button: MouseButton::Right,
                    button_state: MouseButtonState::Up,
                    position,
                    ..
                } => {
                    if let Err(error) = open_tray(app, &origin, position) {
                        log(app, &format!("托盘菜单打开失败：{error}"));
                        show(app);
                    }
                }
                _ => {}
            }
        })
        .build(app)?;
    Ok(())
}
fn open_tray(
    app: &tauri::AppHandle,
    origin: &str,
    position: PhysicalPosition<f64>,
) -> tauri::Result<()> {
    // 独立更新窗口存活期间不弹出托盘菜单，直接聚焦更新窗口。
    if let Some(updater) = app.get_webview_window("updater") {
        let _ = updater.unminimize();
        let _ = updater.show();
        let _ = updater.set_focus();
        return Ok(());
    }
    if let Some(state) = app.try_state::<DesktopState>() {
        state
            .tray_generation
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
    let panel = if let Some(window) = app.get_webview_window("tray") {
        window
    } else {
        WebviewWindowBuilder::new(
            app,
            "tray",
            WebviewUrl::External(
                format!("{origin}/?desktopTray=1")
                    .parse()
                    .map_err(tauri::Error::InvalidUrl)?,
            ),
        )
        .title("云舵托盘菜单")
        .inner_size(320.0, 560.0)
        .decorations(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible(false)
        .on_navigation({
            let origin = origin.to_owned();
            move |url| url.origin().ascii_serialization() == origin
        })
        .build()?
    };
    let scale = panel.scale_factor()?;
    let size = panel.outer_size()?;
    let mut x = position.x as i32 - size.width as i32;
    let mut y = position.y as i32 - size.height as i32;
    if let Some(monitor) = app.monitor_from_point(position.x, position.y)? {
        let area = monitor.work_area();
        let margin = (8.0 * scale) as i32;
        x = x.max(area.position.x + margin).min(
            (area.position.x + area.size.width as i32 - size.width as i32 - margin)
                .max(area.position.x),
        );
        y = y.max(area.position.y + margin).min(
            (area.position.y + area.size.height as i32 - size.height as i32 - margin)
                .max(area.position.y),
        );
    }
    panel.set_position(PhysicalPosition::new(x, y))?;
    let _ = panel.eval("window.dispatchEvent(new Event('yunduo:tray-refresh'))");
    panel.show()?;
    panel.set_focus()
}
pub fn close_to_tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    if preferences(app).close_action == "quit" {
        app.exit(0);
        return Ok(());
    }
    if let Some(window) = app.get_webview_window("main") {
        window.hide()?;
    }
    suspend_background(app);
    Ok(())
}

/// 托盘菜单失焦隐藏后延迟销毁其独立 WebView 窗口，避免右键一次后长期常驻第二套 SPA 渲染进程与 GPU 表面。
pub fn schedule_tray_cleanup(app: &tauri::AppHandle) {
    let generation = app
        .try_state::<DesktopState>()
        .map(|s| {
            s.tray_generation
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
                + 1
        })
        .unwrap_or(0);
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(20)).await;
        let current = handle
            .try_state::<DesktopState>()
            .map(|s| s.tray_generation.load(std::sync::atomic::Ordering::SeqCst))
            .unwrap_or(0);
        if current != generation {
            return;
        }
        if let Some(window) = handle.get_webview_window("tray") {
            if !window.is_visible().unwrap_or(false) {
                let _ = window.destroy();
            }
        }
    });
}

/// 窗口缩小到后台或托盘时自动释放资源：通知前端卸载业务视图、销毁已隐藏的托盘 WebView 并裁剪本机进程工作集内存，
/// 同时保留后台通知、托盘、常驻插件与自动更新能力。
pub fn suspend_background(app: &tauri::AppHandle) {
    // 即使用户保留工作区，也要停止不可见页面的展示刷新；通知和常驻插件继续运行。
    send(app, "background-suspend", Value::Null);
    if !preferences(app).suspend_in_background {
        return;
    }
    if let Some(tray) = app.get_webview_window("tray") {
        if !tray.is_visible().unwrap_or(false) {
            let _ = tray.destroy();
        }
    }
    trim_process_working_set();
}

pub fn trim_process_working_set() {
    #[cfg(target_os = "windows")]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetCurrentProcess() -> *mut std::ffi::c_void;
            fn SetProcessWorkingSetSize(
                process: *mut std::ffi::c_void,
                min_size: usize,
                max_size: usize,
            ) -> i32;
        }
        unsafe {
            let _ = SetProcessWorkingSetSize(GetCurrentProcess(), usize::MAX, usize::MAX);
        }
    }
}

pub fn updates_dir(app: &tauri::AppHandle) -> PathBuf {
    folder(app, "updates").unwrap_or_else(|_| app.state::<DesktopState>().data.join("updates"))
}

fn folder(app: &tauri::AppHandle, name: &str) -> Result<PathBuf, String> {
    let state = app.state::<DesktopState>();
    let prefs = preferences(app);
    let path = match name {
        "data" if !prefs.data_directory.is_empty() => PathBuf::from(prefs.data_directory),
        "data" => state.data.clone(),
        "logs" if !prefs.log_directory.is_empty() => PathBuf::from(prefs.log_directory),
        "logs" => state.data.join("logs"),
        "updates" if !prefs.updates_directory.is_empty() => PathBuf::from(prefs.updates_directory),
        "updates" => state.data.join("updates"),
        _ => return Err("未知本机目录".into()),
    };
    fs::create_dir_all(&path).map_err(|_| "无法创建本机目录")?;
    Ok(path)
}
fn open_path(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let mut command = Command::new("explorer.exe");
    #[cfg(target_os = "macos")]
    let mut command = Command::new("open");
    #[cfg(target_os = "linux")]
    let mut command = Command::new("xdg-open");
    command
        .arg(path)
        .spawn()
        .map(|_| ())
        .map_err(|_| "系统无法打开目录".into())
}
fn open_external_url(raw: &str) -> Result<(), String> {
    let url = raw.trim();
    if url.is_empty()
        || url.len() > 2048
        || !(url.starts_with("https://") || url.starts_with("http://"))
        || url.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("仅支持打开合法的 http/https 外部链接".into());
    }
    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use std::ptr;

        // Windows 下使用 ShellExecuteW 直接交给系统默认浏览器，避免 explorer.exe 解析带 & 等查询参数的 URL 时退化为打开「文档」目录。
        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: *mut std::ffi::c_void,
                operation: *const u16,
                file: *const u16,
                parameters: *const u16,
                directory: *const u16,
                show_cmd: i32,
            ) -> isize;
        }
        let op: Vec<u16> = OsStr::new("open").encode_wide().chain(Some(0)).collect();
        let target: Vec<u16> = OsStr::new(url).encode_wide().chain(Some(0)).collect();
        let result = unsafe {
            ShellExecuteW(
                ptr::null_mut(),
                op.as_ptr(),
                target.as_ptr(),
                ptr::null(),
                ptr::null(),
                1, // SW_SHOWNORMAL
            )
        };
        if result <= 32 {
            return Err("系统无法打开外部浏览器".into());
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        #[cfg(target_os = "macos")]
        let mut command = Command::new("open");
        #[cfg(target_os = "linux")]
        let mut command = Command::new("xdg-open");
        command
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|_| "系统无法打开外部浏览器".into())
    }
}
fn is_owned_log_file(name: &str) -> bool {
    name.ends_with(".log") && (name.starts_with("yunduo-") || name.starts_with("desktop-"))
}

fn is_cache_segment(segment: &str) -> bool {
    let lower = segment.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "cache"
            | "code cache"
            | "gpucache"
            | "shadercache"
            | "grshadercache"
            | "graphitedawncache"
            | "ebwebview"
    ) || lower.contains("dawncache")
        || lower.ends_with("cache")
}

fn is_session_segment(segment: &str) -> bool {
    let lower = segment.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "local storage"
            | "session storage"
            | "indexeddb"
            | "service worker"
            | "network"
            | "cookies"
            | "webstorage"
            | "databases"
    )
}

fn storage_usage(app: &tauri::AppHandle) -> Value {
    let user_data = folder(app, "data").unwrap_or_default();
    let logs_dir = folder(app, "logs").unwrap_or_default();
    let updates_dir = folder(app, "updates").unwrap_or_default();

    let mut logs_bytes: u64 = 0;
    let mut cache_bytes: u64 = 0;
    let mut session_bytes: u64 = 0;
    let mut updates_bytes: u64 = 0;
    let mut other_bytes: u64 = 0;
    let mut folder_data: u64 = 0;
    let mut folder_logs: u64 = 0;
    let mut folder_updates: u64 = 0;
    let mut incomplete = false;
    let mut walked = HashSet::<PathBuf>::new();

    fn walk(
        dir: &Path,
        user_data: &Path,
        logs_dir: &Path,
        updates_dir: &Path,
        walked: &mut HashSet<PathBuf>,
        logs_bytes: &mut u64,
        cache_bytes: &mut u64,
        session_bytes: &mut u64,
        updates_bytes: &mut u64,
        other_bytes: &mut u64,
        folder_data: &mut u64,
        folder_logs: &mut u64,
        folder_updates: &mut u64,
        incomplete: &mut bool,
    ) {
        let canonical = dir.to_path_buf();
        if !walked.insert(canonical) {
            return;
        }
        let entries = match fs::read_dir(dir) {
            Ok(items) => items,
            Err(error) => {
                if error.kind() != std::io::ErrorKind::NotFound {
                    *incomplete = true;
                }
                return;
            }
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else {
                *incomplete = true;
                continue;
            };
            if kind.is_symlink() {
                *incomplete = true;
                continue;
            }
            let in_data = path.starts_with(user_data);
            let in_logs = path.starts_with(logs_dir);
            let in_updates = path.starts_with(updates_dir);
            let file_name = entry.file_name().to_string_lossy().into_owned();
            if !in_data
                && in_logs
                && !in_updates
                && (!kind.is_file() || !is_owned_log_file(&file_name))
            {
                continue;
            }
            if kind.is_dir() {
                walk(
                    &path,
                    user_data,
                    logs_dir,
                    updates_dir,
                    walked,
                    logs_bytes,
                    cache_bytes,
                    session_bytes,
                    updates_bytes,
                    other_bytes,
                    folder_data,
                    folder_logs,
                    folder_updates,
                    incomplete,
                );
                continue;
            }
            if !kind.is_file() {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(&path) else {
                *incomplete = true;
                continue;
            };
            if !meta.is_file() || meta.file_type().is_symlink() {
                *incomplete = true;
                continue;
            }
            let size = meta.len();
            if in_logs && is_owned_log_file(&file_name) {
                *logs_bytes += size;
                *folder_logs += size;
            } else if in_updates {
                *updates_bytes += size;
                *folder_updates += size;
            } else if let Ok(rel) = path.strip_prefix(user_data) {
                let mut hit_cache = false;
                let mut hit_session = false;
                for component in rel.components() {
                    let seg = component.as_os_str().to_string_lossy();
                    if is_cache_segment(&seg) {
                        hit_cache = true;
                    } else if is_session_segment(&seg) {
                        hit_session = true;
                    }
                }
                if hit_cache {
                    *cache_bytes += size;
                } else if hit_session {
                    *session_bytes += size;
                } else {
                    *other_bytes += size;
                }
            } else {
                *other_bytes += size;
            }
            if in_data {
                *folder_data += size;
            }
        }
    }

    let roots = [user_data.clone(), logs_dir.clone(), updates_dir.clone()];
    for root in &roots {
        if roots
            .iter()
            .any(|other| other != root && root.starts_with(other))
        {
            continue;
        }
        walk(
            root,
            &user_data,
            &logs_dir,
            &updates_dir,
            &mut walked,
            &mut logs_bytes,
            &mut cache_bytes,
            &mut session_bytes,
            &mut updates_bytes,
            &mut other_bytes,
            &mut folder_data,
            &mut folder_logs,
            &mut folder_updates,
            &mut incomplete,
        );
    }

    let total = logs_bytes + cache_bytes + session_bytes + updates_bytes + other_bytes;
    let categories = vec![
        json!({ "id": "logs", "name": "运行日志", "bytes": logs_bytes }),
        json!({ "id": "cache", "name": "网页缓存", "bytes": cache_bytes }),
        json!({ "id": "session", "name": "站点与会话数据", "bytes": session_bytes }),
        json!({ "id": "updates", "name": "更新安装包", "bytes": updates_bytes }),
        json!({ "id": "other", "name": "配置与其他", "bytes": other_bytes }),
    ];
    let folders = vec![
        json!({ "name": "data", "path": user_data.to_string_lossy(), "bytes": folder_data }),
        json!({ "name": "logs", "path": logs_dir.to_string_lossy(), "bytes": folder_logs }),
        json!({ "name": "updates", "path": updates_dir.to_string_lossy(), "bytes": folder_updates }),
    ];
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    json!({
        "total": total,
        "categories": categories,
        "incomplete": incomplete,
        "at": at,
        "userData": user_data.to_string_lossy(),
        "logs": logs_dir.to_string_lossy(),
        "updates": updates_dir.to_string_lossy(),
        "folderBytes": { "data": folder_data, "logs": folder_logs, "updates": folder_updates },
        "folders": folders
    })
}

fn copy_dir_recursive(src: &Path, dst: &Path, migrated: &mut u64, retained: &mut u64) {
    let _ = fs::create_dir_all(dst);
    let Ok(entries) = fs::read_dir(src) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            *retained += 1;
            continue;
        };
        if kind.is_symlink() {
            continue;
        }
        let target = dst.join(entry.file_name());
        if kind.is_dir() {
            // 跳过正在运行中的 WebView 锁定缓存目录，避免复制失败阻塞迁移。
            let lower = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if lower == "ebwebview" {
                continue;
            }
            copy_dir_recursive(&path, &target, migrated, retained);
        } else if kind.is_file() {
            if fs::copy(&path, &target).is_ok() {
                *migrated += 1;
            } else {
                *retained += 1;
            }
        }
    }
}

fn pick_file(title: &str, kind: &str) -> Result<Option<String>, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let filter = match kind {
            "site" => "前端压缩包 (*.zip)|*.zip",
            "jar" => "JAR 安装包 (*.jar)|*.jar",
            "opsp" => "云舵插件包 (*.opsp)|*.opsp",
            _ => "安装包 (*.zip;*.jar)|*.zip;*.jar",
        };
        // 通过环境变量传入标题与筛选器，彻底避免引号（含 PowerShell 5.1 弯引号）命令注入。
        let script = "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;\
try{Add-Type -MemberDefinition '[DllImport(\"user32.dll\")]public static extern bool SetProcessDpiAwarenessContext(System.IntPtr v);[DllImport(\"user32.dll\")]public static extern bool SetProcessDPIAware();' -Name 'DpiHelper' -Namespace 'Win32' -ErrorAction SilentlyContinue;if(-not [Win32.DpiHelper]::SetProcessDpiAwarenessContext([System.IntPtr](-4))){[void][Win32.DpiHelper]::SetProcessDPIAware()}}catch{};\
Add-Type -AssemblyName System.Windows.Forms;\
[System.Windows.Forms.Application]::EnableVisualStyles();\
$d=New-Object System.Windows.Forms.OpenFileDialog;\
$d.Title=$env:YUNDUO_PICK_TITLE;\
$d.Filter=$env:YUNDUO_PICK_FILTER;\
$d.CheckFileExists=$true;\
$d.Multiselect=$false;\
$owner=New-Object System.Windows.Forms.Form;\
$owner.TopMost=$true;\
if($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK){[Console]::Write($d.FileName)};\
$owner.Dispose();$d.Dispose()";
        let output = Command::new("powershell.exe")
            .args(["-NoProfile", "-STA", "-Command", script])
            .env("YUNDUO_PICK_TITLE", title)
            .env("YUNDUO_PICK_FILTER", filter)
            .creation_flags(0x08000000)
            .output()
            .map_err(|_| "无法打开系统文件选择窗口")?;
        if !output.status.success() {
            return Err("文件选择已取消或失败".into());
        }
        let chosen = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        Ok(if chosen.is_empty() { None } else { Some(chosen) })
    }
    #[cfg(target_os = "macos")]
    {
        let type_filter = match kind {
            "site" => " of type {\"zip\"}",
            "jar" => " of type {\"jar\"}",
            "opsp" => " of type {\"opsp\"}",
            _ => " of type {\"zip\", \"jar\"}",
        };
        let output = Command::new("osascript")
            .args([
                "-e",
                "on run argv",
                "-e",
                &format!("POSIX path of (choose file with prompt (item 1 of argv){type_filter})"),
                "-e",
                "end run",
                "--",
                title,
            ])
            .output()
            .map_err(|_| "无法打开文件选择窗口")?;
        if !output.status.success() {
            return Ok(None);
        }
        let chosen = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        Ok(if chosen.is_empty() { None } else { Some(chosen) })
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (title, kind);
        Err("当前系统暂不支持原生文件选择器".into())
    }
}

fn pick_directory(title: &str, initial: &str) -> Result<Option<String>, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // 通过环境变量传入标题与初始路径，彻底避免引号（含 PowerShell 5.1 弯引号）命令注入。
        let script = "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;\
Add-Type -AssemblyName System.Windows.Forms;\
$d=New-Object System.Windows.Forms.FolderBrowserDialog;\
$d.Description=$env:YUNDUO_PICK_TITLE;\
$d.ShowNewFolderButton=$true;\
if($env:YUNDUO_PICK_INITIAL -and (Test-Path -LiteralPath $env:YUNDUO_PICK_INITIAL)){$d.SelectedPath=$env:YUNDUO_PICK_INITIAL};\
$owner=New-Object System.Windows.Forms.Form;\
$owner.TopMost=$true;\
if($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK){[Console]::Write($d.SelectedPath)};\
$owner.Dispose();$d.Dispose()";
        let output = Command::new("powershell.exe")
            .args(["-NoProfile", "-STA", "-Command", script])
            .env("YUNDUO_PICK_TITLE", title)
            .env("YUNDUO_PICK_INITIAL", initial)
            .creation_flags(0x08000000)
            .output()
            .map_err(|_| "无法打开系统目录选择窗口")?;
        if !output.status.success() {
            return Err("目录选择已取消或失败".into());
        }
        let chosen = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        if chosen.is_empty() {
            Ok(None)
        } else {
            Ok(Some(chosen))
        }
    }
    #[cfg(target_os = "macos")]
    {
        let _ = initial;
        let output = Command::new("osascript")
            .args([
                "-e",
                "on run argv",
                "-e",
                "POSIX path of (choose folder with prompt (item 1 of argv))",
                "-e",
                "end run",
                "--",
                title,
            ])
            .output()
            .map_err(|_| "无法打开目录选择窗口")?;
        if !output.status.success() {
            return Ok(None);
        }
        let chosen = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        Ok(if chosen.is_empty() { None } else { Some(chosen) })
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (title, initial);
        Err("当前系统暂不支持原生目录选择器".into())
    }
}

pub fn clean_old_updates(app: &tauri::AppHandle) -> Result<Value, String> {
    let dir = folder(app, "updates")?;
    let mut removed: u64 = 0;
    let mut freed: u64 = 0;
    let mut installers: Vec<(PathBuf, u64, std::time::SystemTime)> = Vec::new();
    // 仅遍历旧版缓存根目录及两个固定通道目录，不跟随软链接。
    for directory in [dir.clone(), dir.join("stable"), dir.join("beta")] {
        if fs::symlink_metadata(&directory)
            .map(|m| m.file_type().is_symlink())
            .unwrap_or(true)
        {
            continue;
        }
        let Ok(entries) = fs::read_dir(&directory) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if !meta.is_file() || meta.file_type().is_symlink() {
                continue;
            }
            let ext = path
                .extension()
                .and_then(|s| s.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if ext == "tmp" {
                let len = meta.len();
                if fs::remove_file(&path).is_ok() {
                    removed += 1;
                    freed += len;
                }
            } else if matches!(ext.as_str(), "exe" | "dmg" | "zip" | "msi") {
                installers.push((
                    path,
                    meta.len(),
                    meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH),
                ));
            }
        }
    }
    // 清理低于或等于当前运行版本的旧安装包，仅保留尚未安装的更新版安装包。
    let current = app.package_info().version.to_string();
    installers.sort_by(|a, b| b.2.cmp(&a.2));
    for (path, len, _) in installers {
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        let is_newer = extract_version_from_name(name)
            .map(|ver| compare_semver_simple(&ver, &current) > 0)
            .unwrap_or(false);
        if !is_newer && fs::remove_file(&path).is_ok() {
            removed += 1;
            freed += len;
        }
    }
    Ok(json!({ "removed": removed, "freed": freed }))
}

fn extract_version_from_name(name: &str) -> Option<String> {
    let stem = match Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("exe" | "dmg" | "zip" | "msi" | "appimage" | "deb" | "tmp") => Path::new(name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(name),
        _ => name,
    };
    let bytes = stem.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if !bytes[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        // 允许可选的单个 'v'/'V' 前缀，但拒绝嵌在字母数字串（如 x64 / sha256）中的数字段。
        let prev_ok = i == 0
            || !bytes[i - 1].is_ascii_alphanumeric()
            || (matches!(bytes[i - 1], b'v' | b'V')
                && (i == 1 || !bytes[i - 2].is_ascii_alphanumeric()));
        if !prev_ok {
            while i < bytes.len() && bytes[i].is_ascii_alphanumeric() {
                i += 1;
            }
            continue;
        }
        let start = i;
        let mut segs = 0usize;
        let mut end = i;
        while segs < 4 {
            let d_start = end;
            while end < bytes.len() && bytes[end].is_ascii_digit() {
                end += 1;
            }
            if end == d_start {
                break;
            }
            segs += 1;
            if end < bytes.len() && bytes[end] == b'.' && segs < 4 {
                let next = end + 1;
                if next < bytes.len() && bytes[next].is_ascii_digit() {
                    end = next;
                    continue;
                }
            }
            break;
        }
        if (segs == 3 || segs == 4) && (end == bytes.len() || !bytes[end].is_ascii_alphanumeric()) {
            let mut ver_end = end;
            if end < bytes.len() && bytes[end] == b'-' {
                let pre_start = end + 1;
                let mut pre_end = pre_start;
                while pre_end < bytes.len()
                    && (bytes[pre_end].is_ascii_alphanumeric()
                        || bytes[pre_end] == b'.'
                        || bytes[pre_end] == b'-')
                {
                    pre_end += 1;
                }
                if pre_end > pre_start {
                    let mut kept: Vec<&str> = Vec::new();
                    for part in stem[pre_start..pre_end].split('-') {
                        let lower = part.to_ascii_lowercase();
                        if part.is_empty()
                            || matches!(
                                lower.as_str(),
                                "x64"
                                    | "x86"
                                    | "amd64"
                                    | "arm64"
                                    | "aarch64"
                                    | "universal"
                                    | "win"
                                    | "win32"
                                    | "windows"
                                    | "macos"
                                    | "darwin"
                                    | "linux"
                                    | "setup"
                                    | "installer"
                                    | "portable"
                                    | "zh"
                                    | "en"
                            )
                        {
                            break;
                        }
                        kept.push(part);
                    }
                    if !kept.is_empty() {
                        let first_tok = kept[0]
                            .split('.')
                            .next()
                            .unwrap_or("")
                            .to_ascii_lowercase();
                        let looks_prerelease = first_tok.chars().all(|c| c.is_ascii_digit())
                            || matches!(
                                first_tok.as_str(),
                                "alpha"
                                    | "beta"
                                    | "rc"
                                    | "pre"
                                    | "preview"
                                    | "nightly"
                                    | "canary"
                                    | "dev"
                                    | "snapshot"
                                    | "test"
                            )
                            || first_tok.starts_with("alpha")
                            || first_tok.starts_with("beta")
                            || first_tok.starts_with("rc");
                        if looks_prerelease {
                            let kept_len: usize =
                                kept.iter().map(|s| s.len()).sum::<usize>() + kept.len() - 1;
                            ver_end = pre_start + kept_len;
                        }
                    }
                }
            }
            return Some(stem[start..ver_end].to_owned());
        }
        i = end.max(start + 1);
    }
    None
}

fn compare_semver_simple(a: &str, b: &str) -> i32 {
    fn split(v: &str) -> (Vec<u64>, Option<&str>) {
        let no_build = v.trim().trim_start_matches(['v', 'V']).split('+').next().unwrap_or("");
        let (core, pre) = match no_build.split_once('-') {
            Some((c, p)) if !p.is_empty() => (c, Some(p)),
            Some((c, _)) => (c, None),
            None => (no_build, None),
        };
        let nums = core
            .split('.')
            .map(|s| s.parse::<u64>().unwrap_or(0))
            .collect();
        (nums, pre)
    }
    let (ca, pa) = split(a);
    let (cb, pb) = split(b);
    let max_len = ca.len().max(cb.len());
    for idx in 0..max_len {
        let na = ca.get(idx).copied().unwrap_or(0);
        let nb = cb.get(idx).copied().unwrap_or(0);
        if na < nb {
            return -1;
        }
        if na > nb {
            return 1;
        }
    }
    match (pa, pb) {
        (None, None) => 0,
        (Some(_), None) => -1,
        (None, Some(_)) => 1,
        (Some(sa), Some(sb)) => {
            let mut ia = sa.split('.');
            let mut ib = sb.split('.');
            loop {
                match (ia.next(), ib.next()) {
                    (None, None) => return 0,
                    (None, Some(_)) => return -1,
                    (Some(_), None) => return 1,
                    (Some(ta), Some(tb)) => {
                        if ta == tb {
                            continue;
                        }
                        let a_num = !ta.is_empty() && ta.bytes().all(|c| c.is_ascii_digit());
                        let b_num = !tb.is_empty() && tb.bytes().all(|c| c.is_ascii_digit());
                        let ord = match (a_num, b_num) {
                            (true, true) => match (ta.parse::<u64>(), tb.parse::<u64>()) {
                                (Ok(xa), Ok(xb)) => xa.cmp(&xb),
                                _ => ta.trim_start_matches('0').len()
                                    .cmp(&tb.trim_start_matches('0').len())
                                    .then_with(|| ta.cmp(tb)),
                            },
                            (true, false) => std::cmp::Ordering::Less,
                            (false, true) => std::cmp::Ordering::Greater,
                            (false, false) => ta.cmp(tb),
                        };
                        if ord != std::cmp::Ordering::Equal {
                            return if ord == std::cmp::Ordering::Less { -1 } else { 1 };
                        }
                    }
                }
            }
        }
    }
}

fn migrate_folder(
    app: &tauri::AppHandle,
    kind: &str,
    target: &str,
    migrate: bool,
) -> Result<Value, String> {
    let target = target.trim();
    if kind == "logs" {
        return migrate_logs(app, target, migrate);
    }
    if target.is_empty() || !Path::new(target).is_absolute() || target.chars().any(char::is_control) {
        return Err("请选择有效的目标目录".into());
    }
    let old_dir = folder(app, kind)?;
    let new_dir = PathBuf::from(target);
    fs::create_dir_all(&new_dir).map_err(|_| "目标目录无法创建，请检查磁盘权限")?;
    let mut migrated: u64 = 0;
    let mut retained: u64 = 0;

    if kind == "updates" {
        if migrate && old_dir != new_dir {
            if let Ok(entries) = fs::read_dir(&old_dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    let Ok(ft) = entry.file_type() else { continue };
                    if !ft.is_file() || ft.is_symlink() {
                        continue;
                    }
                    let dest = new_dir.join(entry.file_name());
                    if fs::copy(&path, &dest).is_ok() {
                        migrated += 1;
                        if fs::remove_file(&path).is_err() {
                            retained += 1;
                        }
                    }
                }
            }
        }
        let mut prefs = preferences(app);
        prefs.updates_directory = new_dir.to_string_lossy().into_owned();
        save(app, prefs)?;
        return Ok(json!({
            "kind": "updates",
            "directory": new_dir.to_string_lossy(),
            "migrated": migrated,
            "retained": retained,
            "restartRecommended": false
        }));
    }

    if kind == "data" {
        if new_dir.starts_with(&old_dir) && new_dir != old_dir {
            return Err("目标目录不能位于当前应用数据目录内部".into());
        }
        if migrate && old_dir != new_dir {
            copy_dir_recursive(&old_dir, &new_dir, &mut migrated, &mut retained);
        }
        let state = app.state::<DesktopState>();
        let mut prefs = preferences(app);
        prefs.data_directory = new_dir.to_string_lossy().into_owned();
        let encoded_prefs = serde_json::to_vec_pretty(&prefs).map_err(|_| "设置无法编码")?;
        // 先原子写入新目录设置文件，再切换重定向指针，避免半途失败指向空配置目录。
        let new_settings_tmp = new_dir.join("desktop-settings.tmp");
        fs::write(&new_settings_tmp, &encoded_prefs)
            .and_then(|_| fs::rename(&new_settings_tmp, new_dir.join("desktop-settings.json")))
            .map_err(|_| "新应用数据目录写入设置失败")?;
        let redirect_path = state.base_data.join("storage-redirect.json");
        let redirect_tmp = state.base_data.join("storage-redirect.tmp");
        let redirect_body = json!({ "dataDirectory": new_dir.to_string_lossy() });
        fs::write(
            &redirect_tmp,
            serde_json::to_vec_pretty(&redirect_body).map_err(|_| "保存目录指针失败")?,
        )
        .and_then(|_| fs::rename(&redirect_tmp, &redirect_path))
        .map_err(|_| "保存应用数据目录重定向失败")?;
        crate::plugin_host::set_protected_roots(vec![
            state.base_data.clone(),
            state.data.clone(),
            new_dir.clone(),
        ]);
        save(app, prefs)?;
        return Ok(json!({
            "kind": "data",
            "directory": new_dir.to_string_lossy(),
            "migrated": migrated,
            "retained": retained,
            "restartRecommended": true
        }));
    }

    Err("不支持迁移该目录类型".into())
}

fn migrate_all_to_d_drive(app: &tauri::AppHandle) -> Result<Value, String> {
    let drive_root = Path::new("D:\\");
    if !drive_root.exists() {
        return Err("未检测到 D 盘，请使用各目录右侧的“迁移”手动选择目标位置".into());
    }
    let base = drive_root.join("YunDuoData");
    let data_target = base.join("data");
    let logs_target = base.join("logs");
    let updates_target = base.join("updates");
    let r_data = migrate_folder(app, "data", &data_target.to_string_lossy(), true)?;
    let r_logs = migrate_folder(app, "logs", &logs_target.to_string_lossy(), true)?;
    let r_updates = migrate_folder(app, "updates", &updates_target.to_string_lossy(), true)?;
    let migrated = r_data["migrated"].as_u64().unwrap_or(0)
        + r_logs["migrated"].as_u64().unwrap_or(0)
        + r_updates["migrated"].as_u64().unwrap_or(0);
    Ok(json!({
        "base": base.to_string_lossy(),
        "migrated": migrated,
        "restartRecommended": true,
        "message": format!("已将应用数据、日志和更新包全部迁移至 {}（共迁移 {} 个文件），重启客户端后完全生效。", base.display(), migrated)
    }))
}

fn migrate_logs(app: &tauri::AppHandle, target: &str, migrate: bool) -> Result<Value, String> {
    let target = target.trim();
    let old_dir = folder(app, "logs")?;
    let mut prefs = preferences(app);
    prefs.log_directory = target.to_owned();
    save(app, prefs)?;
    let new_dir = folder(app, "logs")?;
    let mut migrated: u64 = 0;
    let mut retained: u64 = 0;
    if migrate && old_dir != new_dir {
        if let Ok(entries) = fs::read_dir(&old_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let Ok(kind) = entry.file_type() else {
                    continue;
                };
                if !kind.is_file() || kind.is_symlink() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().into_owned();
                if !is_owned_log_file(&name) {
                    continue;
                }
                let dest = new_dir.join(&name);
                if fs::copy(&path, &dest).is_ok() {
                    migrated += 1;
                    if fs::remove_file(&path).is_err() {
                        retained += 1;
                    }
                }
            }
        }
    }
    Ok(json!({
        "directory": new_dir.to_string_lossy(),
        "migrated": migrated,
        "retained": retained
    }))
}
pub fn log(app: &tauri::AppHandle, message: &str) {
    use std::io::Write;
    let Ok(directory) = folder(app, "logs") else {
        return;
    };
    let seconds = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let file = directory.join(format!("yunduo-{}.log", seconds / 86400));
    if fs::metadata(&file)
        .map(|value| value.len() > 5 * 1024 * 1024)
        .unwrap_or(false)
    {
        return;
    }
    if let Ok(mut stream) = fs::OpenOptions::new().create(true).append(true).open(file) {
        let _ = writeln!(stream, "{seconds} {message}");
    }
}
pub fn action(app: &tauri::AppHandle, action: &str, value: Value) -> Result<Value, String> {
    if ![
        "notify",
        "test-notification",
        "sound",
        "taskbar-progress",
        "metrics",
        "storage",
        "migrate-logs",
        "migrate-folder",
        "migrate-d-drive",
        "clean-updates",
        "pick-directory",
        "pick-file",
        "tray-resize",
        "take-pending-market-plugin",
    ]
    .contains(&action)
    {
        if let Some(window) = app.get_webview_window("tray") {
            let _ = window.hide();
        }
    }
    match action {
        "take-pending-market-plugin" => {
            let target = app
                .state::<DesktopState>()
                .pending_market_plugin
                .recover_lock()
                .take();
            return Ok(json!({ "target": target }));
        }
        "tray-resize" => {
            if let Some(window) = app.get_webview_window("tray") {
                let scale = window.scale_factor().unwrap_or(1.0);
                let work_area = window.current_monitor().ok().flatten().map(|m| *m.work_area());
                let max_h = work_area
                    .map(|area| (area.size.height as f64 / scale - 24.0).clamp(320.0, 760.0))
                    .unwrap_or(720.0);
                let target_h = value
                    .get("height")
                    .and_then(Value::as_f64)
                    .unwrap_or(560.0)
                    .clamp(240.0, max_h);
                let old_pos = window.outer_position().ok();
                let old_size = window.outer_size().ok();
                let _ = window.set_size(tauri::LogicalSize::new(320.0, target_h));
                // 保持托盘菜单底边锚点不变，防止缩放后悬空脱离任务栏或顶部越界挤出底部退出按钮。
                if let (Some(pos), Some(old), Ok(new_size)) =
                    (old_pos, old_size, window.outer_size())
                {
                    let bottom = pos.y + old.height as i32;
                    let mut next_y = bottom - new_size.height as i32;
                    let mut next_x = pos.x;
                    if let Some(area) = work_area {
                        let margin = (8.0 * scale) as i32;
                        next_x = next_x.max(area.position.x + margin).min(
                            (area.position.x + area.size.width as i32 - new_size.width as i32 - margin)
                                .max(area.position.x),
                        );
                        next_y = next_y.max(area.position.y + margin).min(
                            (area.position.y + area.size.height as i32 - new_size.height as i32 - margin)
                                .max(area.position.y),
                        );
                    }
                    let _ = window.set_position(PhysicalPosition::new(next_x, next_y));
                }
            }
        }
        "open" => show(app),
        "hide" => {
            if let Some(window) = app.get_webview_window("main") {
                window.hide().map_err(|_| "无法收起窗口")?;
            }
            suspend_background(app);
        }
        "trim-memory" => trim_process_working_set(),
        "plugins" | "plugin-market" | "window/market/open" => {
            open_plugin_market_tab(app, value.get("tab").and_then(Value::as_str))?;
        }
        "settings" | "assistant" | "inbox" | "quit" | "memory" | "reset"
        | "check-update" | "local" | "local-accelerate" | "auto" | "lan" | "wan" => {
            show(app);
            send(app, action, value);
        }
        "exit" => app.exit(0),
        "quiet" => {
            let mut prefs = preferences(app);
            prefs.quiet_enabled = !prefs.quiet_enabled;
            save(app, prefs)?;
        }
        "open-data" => open_path(&folder(app, "data")?)?,
        "open-logs" => open_path(&folder(app, "logs")?)?,
        "open-updates" => open_path(&folder(app, "updates")?)?,
        "open-url" => {
            let url = value.get("url").and_then(Value::as_str).unwrap_or("");
            open_external_url(url)?;
        }
        "pick-directory" => {
            let title = value
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("请选择目标文件夹");
            let initial = value.get("initial").and_then(Value::as_str).unwrap_or("");
            let selected = pick_directory(title, initial)?;
            return Ok(json!({ "directory": selected }));
        }
        "pick-file" => {
            let title = value
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("请选择安装包文件");
            let kind = value.get("kind").and_then(Value::as_str).unwrap_or("");
            let selected = pick_file(title, kind)?;
            return Ok(json!({ "path": selected }));
        }
        "storage" => return Ok(storage_usage(app)),
        "migrate-logs" => {
            let directory = value.get("directory").and_then(Value::as_str).unwrap_or("");
            let migrate = value
                .get("migrate")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            return migrate_logs(app, directory, migrate);
        }
        "migrate-folder" => {
            let kind = value.get("kind").and_then(Value::as_str).unwrap_or("");
            let directory = value.get("directory").and_then(Value::as_str).unwrap_or("");
            let migrate = value
                .get("migrate")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            return migrate_folder(app, kind, directory, migrate);
        }
        "migrate-d-drive" => return migrate_all_to_d_drive(app),
        "clean-updates" => {
            let res = clean_old_updates(app)?;
            let removed = res["removed"].as_u64().unwrap_or(0);
            let freed = res["freed"].as_u64().unwrap_or(0);
            return Ok(json!({
                "removed": removed,
                "freed": freed,
                "message": if removed > 0 { format!("已清理 {removed} 个旧更新包，释放空间") } else { "当前没有可清理的旧更新包".into() }
            }));
        }
        "metrics" => return metrics(app),
        "reload" => {
            if let Some(window) = app.get_webview_window("main") {
                window
                    .eval("location.reload()")
                    .map_err(|_| "无法刷新工作区")?;
            }
        }
        "notify" => notify(app, value)?,
        "test-notification" => {
            ensure_windows_notification_aumid(app);
            let prefs = preferences(app);
            let mut builder = app
                .notification()
                .builder()
                .title("云舵通知测试")
                .body("如果你在屏幕右下角看到这条消息，说明系统通知已正常工作。");
            if !prefs.sound || prefs.sound_name != "system" {
                builder = builder.silent();
            }
            builder
                .show()
                .map_err(|err| format!("系统通知发送失败：{err}"))?;
            if prefs.sound && prefs.sound_name != "system" {
                system_sound(&prefs.sound_name);
            }
            log(app, "已发送测试系统通知");
            return Ok(json!({ "ok": true, "message": "已向系统通知中心发送测试消息，请留意屏幕右下角。" }));
        }
        "taskbar-progress" => set_taskbar_progress(app, value)?,
        "sound" => {
            let prefs = preferences(app);
            if let Some(name) = value.get("soundName").and_then(Value::as_str) {
                system_sound(name);
            } else if prefs.sound {
                system_sound(&prefs.sound_name);
            }
        }
        _ => return Err("桌面操作不存在".into()),
    }
    Ok(json!({ "ok": true }))
}
fn classify_process(name: &str, cmdline: &str, is_self: bool) -> (&'static str, &'static str) {
    if is_self {
        return ("主进程", "应用调度、连接和通知");
    }
    let lower_cmd = cmdline.to_ascii_lowercase();
    let lower_name = name.to_ascii_lowercase();
    if lower_cmd.contains("--type=gpu-process") {
        ("GPU", "界面绘制与图形加速")
    } else if lower_cmd.contains("--type=renderer") {
        ("业务页", "WebView 界面渲染进程")
    } else if lower_cmd.contains("network.mojom.networkservice") {
        ("网络服务", "HTTP/WebSocket 请求与代理")
    } else if lower_cmd.contains("--type=utility") {
        ("辅助服务", "存储、音频与后台工作线程")
    } else if lower_name.contains("webview") {
        ("WebView 内核", "浏览器内核调度进程")
    } else {
        ("其他", "内部服务及辅助进程")
    }
}

#[derive(Default)]
struct MetricsCache {
    at: Option<Instant>,
    result: Option<Result<Value, String>>,
    refreshing: bool,
}
// 请求只读缓存；到期后由单个后台线程采样，避免阻塞网关线程。
fn metrics(app: &tauri::AppHandle) -> Result<Value, String> {
    let state = app.state::<DesktopState>();
    let mut cache = state.metrics_cache.recover_lock();
    if !cache.refreshing
        && cache
            .at
            .map(|at| at.elapsed().as_secs() >= 5)
            .unwrap_or(true)
    {
        cache.refreshing = true;
        let handle = app.clone();
        if std::thread::Builder::new()
            .name("desktop-metrics".into())
            .spawn(move || {
                let result = collect_metrics(&handle);
                let state = handle.state::<DesktopState>();
                let mut cache = state.metrics_cache.recover_lock();
                cache.result = Some(result);
                cache.at = Some(Instant::now());
                cache.refreshing = false;
            })
            .is_err()
        {
            cache.refreshing = false;
            return Err("无法启动运行状况采样".into());
        }
    }
    cache
        .result
        .clone()
        .unwrap_or_else(|| {
            Ok(json!({
                "pending": true,
                "sampled": false,
                "total": 0.0,
                "cpu": 0.0,
                "groups": [],
                "processes": [],
                "at": std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0),
                "message": "正在采集运行状况，请稍候…"
            }))
        })
}
fn collect_metrics(app: &tauri::AppHandle) -> Result<Value, String> {
    #[cfg(target_os = "windows")]
    {
        use std::io::Read;
        use std::os::windows::process::CommandExt;
        let self_pid = std::process::id();
        // 强制 UTF-8 输出，仅提取 --type= 标记避免超长命令行塞满 4KB 管道缓冲区；同时并发读取 stdout 防止死锁。
        let script = format!(
            "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;$all=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CommandLine);$ids=@([uint32]{self_pid});for($i=0;$i -lt 5;$i++){{$more=@($all | Where-Object {{$ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId}} | ForEach-Object {{$_.ProcessId}});if(!$more.Count){{break}};$ids+=$more}};$cmdMap=@{{}};foreach($p in $all){{if($ids -contains $p.ProcessId){{$c=[string]$p.CommandLine;if($c.Length -gt 240){{$m=[regex]::Match($c,'--type=[^\\s\"]+');$c=if($m.Success){{$m.Value}}else{{$c.Substring(0,240)}}}};$cmdMap[$p.ProcessId]=$c}}}};@(Get-Process -Id $ids -ErrorAction SilentlyContinue | ForEach-Object {{[PSCustomObject]@{{Id=$_.Id;ProcessName=$_.ProcessName;WorkingSet64=$_.WorkingSet64;CPU=$_.CPU;CommandLine=$cmdMap[[uint32]$_.Id]}}}}) | ConvertTo-Json -Compress"
        );
        let mut child = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .creation_flags(0x08000000)
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|_| "无法读取运行状况")?;
        let mut stdout_pipe = child
            .stdout
            .take()
            .ok_or_else(|| "无法读取运行状况输出".to_owned())?;
        let reader = std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = stdout_pipe.read_to_end(&mut buf);
            buf
        });
        let started = Instant::now();
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) if started.elapsed().as_secs() < 12 => {
                    std::thread::sleep(std::time::Duration::from_millis(40));
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("运行状况采样超时或进程异常".into());
                }
            }
        };
        let stdout_bytes = reader.join().unwrap_or_default();
        if !status.success() {
            return Err("运行状况采样失败".into());
        }
        let cleaned = stdout_bytes
            .strip_prefix(&[0xEF, 0xBB, 0xBF])
            .unwrap_or(&stdout_bytes);
        let raw: Value =
            serde_json::from_slice(cleaned).map_err(|_| "运行状况暂不可用".to_owned())?;
        let rows: Vec<Value> = match raw {
            Value::Array(items) => items,
            Value::Object(_) => vec![raw],
            _ => Vec::new(),
        };

        let now = Instant::now();
        let cores = std::thread::available_parallelism()
            .map(|n| n.get() as f64)
            .unwrap_or(1.0)
            .max(1.0);
        let state = app.state::<DesktopState>();
        let mut guard = state.last_cpu.recover_lock();
        let (elapsed, prev_map) = match guard.as_ref() {
            Some((prev_time, map)) => (
                now.duration_since(*prev_time).as_secs_f64().max(0.1),
                Some(map),
            ),
            None => (0.0, None),
        };
        let sampled = prev_map.is_some();

        let mut next_map = HashMap::<u32, f64>::new();
        let mut group_order: Vec<(&'static str, &'static str, f64)> = Vec::new();
        let mut processes = Vec::new();
        let mut total_mb = 0.0_f64;
        let mut total_cpu = 0.0_f64;

        for row in rows {
            let pid = row.get("Id").and_then(Value::as_u64).unwrap_or(0) as u32;
            let pname = row
                .get("ProcessName")
                .and_then(Value::as_str)
                .unwrap_or("process")
                .to_owned();
            let ws_bytes = row.get("WorkingSet64").and_then(Value::as_u64).unwrap_or(0);
            let ws_mb = ws_bytes as f64 / (1024.0 * 1024.0);
            let cpu_secs = row.get("CPU").and_then(Value::as_f64).unwrap_or(0.0);
            let cmdline = row.get("CommandLine").and_then(Value::as_str).unwrap_or("");
            next_map.insert(pid, cpu_secs);

            let cpu_pct = if let Some(prev) = prev_map {
                let delta = (cpu_secs - prev.get(&pid).copied().unwrap_or(cpu_secs)).max(0.0);
                ((delta / elapsed) / cores * 100.0).min(100.0)
            } else {
                0.0
            };

            let (group_name, group_desc) = classify_process(&pname, cmdline, pid == self_pid);
            total_mb += ws_mb;
            total_cpu += cpu_pct;

            if let Some(item) = group_order.iter_mut().find(|entry| entry.0 == group_name) {
                item.2 += ws_mb;
            } else {
                group_order.push((group_name, group_desc, ws_mb));
            }
            processes.push(json!({
                "pid": pid,
                "name": pname,
                "role": group_name,
                "detail": group_desc,
                "workingSetSize": ws_mb,
                "workingSetBytes": ws_bytes,
                "cpu": cpu_pct
            }));
        }

        *guard = Some((now, next_map));
        group_order.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));
        processes.sort_by(|a, b| {
            let av = a
                .get("workingSetSize")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let bv = b
                .get("workingSetSize")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            bv.partial_cmp(&av).unwrap_or(std::cmp::Ordering::Equal)
        });
        let groups: Vec<Value> = group_order
            .into_iter()
            .map(|(name, desc, mb)| json!({ "name": name, "description": desc, "workingSetSize": mb }))
            .collect();
        let at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        return Ok(json!({
            "total": total_mb,
            "cpu": total_cpu.min(100.0),
            "sampled": sampled,
            "groups": groups,
            "processes": processes,
            "at": at
        }));
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        Ok(
            json!({ "pid": std::process::id(), "total": 0, "cpu": 0, "sampled": false, "groups": [], "processes": [], "message": "当前平台由系统活动监视器提供进程统计" }),
        )
    }
}
fn notify(app: &tauri::AppHandle, value: Value) -> Result<(), String> {
    let prefs = preferences(app);
    let count = value.get("unread").and_then(Value::as_u64).unwrap_or(0) as usize;
    let previous = app
        .state::<DesktopState>()
        .unread
        .swap(count, std::sync::atomic::Ordering::Relaxed);
    if let Some(tray) = app.tray_by_id("yunduo") {
        let text = if prefs.show_unread_count && count > 0 {
            format!("云舵 · {count} 条未读消息")
        } else {
            "云舵 · 部署与运维工作台".into()
        };
        let _ = tray.set_tooltip(Some(text));
    }
    // 未读归零时主动停止托盘闪烁并清除任务栏高亮，避免已读后桌面仍残留提醒状态。
    if count == 0 {
        acknowledge(app);
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.request_user_attention(None);
        }
    }
    // 未读数变化时即时刷新托盘浮窗，确保“我的通知”角标与业务端同步。
    if previous != count {
        if let Some(panel) = app.get_webview_window("tray") {
            let _ = panel.eval("window.dispatchEvent(new Event('yunduo:tray-refresh'))");
        }
    }
    let minutes = value
        .get("minute")
        .and_then(Value::as_u64)
        .unwrap_or_else(|| current_local_minute() as u64) as u32;
    let quiet = is_quiet_minute(&prefs, minutes);
    let foreground = app
        .get_webview_window("main")
        .map(|window| window.is_focused().unwrap_or(false) && window.is_visible().unwrap_or(false))
        .unwrap_or(false);
    if foreground || quiet || value.get("fresh").and_then(Value::as_bool) != Some(true) {
        return Ok(());
    }
    if prefs.notifications {
        ensure_windows_notification_aumid(app);
        let title: String = value
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("云舵收到新消息")
            .chars()
            .take(120)
            .collect();
        let body: String = value
            .get("body")
            .and_then(Value::as_str)
            .unwrap_or("打开云舵查看详情")
            .chars()
            .take(500)
            .collect();
        // 系统通知发送失败时仅记录日志，不能阻断后续提示音、任务栏高亮与托盘闪烁。
        if let Err(err) = app
            .notification()
            .builder()
            .title(title)
            .body(body)
            .silent()
            .show()
        {
            eprintln!("[云舵通知] 系统通知发送失败：{err}");
        }
    }
    if prefs.sound {
        system_sound(&prefs.sound_name);
    }
    if prefs.taskbar_flash {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
        }
    }
    let my_gen = if prefs.tray_blink {
        let state = app.state::<DesktopState>();
        let mut blink = state.blink_state.recover_lock();
        if blink.0 {
            None
        } else {
            blink.0 = true;
            blink.1 = blink.1.wrapping_add(1);
            Some(blink.1)
        }
    } else {
        None
    };
    if let Some(my_gen) = my_gen {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/icon.png"))
            else {
                let state = app.state::<DesktopState>();
                let mut blink = state.blink_state.recover_lock();
                if blink.1 == my_gen {
                    blink.0 = false;
                }
                return;
            };
            // 生成带右上角提醒红点的图标副本，避免 Windows 将全透明空图标渲染为黑色闪烁方块
            let badge_icon = make_tray_badge_icon(&icon);
            let mut show_badge = true;
            while {
                let state = app.state::<DesktopState>();
                let blink = state.blink_state.recover_lock();
                blink.0 && blink.1 == my_gen
            } {
                if let Some(tray) = app.tray_by_id("yunduo") {
                    let _ = tray.set_icon(Some(if show_badge {
                        badge_icon.clone()
                    } else {
                        icon.clone()
                    }));
                }
                show_badge = !show_badge;
                tokio::time::sleep(std::time::Duration::from_millis(650)).await;
            }
            if app.state::<DesktopState>().blink_state.recover_lock().1 == my_gen {
                if let Some(tray) = app.tray_by_id("yunduo") {
                    let _ = tray.set_icon(Some(icon));
                }
            }
        });
    }
    Ok(())
}

/// 在托盘图标右上角绘制清晰的提醒红点，避免使用全透明空帧造成 Windows 黑块闪烁。
fn make_tray_badge_icon(base: &tauri::image::Image<'_>) -> tauri::image::Image<'static> {
    let w = base.width();
    let h = base.height();
    let mut rgba = base.rgba().to_vec();
    if w >= 8 && h >= 8 {
        let min_dim = w.min(h) as f32;
        let outer_r = (min_dim * 0.25).max(3.5);
        let inner_r = (outer_r - (min_dim * 0.045).max(1.0)).max(2.0);
        let cx = w as f32 - outer_r - (min_dim * 0.02);
        let cy = outer_r + (min_dim * 0.02);
        for y in 0..h {
            for x in 0..w {
                let dx = x as f32 + 0.5 - cx;
                let dy = y as f32 + 0.5 - cy;
                let dist = (dx * dx + dy * dy).sqrt();
                if dist <= outer_r {
                    let idx = ((y * w + x) * 4) as usize;
                    if idx + 3 >= rgba.len() {
                        continue;
                    }
                    if dist <= inner_r {
                        // 鲜明红点（#FF3B30）
                        rgba[idx] = 255;
                        rgba[idx + 1] = 59;
                        rgba[idx + 2] = 48;
                        rgba[idx + 3] = 255;
                    } else {
                        // 细白描边增强深浅任务栏对比度
                        rgba[idx] = 255;
                        rgba[idx + 1] = 255;
                        rgba[idx + 2] = 255;
                        rgba[idx + 3] = 255;
                    }
                }
            }
        }
    }
    tauri::image::Image::new_owned(rgba, w, h)
}
fn system_sound(name: &str) {
    #[cfg(target_os = "windows")]
    {
        #[link(name = "user32")]
        extern "system" {
            fn MessageBeep(kind: u32) -> i32;
        }
        #[link(name = "winmm")]
        extern "system" {
            fn PlaySoundW(sound: *const u16, module: *mut std::ffi::c_void, flags: u32) -> i32;
        }
        let audio: Option<&'static [u8]> = match name {
            "chime" => Some(include_bytes!("../sounds/chime.wav")),
            "dingdong" => Some(include_bytes!("../sounds/dingdong.wav")),
            "droplet" => Some(include_bytes!("../sounds/droplet.wav")),
            "windbell" => Some(include_bytes!("../sounds/windbell.wav")),
            "marimba" => Some(include_bytes!("../sounds/marimba.wav")),
            "pulse" => Some(include_bytes!("../sounds/pulse.wav")),
            "soft" => Some(include_bytes!("../sounds/soft.wav")),
            "starlight" => Some(include_bytes!("../sounds/starlight.wav")),
            _ => None,
        };
        // 音频嵌入程序并保持静态生命周期，允许系统异步播放；无需启动外部进程。
        unsafe {
            if let Some(audio) = audio {
                if PlaySoundW(audio.as_ptr().cast(), std::ptr::null_mut(), 0x0007) != 0 {
                    return;
                }
            }
            MessageBeep(0x00000040);
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = name;
}

// 作者：Lethe；创建日期：2026-12-13。
// 同步发布任务进度到 Windows / macOS 原生任务栏进度条；不支持的平台或偶发错误静默记录日志，不中断业务。
fn set_taskbar_progress(app: &tauri::AppHandle, value: Value) -> Result<(), String> {
    let raw_status = value
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("none")
        .trim()
        .to_ascii_lowercase();
    let status = match raw_status.as_str() {
        "normal" => ProgressBarStatus::Normal,
        "paused" => ProgressBarStatus::Paused,
        "error" => ProgressBarStatus::Error,
        "indeterminate" => ProgressBarStatus::Indeterminate,
        _ => ProgressBarStatus::None,
    };
    let progress = if matches!(
        status,
        ProgressBarStatus::None | ProgressBarStatus::Indeterminate
    ) {
        None
    } else {
        value
            .get("progress")
            .and_then(|v| {
                v.as_u64().or_else(|| {
                    v.as_f64()
                        .filter(|n| n.is_finite())
                        .map(|n| n.round().clamp(0.0, 100.0) as u64)
                })
            })
            .map(|p| p.clamp(0, 100))
    };

    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };
    let state = ProgressBarState {
        status: Some(status),
        progress,
    };
    if let Err(err) = window.set_progress_bar(state) {
        log(app, &format!("设置任务栏进度条失败: {err}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quiet_minute_handles_disabled_daytime_overnight_and_all_day() {
        let mut prefs = Preferences::default();
        prefs.quiet_enabled = false;
        prefs.quiet_start = "22:00".into();
        prefs.quiet_end = "08:00".into();
        assert!(!is_quiet_minute(&prefs, 23 * 60));

        prefs.quiet_enabled = true;
        assert!(is_quiet_minute(&prefs, 22 * 60));
        assert!(is_quiet_minute(&prefs, 2 * 60));
        assert!(!is_quiet_minute(&prefs, 8 * 60));
        assert!(!is_quiet_minute(&prefs, 12 * 60));

        prefs.quiet_start = "09:00".into();
        prefs.quiet_end = "18:00".into();
        assert!(is_quiet_minute(&prefs, 9 * 60));
        assert!(is_quiet_minute(&prefs, 17 * 60 + 59));
        assert!(!is_quiet_minute(&prefs, 18 * 60));
        assert!(!is_quiet_minute(&prefs, 8 * 60 + 59));

        prefs.quiet_start = "10:00".into();
        prefs.quiet_end = "10:00".into();
        assert!(is_quiet_minute(&prefs, 0));
        assert!(is_quiet_minute(&prefs, 15 * 60));
    }

    #[test]
    fn update_notification_guards_respect_prefs_foreground_and_auto_download() {
        let mut prefs = Preferences::default();
        prefs.notifications = true;
        prefs.quiet_enabled = true;
        prefs.quiet_start = "22:00".into();
        prefs.quiet_end = "08:00".into();
        prefs.auto_download_updates = true;

        assert!(should_notify_update(&prefs, false, 10 * 60));
        assert!(!should_notify_update(&prefs, true, 10 * 60));
        assert!(!should_notify_update(&prefs, false, 23 * 60));

        prefs.notifications = false;
        assert!(!should_notify_update(&prefs, false, 10 * 60));

        assert!(!should_notify_update_available(&prefs, false));
        assert!(should_notify_update_available(&prefs, true));

        prefs.auto_download_updates = false;
        assert!(should_notify_update_available(&prefs, false));
    }

    #[test]
    fn write_settings_files_keeps_migrated_data_dir_in_sync() {
        let base = std::env::temp_dir().join(format!("opsdeck-migrate-test-{}", uuid::Uuid::new_v4()));
        let old_dir = base.join("old");
        let new_dir = base.join("new");
        fs::create_dir_all(&old_dir).unwrap();
        fs::create_dir_all(&new_dir).unwrap();

        let mut prefs = Preferences::default();
        prefs.data_directory = new_dir.to_string_lossy().into_owned();
        write_settings_files(&old_dir, &prefs).unwrap();

        // 模拟紧接着迁移 logs 和 updates（此时 state.data 仍为 old_dir）
        prefs.log_directory = base.join("logs").to_string_lossy().into_owned();
        prefs.updates_directory = base.join("updates").to_string_lossy().into_owned();
        write_settings_files(&old_dir, &prefs).unwrap();

        let reloaded: Preferences =
            serde_json::from_slice(&fs::read(new_dir.join("desktop-settings.json")).unwrap()).unwrap();
        assert_eq!(reloaded.data_directory, prefs.data_directory);
        assert_eq!(reloaded.log_directory, prefs.log_directory);
        assert_eq!(reloaded.updates_directory, prefs.updates_directory);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn extract_and_compare_handles_four_segment_and_prerelease_versions() {
        assert_eq!(
            extract_version_from_name("OpsDeck_0.2.45-x64-setup.exe").as_deref(),
            Some("0.2.45")
        );
        assert_eq!(
            extract_version_from_name("OpsDeck_v0.2.45.1-setup.msi").as_deref(),
            Some("0.2.45.1")
        );
        assert_eq!(
            extract_version_from_name("OpsDeck_0.2.45-beta.1_x64-setup.exe").as_deref(),
            Some("0.2.45-beta.1")
        );
        assert_eq!(
            extract_version_from_name("OpsDeck-0.2.45-rc.2-arm64.dmg").as_deref(),
            Some("0.2.45-rc.2")
        );
        assert!(compare_semver_simple("0.2.45-beta.1", "0.2.45") < 0);
        assert!(compare_semver_simple("0.2.45-beta.1", "0.2.44") > 0);
        assert!(compare_semver_simple("0.2.45-beta.2", "0.2.45-beta.10") < 0);
        assert!(compare_semver_simple("0.2.44.1", "0.2.44") > 0);
        assert_eq!(compare_semver_simple("0.2.44.0", "0.2.44"), 0);
    }
}
