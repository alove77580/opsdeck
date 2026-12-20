// 作者：Lethe；创建日期：2026-12-11。
// 插件中心仅转发通用生命周期，不再内置插件目录与业务引擎。
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::Manager;
pub fn init(app: &tauri::AppHandle, data: PathBuf, _origin: String, fallback: Vec<String>) {
    app.manage(crate::floating::FloatingWindows::default());
    crate::dynamic_plugins::init(app, data);
    crate::dynamic_plugins::set_origins(app, fallback);
}
pub fn set_target_origins(app: &tauri::AppHandle, origins: Vec<String>) {
    crate::dynamic_plugins::set_origins(app, origins);
}
pub async fn snapshot(app: &tauri::AppHandle) -> Value {
    if let Some(runtime) = app.try_state::<crate::dynamic_plugins::DynamicPlugins>() {
        runtime.snapshot().await
    } else {
        json!({"plugins":[],"cards":[]})
    }
}
pub async fn handle_action(app: &tauri::AppHandle, value: Value) -> Result<Value, String> {
    let runtime = app
        .try_state::<crate::dynamic_plugins::DynamicPlugins>()
        .ok_or("插件中心尚未初始化")?;
    let act = value["action"].as_str().unwrap_or("list");
    if act != "list" {
        runtime
            .action(act, value["id"].as_str().unwrap_or(""), &value)
            .await?;
    }
    Ok(runtime.snapshot().await)
}
