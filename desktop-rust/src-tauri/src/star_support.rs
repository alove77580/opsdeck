// 作者：Lethe；创建日期：2026-12-18。
// 提醒状态保存在稳定的应用基础目录，独立于版本、账号、页面缓存及可迁移的数据目录。
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::Path,
    time::{Duration, Instant},
};
use tauri::Manager;

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Usage {
    seconds: u64,
    prompted: bool,
}

fn load(path: &Path) -> Usage {
    match fs::read(path) {
        Ok(raw) => serde_json::from_slice(&raw).unwrap_or(Usage {
            seconds: 600,
            prompted: true,
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Usage::default(),
        // 无法读取旧记录时不重新弹出，避免存储异常造成重复打扰。
        Err(_) => Usage {
            seconds: 600,
            prompted: true,
        },
    }
}

fn save(path: &Path, usage: &Usage) -> std::io::Result<()> {
    let temporary = path.with_extension("tmp");
    fs::write(&temporary, serde_json::to_vec(usage)?)?;
    fs::rename(temporary, path)
}

fn advance(usage: &mut Usage, elapsed: u64, active: bool, previously_active: bool) -> bool {
    if usage.prompted {
        return false;
    }
    // 休眠恢复后的长间隔不计入使用时间，窗口失焦或最小化时暂停累计。
    if active && previously_active && elapsed <= 10 {
        usage.seconds = usage.seconds.saturating_add(elapsed).min(600);
    }
    active && usage.seconds >= 600
}

pub fn start(app: &tauri::AppHandle) {
    let Ok(base) = app.path().app_data_dir() else {
        return;
    };
    let path = base.join("star-support.json");
    let app = app.clone();
    std::thread::spawn(move || {
        let mut usage = load(&path);
        let mut previous = Instant::now();
        let mut previously_active = false;
        while !usage.prompted {
            std::thread::sleep(Duration::from_secs(5));
            let elapsed = previous.elapsed().as_secs();
            previous = Instant::now();
            let focused = ["main", "plugin-market"].iter().find_map(|label| {
                app.get_webview_window(label).filter(|window| {
                    window.is_visible().unwrap_or(false)
                        && !window.is_minimized().unwrap_or(true)
                        && window.is_focused().unwrap_or(false)
                })
            });
            let before = usage.seconds;
            let due = advance(&mut usage, elapsed, focused.is_some(), previously_active);
            previously_active = focused.is_some();
            if due {
                // 先持久化再展示：多个窗口、重启、更新及关闭提示都不会再次触发。
                usage.prompted = true;
                if save(&path, &usage).is_err() {
                    return;
                }
                if let Some(window) = focused {
                    let _ = window.eval("window.dispatchEvent(new Event('yunduo:star-reminder'))");
                }
            } else if usage.seconds != before && save(&path, &usage).is_err() {
                return;
            }
        }
    });
}
