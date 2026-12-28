use crate::{
    config::settings::AppSettings, logging, registry::builtin_tools, runtime::app_environment,
    windows::launcher_destroy, windows::launcher_position, windows::tool_close,
    windows::tool_windows, windows::window_operations, windows::window_ready,
    windows::window_sizes,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::Emitter;
use tauri::Manager;
use tauri::{AppHandle, PhysicalPosition, Position, State, WindowEvent};

pub(super) fn timing(label: &str, event: &str, mut data: serde_json::Value) {
    let (tool, view) = builtin_tools::window_identity(label).unwrap_or((label, "main"));
    data["target"] = serde_json::json!(tool);
    data["view"] = serde_json::json!(view);
    let trace =
        logging::Trace::current().unwrap_or_else(|| logging::Trace::root(tool, event, "system"));
    trace.event(log::Level::Info, "windows", event, "窗口启动计时", data);
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WindowPosition {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) width: Option<f64>,
    pub(crate) height: Option<f64>,
    pub(crate) maximized: bool,
}

pub(crate) struct WindowPositionStore(pub(crate) Arc<Mutex<HashMap<String, WindowPosition>>>);
#[derive(Default)]
pub(crate) struct LauncherPositionStore(pub(crate) Mutex<Option<PhysicalPosition<i32>>>);

#[tauri::command]
pub(crate) fn complete_tool_close_check(
    window: tauri::WebviewWindow,
    state: State<'_, tool_close::ToolCloseChecks>,
    request_id: String,
    instance: Option<String>,
    allowed: bool,
) -> Result<(), String> {
    state.respond(&request_id, window.label(), instance.as_deref(), allowed)
}

impl Default for WindowPositionStore {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(HashMap::new())))
    }
}

fn should_return_to_launcher_on_close(label: &str, preference: bool) -> bool {
    preference
        && builtin_tools::window_spec(label)
            .map_or(label != "settings", |spec| spec.return_to_launcher)
}

#[tauri::command]
pub(crate) async fn hide_main_window(
    window: tauri::WebviewWindow,
    instance: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("只能关闭当前主界面。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let app = window.app_handle().clone();
        let checks = app.state::<tool_close::ToolCloseChecks>();
        let _admission = checks.begin_creation()?;
        let operations = app.state::<window_operations::WindowOperations>();
        let lock = operations.lock_for("main").ok_or("主界面未注册。")?;
        let _guard = lock.lock().map_err(|_| "主界面状态不可用。")?;
        if !operations.is_current("main", &instance)? {
            return Err("主界面实例已关闭或发生变化。".into());
        }
        if let Ok(position) = window.outer_position() {
            remember_launcher_position(
                &app,
                position,
                window.is_visible().unwrap_or(false),
                window.is_minimized().unwrap_or(true),
                window.is_maximized().unwrap_or(true),
            );
        }
        window.hide().map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn show_main_window(
    app: AppHandle,
    window: tauri::WebviewWindow,
    diagnostic: Option<logging::Trace>,
) -> Result<(), String> {
    let trace = logging::Trace::from_ipc(diagnostic, window.label(), "launcher.show");
    tauri::async_runtime::spawn_blocking(move || {
        trace.step(
            "windows",
            "launcher.show",
            1000,
            serde_json::json!({}),
            || ensure_main_window(&app),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) fn remember_window_position(
    state: State<'_, WindowPositionStore>,
    label: String,
    x: f64,
    y: f64,
) -> Result<(), String> {
    let mut positions = state
        .0
        .lock()
        .map_err(|_| "窗口位置状态不可用。".to_string())?;
    let entry = positions.entry(label).or_insert(WindowPosition {
        x,
        y,
        width: None,
        height: None,
        maximized: false,
    });
    entry.x = x;
    entry.y = y;
    Ok(())
}

#[tauri::command]
pub(crate) async fn open_settings_window_command(
    app: AppHandle,
    window: tauri::WebviewWindow,
    section: Option<String>,
    diagnostic: Option<logging::Trace>,
) -> Result<(), String> {
    let trace = logging::Trace::from_ipc(diagnostic, window.label(), "settings.open");
    tauri::async_runtime::spawn_blocking(move || {
        trace.step(
            "windows",
            "settings.open",
            1000,
            serde_json::json!({}),
            || request_settings_window(&app, section.as_deref()),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

fn should_destroy_closed_window(label: &str, release_memory: bool) -> bool {
    release_memory
        || builtin_tools::window_spec(label).map_or(label != "settings", |spec| spec.temporary)
}

#[cfg(test)]
mod window_close_policy_tests {
    use super::should_destroy_closed_window;

    #[test]
    fn common_windows_follow_preference_and_temporary_windows_are_destroyed() {
        for label in [
            "settings",
            "builtin:toto:main",
            "builtin:toto:history",
            "builtin:json:main",
            "builtin:design-system:main",
        ] {
            assert!(should_destroy_closed_window(label, true));
            assert!(!should_destroy_closed_window(label, false));
        }
        for label in [
            "builtin:toto:reminder:123",
            "builtin:toto:daily-review:test",
            "demo-tool",
        ] {
            assert!(should_destroy_closed_window(label, true));
            assert!(should_destroy_closed_window(label, false));
        }
    }
}

fn close_window(
    window: tauri::WebviewWindow,
    label: String,
    instance: Option<String>,
) -> Result<(), String> {
    validate_closable_window_label(&label)?;
    if window.label() != label {
        return Err("只能关闭当前窗口。".into());
    }
    let app = window.app_handle().clone();
    let checks = app.state::<tool_close::ToolCloseChecks>();
    let _admission = checks.begin_creation()?;
    let operations = app.state::<window_operations::WindowOperations>();
    let lock = operations.lock_for(&label);
    let _guard = lock
        .as_ref()
        .map(|lock| lock.lock().map_err(|_| "工具窗口状态不可用。"))
        .transpose()?;
    if lock.is_some()
        && !operations.is_current(&label, instance.as_deref().ok_or("缺少窗口实例标识。")?)?
    {
        return Err("窗口实例已关闭或发生变化。".into());
    }
    if !builtin_tools::window_spec(&label).is_some_and(|spec| spec.temporary)
        && let Some(store) = app.try_state::<WindowPositionStore>()
    {
        if let (Ok(position), Ok(size), Ok(scale), Ok(maximized), Ok(mut positions)) = (
            window.outer_position(),
            window.inner_size(),
            window.scale_factor(),
            window.is_maximized(),
            store.0.lock(),
        ) {
            let entry = positions.entry(label.clone()).or_insert(WindowPosition {
                x: position.x as f64 / scale,
                y: position.y as f64 / scale,
                width: None,
                height: None,
                maximized: false,
            });
            if !maximized {
                entry.x = position.x as f64 / scale;
                entry.y = position.y as f64 / scale;
                entry.width = Some(size.width as f64 / scale);
                entry.height = Some(size.height as f64 / scale);
            }
            entry.maximized = maximized;
        }
    }
    let settings = AppSettings::load(&app)?;
    let return_to_launcher =
        should_return_to_launcher_on_close(&label, settings.return_to_launcher_on_tool_close);
    let destroy = should_destroy_closed_window(
        &label,
        settings.resource_mode == crate::config::settings::ResourceMode::Economy,
    );
    if crate::protected::owner(&label) {
        crate::protected::invalidate(&app, "close");
    }
    if destroy {
        window.destroy().map_err(|error| error.to_string())?;
        if let Some(instance) = instance.as_deref() {
            if lock.is_some() {
                operations.remove(&label, instance)?;
            }
        }
    } else {
        window.hide().map_err(|error| error.to_string())?;
        if let Err(error) = app.emit_to(
            label.as_str(),
            "app:tool-window-hidden",
            instance.as_deref(),
        ) {
            log::warn!("无法通知窗口已隐藏 {label}：{error}");
        }
        if let Some(instance) = instance.as_deref() {
            super::resources::retained(&window, instance, false);
        }
    }
    if label == "settings" {
        let _ = app.emit_to("main", "app:settings-closed", ());
    }
    if return_to_launcher {
        show_main(&app);
    }
    Ok(())
}

pub(crate) fn validate_closable_window_label(label: &str) -> Result<(), String> {
    if label == "main" {
        return Err("不能通过工具窗口关闭命令关闭主窗口。".into());
    }
    Ok(())
}

pub(crate) fn build_managed_window(
    app: &AppHandle,
    label: &str,
    instance: &str,
    initial_data: Option<serde_json::Value>,
    build: impl FnOnce() -> Result<tauri::WebviewWindow, String>,
    before_show: impl FnOnce() -> Result<bool, String>,
) -> Result<tauri::WebviewWindow, String> {
    let ready = app.state::<window_ready::WindowReady>();
    let operations = app.state::<window_operations::WindowOperations>();
    let receiver = ready.register(instance, label)?;
    if let Err(error) = operations.activate_with_data(label, instance, initial_data) {
        ready.cancel(instance);
        return Err(error);
    }
    let started = std::time::Instant::now();
    let window = match build() {
        Ok(window) => window,
        Err(error) => {
            ready.cancel(instance);
            let _ = operations.remove(label, instance);
            return Err(error);
        }
    };
    let built = started.elapsed();
    let cleanup_app = app.clone();
    let cleanup_label = label.to_string();
    let cleanup_instance = instance.to_string();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            super::resources::forget(&cleanup_app, &cleanup_label, &cleanup_instance);
            if let Err(error) = cleanup_app
                .state::<window_operations::WindowOperations>()
                .remove(&cleanup_label, &cleanup_instance)
            {
                log::error!("无法清理窗口实例 {cleanup_label}：{error}");
            }
        }
    });
    let ready_result = receiver.recv_timeout(Duration::from_secs(30));
    #[cfg(debug_assertions)]
    let ready_result = match ready_result {
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) if label == "main" => {
            log::warn!(
                "主界面 30 秒内未就绪；开发模式继续等待前端加载，首次 Vite 依赖预构建可能需要更长时间。"
            );
            receiver.recv_timeout(Duration::from_secs(150))
        }
        result => result,
    };
    if ready_result.is_err() {
        ready.cancel(instance);
        if label == "main" {
            if let Err(error) = launcher_destroy::destroy(&window) {
                return Err(format!("等待窗口 {label} 就绪超时；清理失败：{error}"));
            }
        } else if let Err(error) = window.destroy() {
            return Err(format!("等待窗口 {label} 就绪超时；清理失败：{error}"));
        }
        let _ = operations.remove(label, instance);
        return Err(format!(
            "等待窗口 {label} 就绪超时。页面可能未加载、初始化失败或未完成就绪握手。"
        ));
    }
    let mounted = started.elapsed();
    if let Err(error) = before_show().and_then(|show| {
        if show {
            tool_windows::show_window(&window)
        } else {
            Ok(())
        }
    }) {
        if label == "main" {
            if let Err(cleanup) = launcher_destroy::destroy(&window) {
                return Err(format!("{error}；清理窗口失败：{cleanup}"));
            }
        } else if let Err(cleanup) = window.destroy() {
            return Err(format!("{error}；清理窗口失败：{cleanup}"));
        }
        let _ = operations.remove(label, instance);
        return Err(error);
    }
    timing(
        label,
        "window.start",
        serde_json::json!({
            "buildMs": built.as_millis(), "readyMs": (mounted-built).as_millis(),
            "presentMs": (started.elapsed()-mounted).as_millis()
        }),
    );
    Ok(window)
}

pub(crate) fn request_tool_window(app: &AppHandle, id: &str) -> Result<(), String> {
    let tool = builtin_tools::resolve(id).ok_or("Unknown built-in tool.")?;
    let trace = logging::Trace::current()
        .unwrap_or_else(|| logging::Trace::root(&tool.id, "window.open", "shortcut"));
    trace.step(
        "windows",
        "window.open",
        1000,
        serde_json::json!({"target":tool.id}),
        || {
            tool_windows::open(
                app,
                &tool.id,
                "main",
                None,
                None,
                None,
                tool_windows::OpenIntent::Activate,
            )
        },
    )
}

#[tauri::command]
pub(crate) async fn close_window_command(
    window: tauri::WebviewWindow,
    label: String,
    instance: Option<String>,
    diagnostic: Option<logging::Trace>,
) -> Result<(), String> {
    let trace = logging::Trace::from_ipc(diagnostic, window.label(), "window.close");
    tauri::async_runtime::spawn_blocking(move || {
        trace.step(
            "windows",
            "window.close",
            1000,
            serde_json::json!({}),
            || close_window(window, label, instance),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) fn complete_window_ready(
    window: tauri::WebviewWindow,
    ready: State<'_, window_ready::WindowReady>,
    instance: String,
    frontend: Option<FrontendTiming>,
) -> Result<(), String> {
    ready.complete(&instance, window.label())?;
    if let Some(metrics) = frontend {
        timing(
            window.label(),
            "window.frontend",
            serde_json::json!(metrics),
        );
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FrontendTiming {
    entry_ms: u32,
    module_ms: Option<u32>,
    ready_ms: u32,
}

#[tauri::command]
pub(crate) fn report_window_readiness(
    window: tauri::WebviewWindow,
    ready: State<'_, window_ready::WindowReady>,
    instance: String,
    listeners_ready: bool,
    launcher_settings: bool,
    launcher_keyboard: bool,
) -> Result<(), String> {
    if !ready.is_pending(&instance, window.label())? {
        return Ok(());
    }
    log::warn!(
        "窗口初始化仍未就绪 窗口={} 实例={} 生命周期监听={} 启动器设置={} 启动器键盘={}",
        window.label(),
        instance,
        listeners_ready,
        launcher_settings,
        launcher_keyboard,
    );
    Ok(())
}

#[tauri::command]
pub(crate) async fn open_registered_tool_window(
    app: AppHandle,
    window: tauri::WebviewWindow,
    id: String,
    diagnostic: Option<logging::Trace>,
) -> Result<(), String> {
    let trace = logging::Trace::from_ipc(diagnostic, window.label(), "window.open");
    tauri::async_runtime::spawn_blocking(move || {
        let _scope = trace.enter();
        request_tool_window(&app, &id)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) fn show_main(app: &AppHandle) {
    show_main_from(app, "internal");
}

pub(crate) fn show_main_from(app: &AppHandle, source: &str) {
    let trace = logging::Trace::current()
        .unwrap_or_else(|| logging::Trace::root("launcher", "launcher.show", source));
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = trace.step(
            "windows",
            "launcher.show",
            1000,
            serde_json::json!({}),
            || ensure_main_window(&app),
        );
    });
}

fn ensure_main_window(app: &AppHandle) -> Result<(), String> {
    ensure_main_window_with_policy(app, false)
}

fn remember_launcher_position(
    app: &AppHandle,
    position: PhysicalPosition<i32>,
    visible: bool,
    minimized: bool,
    maximized: bool,
) {
    if launcher_position::recordable(position, visible, minimized, maximized) {
        if let Ok(mut stored) = app.state::<LauncherPositionStore>().0.lock() {
            *stored = Some(position);
        }
    }
}

fn restored_launcher_position(app: &AppHandle) -> Option<PhysicalPosition<i32>> {
    let position = *app.state::<LauncherPositionStore>().0.lock().ok()?;
    let areas: Vec<_> = app
        .available_monitors()
        .ok()?
        .iter()
        .map(|monitor| {
            let area = monitor.work_area();
            launcher_position::WorkArea {
                x: area.position.x,
                y: area.position.y,
                width: area.size.width,
                height: area.size.height,
                scale: monitor.scale_factor(),
            }
        })
        .collect();
    launcher_position::restore(position?, &areas)
}

pub(crate) fn ensure_main_window_with_policy(
    app: &AppHandle,
    start_hidden: bool,
) -> Result<(), String> {
    let checks = app.state::<tool_close::ToolCloseChecks>();
    let _admission = checks.begin_creation()?;
    let operations = app.state::<window_operations::WindowOperations>();
    let lock = operations.lock_for("main").ok_or("主界面未注册。")?;
    let _guard = lock.lock().map_err(|_| "主界面状态不可用。")?;
    if let Some(window) = app.get_webview_window("main") {
        if start_hidden {
            return Ok(());
        }
        if !operations.has_instance("main")? {
            return Err("主界面正在关闭，请稍后重试。".into());
        }
        tool_windows::show_window(&window)?;
        window
            .set_focus()
            .map_err(|error| format!("激活主界面失败：{error}"))?;
    } else {
        let instance = uuid::Uuid::new_v4().to_string();
        let size = &window_sizes::SHELL.launcher;
        let builder = app_environment::window(
            app,
            "main",
            tauri::WebviewUrl::App(format!("/?instance={instance}").into()),
            "JuJu",
        )
        .inner_size(size.width, size.height)
        .min_inner_size(size.min_width, size.min_height)
        .decorations(false)
        .resizable(false)
        .visible(false)
        .center()
        .on_page_load(|window, payload| {
            log::info!(
                "主界面页面加载 窗口={} 阶段={:?} 来源={}://{}",
                window.label(),
                payload.event(),
                payload.url().scheme(),
                payload.url().host_str().unwrap_or("未知")
            );
        });
        let position = restored_launcher_position(app);
        let window = build_managed_window(
            app,
            "main",
            &instance,
            None,
            || {
                let window = builder.build().map_err(|error| error.to_string())?;
                if let Some(position) = position {
                    if let Err(error) = window.set_position(Position::Physical(position)) {
                        log::warn!("无法恢复主界面位置：{error}");
                    }
                }
                Ok(window)
            },
            || Ok(!start_hidden),
        )?;
        if !start_hidden && let Err(error) = window.set_focus() {
            log::warn!("无法激活主界面：{error}");
        }
    }
    Ok(())
}

pub(crate) fn valid_settings_section(section: &str) -> bool {
    matches!(
        section,
        "general" | "shortcuts" | "storage" | "display" | "holidays" | "updates" | "resources"
    ) || builtin_tools::get(section).is_some_and(|tool| tool.settings || tool.shortcut_settings)
}

pub(crate) fn request_settings_window(
    app: &AppHandle,
    section: Option<&str>,
) -> Result<(), String> {
    if section.is_some_and(|section| !valid_settings_section(section)) {
        return Err("未知设置页面。".into());
    }
    let checks = app.state::<tool_close::ToolCloseChecks>();
    let _admission = checks.begin_creation()?;
    let operations = app.state::<window_operations::WindowOperations>();
    let lock = operations.lock_for("settings").ok_or("设置窗口未注册。")?;
    let _lock = lock.lock().map_err(|_| "设置窗口状态不可用。")?;
    if let Some(window) = app.get_webview_window("settings") {
        let instance = operations
            .current_instance("settings")?
            .ok_or("设置窗口正在关闭，请稍后重试。")?;
        if let Some(section) = section {
            app.emit_to("settings", "app:navigate-settings", section)
                .map_err(|error| error.to_string())?;
        }
        if !window.is_visible().map_err(|error| error.to_string())? {
            app.emit_to("settings", "app:settings-reopened", &instance)
                .map_err(|error| error.to_string())?;
        }
        window.show().map_err(|error| error.to_string())?;
        window.unminimize().map_err(|error| error.to_string())?;
        return window.set_focus().map_err(|error| error.to_string());
    }
    let instance = uuid::Uuid::new_v4().to_string();
    let url = format!(
        "/settings.html?window=settings&instance={instance}{}",
        section
            .map(|section| format!("&section={section}"))
            .unwrap_or_default()
    );
    let position = app.try_state::<WindowPositionStore>().and_then(|store| {
        store
            .0
            .lock()
            .ok()
            .and_then(|positions| positions.get("settings").copied())
    });
    let size = &window_sizes::SHELL.settings;
    let mut builder = app_environment::window(
        app,
        "settings",
        tauri::WebviewUrl::App(url.into()),
        "JuJu 设置",
    )
    .inner_size(
        position
            .and_then(|p| p.width)
            .unwrap_or(size.width)
            .max(size.min_width),
        position
            .and_then(|p| p.height)
            .unwrap_or(size.height)
            .max(size.min_height),
    )
    .min_inner_size(size.min_width, size.min_height)
    .decorations(false)
    .visible(false)
    .maximized(position.is_some_and(|p| p.maximized));
    if let Some(position) = position {
        builder = builder.position(position.x, position.y);
    } else {
        builder = builder.center();
    }
    let ready = app.state::<window_ready::WindowReady>();
    let receiver = ready.register(&instance, "settings")?;
    let window = match builder.build() {
        Ok(window) => window,
        Err(error) => {
            ready.cancel(&instance);
            return Err(error.to_string());
        }
    };
    if let Err(error) = operations.activate("settings", &instance) {
        ready.cancel(&instance);
        if let Err(cleanup) = window.destroy() {
            log::error!("无法清理设置窗口：{cleanup}");
        }
        return Err(error);
    }
    if receiver.recv_timeout(Duration::from_secs(30)).is_err() {
        ready.cancel(&instance);
        if let Err(error) = window.destroy() {
            log::error!("无法清理未就绪的设置窗口：{error}");
        }
        let _ = operations.remove("settings", &instance);
        return Err("等待设置窗口就绪超时。".into());
    }
    if let Err(error) = window.show() {
        if let Err(cleanup) = window.destroy() {
            log::error!("无法清理设置窗口：{cleanup}");
        }
        let _ = operations.remove("settings", &instance);
        return Err(error.to_string());
    }
    if let Err(error) = window.unminimize().and_then(|_| window.set_focus()) {
        log::warn!("无法激活设置窗口：{error}");
    }
    Ok(())
}

#[cfg(windows)]
pub(crate) fn configure_webview2(webview: tauri::Webview) {
    use super::developer_mode::DeveloperMode;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Settings3, ICoreWebView2Settings4,
    };
    use windows_core::Interface;

    let mode = webview.state::<DeveloperMode>().inner().clone();
    if let Err(error) = webview.with_webview(move |view| {
        if let Err(error) = mode.configure(&view.controller()) {
            log::warn!("配置 WebView2 开发者工具失败：{error}");
        }
        // SAFETY: Tauri runs this callback on the WebView2 controller's UI thread.
        let settings = match unsafe {
            view.controller()
                .CoreWebView2()
                .and_then(|core| core.Settings())
        } {
            Ok(settings) => settings,
            Err(error) => {
                log::warn!("获取 WebView2 设置失败：{error}");
                return;
            }
        };
        if let Err(error) = settings
            .cast::<ICoreWebView2Settings3>()
            .and_then(|settings| unsafe { settings.SetAreBrowserAcceleratorKeysEnabled(false) })
        {
            log::warn!("关闭 WebView2 浏览器快捷键失败：{error}");
        }
        match settings.cast::<ICoreWebView2Settings4>() {
            Ok(settings) => unsafe {
                if let Err(error) = settings.SetIsGeneralAutofillEnabled(false) {
                    log::warn!("关闭 WebView2 表单自动填充失败：{error}");
                }
                if let Err(error) = settings.SetIsPasswordAutosaveEnabled(false) {
                    log::warn!("关闭 WebView2 密码自动保存失败：{error}");
                }
            },
            Err(error) => log::warn!("获取 WebView2 表单设置失败：{error}"),
        }
    }) {
        log::warn!("无法配置 WebView2：{error}");
    }
}
