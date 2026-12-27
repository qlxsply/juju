use crate::{
    config::{config_store::ConfigFile, unified_config::UnifiedConfig},
    registry::builtin_tools,
    windows::management::WindowPositionStore,
    windows::tool_close::ToolCloseChecks,
    windows::window_operations::WindowOperations,
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager};

pub enum OpenIntent<'a> {
    Activate,
    Prewarm,
    Background(&'a AtomicBool),
}

pub fn open(
    app: &AppHandle,
    tool: &str,
    window: &str,
    key: Option<&str>,
    title: Option<&str>,
    data: Option<Value>,
    intent: OpenIntent<'_>,
) -> Result<(), String> {
    if data
        .as_ref()
        .is_some_and(|value| value.to_string().len() > 64 * 1024)
    {
        return Err("窗口数据超过 64 KiB。".into());
    }
    let started = std::time::Instant::now();
    let label = builtin_tools::window_label(tool, window, key)?;
    let manifest = builtin_tools::get(tool).ok_or("未知工具。")?;
    let spec = manifest.windows.get(window).ok_or("未知工具窗口。")?;
    let prewarm = matches!(intent, OpenIntent::Prewarm);
    if prewarm && (!spec.prewarm || !spec.evictable || window != "main" || spec.temporary) {
        return Err("该窗口未声明可预热。".into());
    }
    let checks = app.state::<ToolCloseChecks>();
    let _admission = checks.begin_creation()?;
    let operations = app.state::<WindowOperations>();
    let lock = operations.lock_for(&label).ok_or("工具窗口状态不可用。")?;
    let _lock = lock.lock().map_err(|_| "工具窗口状态不可用。")?;
    let locked = started.elapsed();
    let config = app.state::<UnifiedConfig>();
    let enabled_settings = || {
        let (settings, _) = config.read_tool(ConfigFile::Settings, tool)?;
        if matches!(intent, OpenIntent::Background(live) if !live.load(Ordering::Acquire))
            || settings["toolEnabled"] != true
        {
            return Err("工具已停用或正在停止。".into());
        }
        Ok(settings)
    };
    let settings = enabled_settings()?;
    if let Some(window) = app.get_webview_window(&label) {
        if prewarm {
            return Ok(());
        }
        let instance = operations
            .current_instance(&label)?
            .ok_or("工具窗口正在关闭。")?;
        let was_visible = window.is_visible().map_err(|e| e.to_string())?;
        super::resources::resume(&window)?;
        show_window(&window)?;
        if let Some(data) = data {
            let instance = operations.update_window_data(&label, data)?;
            if let Err(error) = app.emit_to(
                label.as_str(),
                "app:builtin-window-data-changed",
                json!({ "instance": instance }),
            ) {
                log::warn!("无法通知工具读取窗口数据 {label}：{error}");
            }
        }
        if let Err(error) = app.emit_to(label.as_str(), "app:tool-window-reopened", &instance) {
            if !was_visible {
                window.hide().map_err(|e| e.to_string())?;
            }
            return Err(format!("无法通知工具窗口恢复 {label}：{error}"));
        }
        super::resources::activated(&window);
        if matches!(intent, OpenIntent::Activate) {
            window.set_focus().map_err(|error| error.to_string())?;
        }
        super::management::timing(
            &label,
            "window.reuse",
            json!({
                "queueMs": locked.as_millis(), "totalMs": started.elapsed().as_millis()
            }),
        );
        return Ok(());
    }

    let position = (!spec.temporary)
        .then(|| {
            app.state::<WindowPositionStore>()
                .0
                .lock()
                .ok()
                .and_then(|positions| positions.get(&label).copied())
        })
        .flatten();
    let monitor = app
        .get_webview_window("main")
        .and_then(|main| main.current_monitor().ok().flatten())
        .or_else(|| app.monitor_from_point(0.0, 0.0).ok().flatten());
    let min_width = spec.min_width.unwrap_or(spec.width);
    let min_height = spec.min_height.unwrap_or(spec.height);
    let width = position
        .and_then(|p| p.width)
        .unwrap_or(spec.width)
        .max(min_width);
    let mut height = position.and_then(|p| p.height).unwrap_or(spec.height);
    if spec.fit_height
        && let Some(monitor) = &monitor
    {
        let available = monitor.work_area().size.height as f64 / monitor.scale_factor() - 24.0;
        let grid = crate::windows::window_sizes::GRID;
        height = height.min((available / grid).floor() * grid);
    }
    height = height.max(min_height);
    let maximized = match (position, spec.maximize_on_first_open.as_deref()) {
        (Some(position), _) => position.maximized,
        (None, Some(key)) => settings[key].as_bool().ok_or("窗口最大化设置未声明。")?,
        _ => false,
    };
    let instance = uuid::Uuid::new_v4().to_string();
    let mut url = tauri::Url::parse("http://localhost/").expect("constant URL");
    url.query_pairs_mut()
        .append_pair("builtin", tool)
        .append_pair("view", window)
        .append_pair("instance", &instance);
    if let Some(key) = key {
        url.query_pairs_mut().append_pair("key", key);
    }
    if prewarm {
        url.query_pairs_mut().append_pair("prewarm", "1");
    }
    let mut builder = crate::runtime::app_environment::window(
        app,
        &label,
        tauri::WebviewUrl::App(
            format!("/tool.html?{}", url.query().expect("generated query")).into(),
        ),
        title.unwrap_or(&spec.title),
    )
    .inner_size(width, height)
    .visible(false)
    .resizable(spec.resizable)
    .decorations(false)
    .maximized(maximized);
    if !manifest.icon.is_empty() {
        builder = builder
            .icon(tauri::image::Image::from_bytes(manifest.icon).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    }
    if let (Some(w), Some(h)) = (spec.min_width, spec.min_height) {
        builder = builder.min_inner_size(w, h);
    }
    if let Some(position) = position {
        builder = builder.position(position.x, position.y);
    } else if spec.cascade
        && let Some(monitor) = &monitor
    {
        let prefix = format!("builtin:{tool}:{window}:");
        let slot = operations.reserve_cascade_slot(&label, &prefix, &instance)?;
        let offset = 24.0 * slot as f64;
        let scale = monitor.scale_factor();
        let area = monitor.work_area();
        let x = area.position.x as f64 / scale + (area.size.width as f64 / scale - width) / 2.0;
        let y = area.position.y as f64 / scale + (area.size.height as f64 / scale - height) / 2.0;
        builder = builder.position(x + offset, y + offset);
    } else {
        builder = builder.center();
    }
    super::management::timing(
        &label,
        "window.prepare",
        json!({
            "queueMs": locked.as_millis(), "configMs": (started.elapsed()-locked).as_millis(), "prewarm": prewarm
        }),
    );
    let window = crate::windows::management::build_managed_window(
        app,
        &label,
        &instance,
        data,
        || builder.build().map_err(|error| error.to_string()),
        || enabled_settings().map(|_| !prewarm),
    )
    .inspect_err(|_| {
        if let Err(error) = operations.release_cascade_slot(&label, &instance) {
            log::warn!("无法释放工具窗口位置 {label}：{error}");
        }
    })?;
    if prewarm {
        super::resources::retained(&window, &instance, true);
        return Ok(());
    }
    super::resources::activated(&window);
    if matches!(intent, OpenIntent::Activate)
        && let Err(error) = window.unminimize().and_then(|_| window.set_focus())
    {
        log::warn!("无法激活工具窗口 {label}：{error}");
    }
    Ok(())
}

pub fn show_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    window.show().map_err(|e| e.to_string())?;
    if window.is_minimized().map_err(|e| e.to_string())? {
        window.unminimize().map_err(|e| e.to_string())?;
    }
    if window.is_visible().map_err(|e| e.to_string())? {
        Ok(())
    } else {
        Err("工具窗口未能显示。".into())
    }
}

pub fn dismiss(app: &AppHandle, label: &str, live: &AtomicBool) -> Result<(), String> {
    if !builtin_tools::window_spec(label).is_some_and(|spec| spec.temporary) {
        return Err("后台只能撤回临时窗口。".into());
    }
    let checks = app.state::<ToolCloseChecks>();
    let _admission = checks.begin_creation()?;
    let operations = app.state::<WindowOperations>();
    let lock = operations.lock_for(label).ok_or("工具窗口状态不可用。")?;
    let _lock = lock.lock().map_err(|_| "工具窗口状态不可用。")?;
    if live.load(Ordering::Acquire)
        && let Some(window) = app.get_webview_window(label)
    {
        window.destroy().map_err(|error| error.to_string())?;
        if let Some(instance) = operations.current_instance(label)? {
            operations.remove(label, &instance)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn open_builtin_window(
    caller: tauri::WebviewWindow,
    diagnostic: Option<crate::logging::Trace>,
    tool: String,
    window: String,
    key: Option<String>,
    data: Option<Value>,
) -> Result<(), String> {
    if !crate::filesystem::tool_documents::owns_window(&caller, &tool) {
        return Err("窗口无权打开此工具的附属窗口。".into());
    }
    let app = caller.app_handle().clone();
    let trace = crate::logging::Trace::from_ipc(diagnostic, caller.label(), "window.open");
    tauri::async_runtime::spawn_blocking(move || {
        trace.step(
            "windows",
            "window.open",
            1000,
            serde_json::json!({}),
            || {
                open(
                    &app,
                    &tool,
                    &window,
                    key.as_deref(),
                    None,
                    data,
                    OpenIntent::Activate,
                )
            },
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn read_builtin_window_data(
    window: tauri::WebviewWindow,
    instance: String,
) -> Result<Option<Value>, String> {
    builtin_tools::window_identity(window.label()).ok_or("窗口无权读取工具参数。")?;
    window
        .state::<WindowOperations>()
        .window_data(window.label(), &instance)
}
