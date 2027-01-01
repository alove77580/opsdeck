// 作者：Lethe；创建日期：2026-12-11。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod desktop;
mod official_auth;
mod star_support;
mod distribution;
mod dynamic_plugins;
mod floating;
mod floating_geometry;
mod gateway;
mod lan_arcade;
mod client_license;
mod local_engine;
mod relay;
mod plugin_host;
mod plugin_package;
mod plugin_packs;
mod plugins;
mod sync_util;
mod theme_tokens;
mod themes;
mod updater;
use tauri::{Manager, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;

fn main() {
    #[cfg(target_os = "windows")]
    if std::env::var_os("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_none() {
        // 统一关闭无用的 Edge 诊断日志、指标遥测与组件后台更新，避免 EBWebView 目录持续写盘，且确保多窗口环境参数一致。
        std::env::set_var(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--disable-logging --disable-breakpad --disable-metrics-reporting --disable-component-update",
        );
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            // 插件市场深链已由 on_open_url 单独打开并置前，跳过拉起主窗口以免抢走焦点。
            if gateway::is_plugin_open_args(&args) {
                return;
            }
            desktop::show(app);
        }))
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name("云舵")
                .build(),
        )
        .plugin(tauri_plugin_deep_link::init())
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
            plugin_host::set_protected_roots(vec![base_data_dir.clone(), data_dir.clone()]);
            desktop::init(app.handle(), base_data_dir, data_dir.clone());
            updater::init(app.handle());
            let handle = app.handle().clone();
            let gateway = tauri::async_runtime::block_on(gateway::start(handle, data_dir.clone()))?;
            desktop::set_gateway_origin(app.handle(), gateway.origin.clone());
            let auth_handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() { gateway::receive_deep_link(&auth_handle, url.as_str()); }
            });
            let startup_urls = app
                .deep_link()
                .get_current()
                .ok()
                .flatten()
                .unwrap_or_default();
            let startup_opens_plugin_market = startup_urls.iter().any(|url| {
                gateway::parse_plugin_open_deep_link(url.as_str()).is_some()
                    || gateway::parse_plugin_market_deep_link(url.as_str()).is_some()
            });
            let lan = lan_arcade::LanArcade::init(app.handle(), data_dir.clone());
            if app.try_state::<lan_arcade::LanArcade>().is_none() {
                app.manage(lan);
            }
            themes::init(app.handle(), data_dir.clone());
            themes::set_origins(app.handle(), gateway::default_endpoints());
            plugins::init(
                app.handle(),
                data_dir,
                gateway.origin.clone(),
                gateway::default_endpoints(),
            );
            let preferences = desktop::preferences(app.handle());
            let _window = desktop::create_main_window(
                app.handle(),
                &gateway.entry,
                &gateway.origin,
                !preferences.start_hidden && !startup_opens_plugin_market,
            )?;
            desktop::install_tray(app.handle(), gateway.origin.clone())?;
            star_support::start(app.handle());
            for url in startup_urls {
                gateway::receive_deep_link(app.handle(), url.as_str());
            }
            Ok(())
        })
        .on_window_event(move |window, event| {
            if ["main", "plugin-market"].contains(&window.label()) && matches!(event, WindowEvent::Resized(_)) {
                if let Some(webview) = window.get_webview_window(window.label()) {
                    let maximized = window.is_maximized().unwrap_or(false);
                    let _ = webview.eval(format!("window.dispatchEvent(new CustomEvent('yunduo:window-state', {{ detail: {{ maximized: {maximized} }} }}))"));
                }
            }
            if window.label() == "tray" && matches!(event, WindowEvent::Focused(false)) {
                let _ = window.hide();
                desktop::schedule_tray_cleanup(window.app_handle());
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "updater" {
                    api.prevent_close();
                    if let Some(webview) = window.get_webview_window("updater") {
                        let _ = webview
                            .eval("window.dispatchEvent(new Event('opsdeck:updater-close-request'))");
                    }
                    return;
                }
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
                if let Some(lan) = app_handle.try_state::<lan_arcade::LanArcade>() {
                    let _ = tauri::async_runtime::block_on(tokio::time::timeout(
                        std::time::Duration::from_millis(800),
                        lan.shutdown(),
                    ));
                }
                gateway::shutdown_local_engine(app_handle);
            }
        });
}
