// 作者：Lethe；创建日期：2026-12-11。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod desktop;
mod distribution;
mod dynamic_plugins;
mod floating;
mod floating_geometry;
mod gateway;
mod local_engine;
mod relay;
mod plugin_host;
mod plugin_package;
mod plugins;
mod sync_util;
mod updater;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

fn main() {
    #[cfg(target_os = "windows")]
    if std::env::var_os("WEBVIEW2_ADDITIONAL_BROWSER_ARGS").is_none() {
        // 统一关闭无用的 Edge 诊断日志、指标遥测与组件后台更新，避免 EBWebView 目录持续写盘，且确保多窗口环境参数一致。
        std::env::set_var(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGS",
            "--disable-logging --disable-breakpad --disable-metrics-reporting --disable-component-update",
        );
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            desktop::show(app)
        }))
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name("云舵")
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _, event| {
                    if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        desktop::show(app);
                    }
                })
                .build(),
        )
        .setup(move |app| {
            let base_data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&base_data_dir)?;
            let data_dir = desktop::resolve_data_dir(&base_data_dir);
            std::fs::create_dir_all(&data_dir)?;
            desktop::init(app.handle(), base_data_dir, data_dir.clone());
            updater::init(app.handle());
            let handle = app.handle().clone();
            let gateway = tauri::async_runtime::block_on(gateway::start(handle, data_dir.clone()))?;
            plugins::init(
                app.handle(),
                data_dir,
                gateway.origin.clone(),
                gateway::default_endpoints(),
            );
            let origin = gateway.origin.clone();
            let preferences = desktop::preferences(app.handle());
            let mut window = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::External(gateway.entry.parse()?),
            )
            // 让 Windows 文件拖放交给页面处理，供单包、批量 JAR 和 ZIP 上传区接收文件。
            .disable_drag_drop_handler()
            .title("云舵")
            .inner_size(1280.0, 800.0)
            .min_inner_size(960.0, 600.0)
            .center()
            .prevent_overflow()
            .decorations(false)
            .visible(!preferences.start_hidden)
            .on_navigation(move |url| url.origin().ascii_serialization() == origin);
            // 按缩放后的可用区域设置初始窗口，避开任务栏并保留桌面边距。
            if let Some(monitor) = app.primary_monitor()? {
                let area = monitor.work_area();
                let scale = monitor.scale_factor();
                let available_width = area.size.width as f64 / scale;
                let available_height = area.size.height as f64 / scale;
                let width = (available_width * 0.9).min(1440.0).round();
                let height = (available_height * 0.9).min(900.0).round();
                window = window
                    .inner_size(width, height)
                    .min_inner_size(960.0_f64.min(width), 600.0_f64.min(height))
                    .position(
                        area.position.x as f64 / scale + (available_width - width) / 2.0,
                        area.position.y as f64 / scale + (available_height - height) / 2.0,
                    );
            }
            let window = window.build()?;
            window.set_zoom(preferences.zoom_factor)?;
            desktop::install_tray(app.handle(), gateway.origin.clone())?;
            Ok(())
        })
        .on_window_event(move |window, event| {
            if window.label() == "tray" && matches!(event, WindowEvent::Focused(false)) {
                let _ = window.hide();
                desktop::schedule_tray_cleanup(window.app_handle());
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() != "main" {
                    return;
                }
                api.prevent_close();
                if let Some(webview) = window.get_webview_window("main") {
                    let _ =
                        webview.eval("window.dispatchEvent(new Event('opsdeck:close-request'))");
                }
            }
            if window.label() == "main" && matches!(event, WindowEvent::Focused(true)) {
                desktop::acknowledge(window.app_handle());
                if !window.is_minimized().unwrap_or(false) {
                    desktop::send(window.app_handle(), "resume", serde_json::Value::Null);
                }
            }
            if window.label() == "main" && matches!(event, WindowEvent::Resized(_)) {
                if window.is_minimized().unwrap_or(false) {
                    desktop::suspend_background(window.app_handle());
                } else if window.is_visible().unwrap_or(false) {
                    desktop::send(window.app_handle(), "resume", serde_json::Value::Null);
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("桌面客户端启动失败")
        .run(|app_handle, event| {
            if matches!(
                event,
                tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }
            ) {
                gateway::shutdown_local_engine(app_handle);
            }
        });
}
