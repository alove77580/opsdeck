// 作者：Lethe；创建日期：2026-12-11。
// 原生悬浮窗的定位、吸附和收边由宿主管理，页面只负责拖动输入与标签渲染。
use crate::floating_geometry::{default_rect, nearest_area, Edge, Rect};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};

#[derive(Default)]
pub(crate) struct FloatingWindows(Mutex<HashMap<String, Arc<Controller>>>);

#[derive(Serialize, Deserialize)]
struct SavedPosition {
    x: i32,
    y: i32,
}

struct State {
    full: Rect,
    visible: Rect,
    area: Rect,
    scale: f64,
    edge: Edge,
    hidden: bool,
    dragging: bool,
    outside_since: Option<Instant>,
    active_at: Instant,
}

struct Controller {
    window: WebviewWindow,
    file: PathBuf,
    state: Mutex<State>,
    stopped: AtomicBool,
}

fn area(monitor: &Monitor) -> Rect {
    let work = monitor.work_area();
    Rect {
        x: work.position.x,
        y: work.position.y,
        width: work.size.width as i32,
        height: work.size.height as i32,
    }
}

fn monitor_for(window: &WebviewWindow, rect: Rect) -> Option<Monitor> {
    let monitors = window.available_monitors().ok()?;
    let index = nearest_area(rect, &monitors.iter().map(area).collect::<Vec<_>>())?;
    monitors.into_iter().nth(index)
}

impl Controller {
    fn new(window: WebviewWindow, file: PathBuf) -> Option<Self> {
        let monitor = window
            .app_handle()
            .get_webview_window("main")
            .and_then(|main| main.current_monitor().ok().flatten())
            .or_else(|| window.primary_monitor().ok().flatten())?;
        let scale = monitor.scale_factor();
        let size = window.outer_size().ok()?;
        let source_scale = window.scale_factor().ok()?;
        let logical_width = size.width as f64 / source_scale;
        let logical_height = size.height as f64 / source_scale;
        let mut full = default_rect(
            area(&monitor),
            (logical_width * scale).round() as i32,
            (logical_height * scale).round() as i32,
        );
        if let Some(saved) = fs::read(&file)
            .ok()
            .and_then(|raw| serde_json::from_slice::<SavedPosition>(&raw).ok())
        {
            // 旧显示器断开时重新限制到最近的可用工作区，不能恢复到屏幕外。
            full.x = saved.x;
            full.y = saved.y;
        }
        let monitor = monitor_for(&window, full).unwrap_or(monitor);
        let scale = monitor.scale_factor();
        let work = area(&monitor);
        full.width = (logical_width * scale).round() as i32;
        full.height = (logical_height * scale).round() as i32;
        full = full.fit(work);
        let edge = full.dock(work, (16.0 * scale) as i32);
        full = full.at_edge(work, edge);
        Some(Self {
            window,
            file,
            state: Mutex::new(State {
                full,
                visible: full,
                area: work,
                scale: monitor.scale_factor(),
                edge,
                hidden: false,
                dragging: false,
                outside_since: None,
                active_at: Instant::now(),
            }),
            stopped: AtomicBool::new(false),
        })
    }

    fn snapshot(&self) -> Value {
        self.state
            .lock()
            .map(|s| json!({ "hidden": s.hidden, "edge": s.edge.name() }))
            .unwrap_or(Value::Null)
    }

    fn publish(&self, state: &State) {
        let detail = json!({ "hidden": state.hidden, "edge": state.edge.name() });
        let _ = self.window.eval(&format!(
            "window.dispatchEvent(new CustomEvent('yunduo:floating-state',{{detail:{detail}}}))"
        ));
    }

    fn save(&self, state: &State) {
        // 只记展开位置，不把收边标签的小尺寸或隐藏坐标写入配置。
        if let Ok(raw) = serde_json::to_vec(&SavedPosition {
            x: state.full.x,
            y: state.full.y,
        }) {
            let _ = fs::create_dir_all(self.file.parent().unwrap());
            let temp = self.file.with_extension("tmp");
            let _ = fs::write(&temp, raw).and_then(|_| fs::rename(&temp, &self.file));
        }
    }

    fn apply(&self, state: &mut State) {
        let rect = if state.hidden {
            state.full.tab(state.area, state.edge, state.scale)
        } else {
            state.full
        };
        let _ = self
            .window
            .set_size(PhysicalSize::new(rect.width as u32, rect.height as u32));
        // 系统可能约束最小窗口尺寸，取得实际大小后重新对齐边缘。
        let actual = self
            .window
            .outer_size()
            .unwrap_or(PhysicalSize::new(rect.width as u32, rect.height as u32));
        let visible = Rect {
            width: actual.width as i32,
            height: actual.height as i32,
            ..rect
        };
        state.visible = if state.hidden {
            visible.at_edge(state.area, state.edge)
        } else {
            visible
        };
        let _ = self
            .window
            .set_position(PhysicalPosition::new(state.visible.x, state.visible.y));
    }

    fn reveal(&self, state: &mut State) {
        state.hidden = false;
        state.outside_since = None;
        state.active_at = Instant::now();
        self.apply(state);
        self.publish(state);
    }

    fn settle(&self, state: &mut State) {
        if let Some(monitor) = monitor_for(&self.window, state.full) {
            let ratio = monitor.scale_factor() / state.scale;
            state.full.width = (state.full.width as f64 * ratio).round() as i32;
            state.full.height = (state.full.height as f64 * ratio).round() as i32;
            state.area = area(&monitor);
            state.scale = monitor.scale_factor();
        }
        state.full = state.full.fit(state.area);
        state.edge = state
            .full
            .dock(state.area, (16.0 * state.scale).round() as i32);
        state.full = state.full.at_edge(state.area, state.edge);
        state.active_at = Instant::now();
        state.outside_since = None;
        self.apply(state);
        self.save(state);
        self.publish(state);
    }

    fn control(&self, op: &str, value: &Value) {
        let Ok(mut s) = self.state.lock() else { return };
        match op {
            "drag-start" => {
                self.reveal(&mut s);
                s.dragging = true;
            }
            "move-by" => {
                s.dragging = true;
                s.edge = Edge::None;
                let dx = value
                    .get("dx")
                    .and_then(Value::as_i64)
                    .unwrap_or(0)
                    .clamp(-10000, 10000) as i32;
                let dy = value
                    .get("dy")
                    .and_then(Value::as_i64)
                    .unwrap_or(0)
                    .clamp(-10000, 10000) as i32;
                s.full.x = s.full.x.saturating_add(dx);
                s.full.y = s.full.y.saturating_add(dy);
                s.visible = s.full;
                let _ = self
                    .window
                    .set_position(PhysicalPosition::new(s.full.x, s.full.y));
            }
            "drag-end" => {
                s.dragging = false;
                self.settle(&mut s);
            }
            "reveal" => self.reveal(&mut s),
            "set-size" => {
                let width = value
                    .get("width")
                    .and_then(Value::as_f64)
                    .unwrap_or(352.0)
                    .clamp(80.0, 1200.0);
                let height = value
                    .get("height")
                    .and_then(Value::as_f64)
                    .unwrap_or(116.0)
                    .clamp(28.0, 800.0);
                s.hidden = false;
                s.full.width = (width * s.scale).round() as i32;
                s.full.height = (height * s.scale).round() as i32;
                s.full = s.full.at_edge(s.area, s.edge);
                self.settle(&mut s);
            }
            _ => {}
        }
    }

    fn tick(&self) {
        let Ok(mut s) = self.state.lock() else { return };
        if s.dragging {
            return;
        }
        // 每轮核对工作区，处理任务栏、显示器移除和缩放变化。
        if let Some(monitor) = monitor_for(&self.window, s.full) {
            let work = area(&monitor);
            let scale = monitor.scale_factor();
            if work != s.area || (scale - s.scale).abs() > 0.01 {
                let ratio = scale / s.scale;
                s.full.width = (s.full.width as f64 * ratio).round() as i32;
                s.full.height = (s.full.height as f64 * ratio).round() as i32;
                s.area = work;
                s.scale = scale;
                s.full = s.full.at_edge(work, s.edge);
                self.settle(&mut s);
            }
        }
        if s.edge == Edge::None {
            return;
        }
        let Ok(cursor) = self.window.cursor_position() else {
            return;
        };
        if s.visible.contains(cursor.x, cursor.y) {
            s.outside_since = None;
            if s.hidden {
                self.reveal(&mut s);
            }
        } else if !s.hidden && s.active_at.elapsed() >= Duration::from_millis(1200) {
            let outside = s.outside_since.get_or_insert_with(Instant::now);
            if outside.elapsed() >= Duration::from_millis(700) {
                s.hidden = true;
                self.apply(&mut s);
                self.publish(&s);
            }
        }
    }
}

pub(crate) fn attach(window: &WebviewWindow, file: PathBuf) {
    let window = window.clone();
    let app = window.app_handle().clone();
    let _ = app.clone().run_on_main_thread(move || {
        let Some(controller) = Controller::new(window.clone(), file) else {
            let _ = window.show();
            return;
        };
        let controller = Arc::new(controller);
        if let Ok(mut windows) = app.state::<FloatingWindows>().0.lock() {
            windows.insert(window.label().into(), controller.clone());
        }
        if let Ok(mut state) = controller.state.lock() {
            controller.apply(&mut state);
            controller.publish(&state);
        }
        let weak = Arc::downgrade(&controller);
        let handle = app.clone();
        let label = window.label().to_owned();
        window.on_window_event(move |event| {
            if matches!(event, WindowEvent::Destroyed) {
                if let Some(controller) = weak.upgrade() {
                    controller.stopped.store(true, Ordering::Relaxed);
                }
                if let Ok(mut windows) = handle.state::<FloatingWindows>().0.lock() {
                    windows.remove(&label);
                }
            }
        });
        let weak = Arc::downgrade(&controller);
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(150)).await;
                let Some(controller) = weak.upgrade() else {
                    break;
                };
                if controller.stopped.load(Ordering::Relaxed) {
                    break;
                }
                let _ = controller
                    .window
                    .clone()
                    .run_on_main_thread(move || controller.tick());
            }
        });
        let _ = window.show();
    });
}

pub(crate) fn control(
    app: &tauri::AppHandle,
    label: &str,
    op: &str,
    value: &Value,
) -> Option<Value> {
    let controller = app
        .try_state::<FloatingWindows>()?
        .0
        .lock()
        .ok()?
        .get(label)?
        .clone();
    if op == "floating-state" {
        return Some(controller.snapshot());
    }
    if !matches!(
        op,
        "drag-start" | "drag-end" | "move-by" | "set-size" | "reveal"
    ) {
        return None;
    }
    let op = op.to_owned();
    let value = value.clone();
    let _ = app.run_on_main_thread(move || controller.control(&op, &value));
    Some(json!({ "ok": true }))
}
