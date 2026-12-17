mod app_environment;
mod app_paths;
mod data_root;
mod builtin_tools;
use app_environment::ENV;
mod config_reconcile;
mod config_store;
mod unified_config;
mod connections;
mod external_files;
#[cfg(windows)]
mod uninstall_data;
#[cfg(windows)]
pub use uninstall_data::clear_local_data_on_uninstall;
mod tool_background;
mod tool_documents;
mod tool_directories;
mod tool_file_transfer;
mod tool_windows;
mod file_io;
pub mod holidays;
mod service_error;
mod settings;
mod tool_close;
mod logging;
mod update_check;
mod window_ready;
mod window_sizes;
mod window_operations;
mod tray_open_gate;
mod launcher_position;
mod launcher_destroy;
// The model is introduced separately before production window paths migrate.
#[allow(dead_code)]
mod window_lifecycle;

use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use settings::AppSettings;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Position, State, WindowEvent};
use tauri_plugin_autostart::ManagerExt as AutostartManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use config_reconcile::Owner;

type Registrations = BTreeMap<Owner, String>;

#[derive(Default)]
struct LauncherShortcutStatus(Mutex<Registrations>);

impl LauncherShortcutStatus {
    fn snapshot(&self) -> Result<Registrations, String> {
        self.0.lock().map(|state| state.clone()).map_err(|_| "快捷键状态不可用。".into())
    }

    fn replace(&self, app: &AppHandle, next: &Registrations) -> Result<(), String> {
        let previous = self.snapshot()?;
        let mut actual = previous.clone();
        let modify = |actual: &mut Registrations, desired: &Registrations| {
            reconcile_registrations(actual, desired, |value, enabled| {
                let host = app.global_shortcut();
                if enabled { host.register(value) } else { host.unregister(value) }
                    .map_err(|error| format!("系统{}快捷键 {value} 失败：{error}", if enabled { "注册" } else { "注销" }))
            })
        };
        let result = modify(&mut actual, next).or_else(|error| match modify(&mut actual, &previous) {
            Ok(()) => Err(error),
            Err(rollback) => Err(format!("{error}；恢复系统快捷键失败：{rollback}")),
        });
        *self.0.lock().map_err(|_| "快捷键状态不可用。")? = actual;
        result
    }
}

fn reconcile_registrations(
    actual: &mut Registrations, desired: &Registrations,
    mut modify: impl FnMut(&str, bool) -> Result<(), String>,
) -> Result<(), String> {
    for (owner, shortcut) in actual.clone() {
        if desired.get(&owner) != Some(&shortcut) {
            modify(&shortcut, false)?;
            actual.remove(&owner);
        }
    }
    for (owner, shortcut) in desired {
        if !actual.contains_key(owner) {
            modify(shortcut, true)?;
            actual.insert(owner.clone(), shortcut.clone());
        }
    }
    Ok(())
}

#[derive(Default)]
struct ShortcutCapture(Mutex<Option<String>>);

fn update_shortcut_capture(current: &mut Option<String>, enabled: bool, session: String) {
    if enabled { *current = Some(session); }
    else if current.as_deref() == Some(&session) { *current = None; }
}

#[tauri::command]
fn set_shortcut_capture(window: tauri::WebviewWindow, capture: State<'_, ShortcutCapture>, enabled: bool, session: String) -> Result<(), String> {
    if window.label() != "settings" {
        return Err("只能在设置窗口录入快捷键。".into());
    }
    if session.is_empty() || session.len() > 128 { return Err("无效的快捷键录入会话。".into()); }
    let mut current = capture.0.lock().map_err(|_| "快捷键录入状态不可用。")?;
    update_shortcut_capture(&mut current, enabled, session);
    Ok(())
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowPosition {
    x: f64,
    y: f64,
    width: Option<f64>,
    height: Option<f64>,
    maximized: bool,
}

struct WindowPositionStore(Arc<Mutex<HashMap<String, WindowPosition>>>);
#[derive(Default)]
struct LauncherPositionStore(Mutex<Option<PhysicalPosition<i32>>>);
static SETTINGS_TRANSACTION_LOCK: Mutex<()> = Mutex::new(());

#[tauri::command]
fn complete_tool_close_check(
    window: tauri::WebviewWindow,
    state: State<'_, tool_close::ToolCloseChecks>,
    request_id: String,
    instance: Option<String>,
    allowed: bool,
) -> Result<(), String> {
    state.respond(&request_id, window.label(), instance.as_deref(), allowed)
}

fn tool_window_labels(app: &AppHandle, id: &str) -> Vec<String> {
    let mut labels: Vec<_> = app.webview_windows().keys()
        .filter(|label| builtin_tools::window_identity(label).is_some_and(|(owner, _)| owner == id))
        .cloned().collect();
    labels.sort();
    labels
}

struct CloseWindowState {
    visible: bool,
    minimized: bool,
    focused: bool,
}

fn capture_close_window_state(app: &AppHandle, label: &str) -> Result<CloseWindowState, String> {
    let window = app.get_webview_window(label).ok_or_else(|| format!("窗口不存在：{label}"))?;
    Ok(CloseWindowState {
        visible: window.is_visible().map_err(|error| error.to_string())?,
        minimized: window.is_minimized().map_err(|error| error.to_string())?,
        focused: window.is_focused().map_err(|error| error.to_string())?,
    })
}

fn restore_close_window_state(app: &AppHandle, label: &str, state: &CloseWindowState) -> Result<(), String> {
    let window = app.get_webview_window(label).ok_or_else(|| format!("窗口已不存在：{label}"))?;
    if !state.visible {
        return window.hide().map_err(|error| error.to_string());
    }
    window.show().map_err(|error| error.to_string())?;
    if state.minimized {
        window.minimize().map_err(|error| error.to_string())?;
    } else {
        window.unminimize().map_err(|error| error.to_string())?;
        if state.focused {
            window.set_focus().map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

fn change_tool_enabled(app: &AppHandle, id: &str, enabled: bool) -> Result<AppSettings, String> {
    let builtin = builtin_tools::get(id);
    if !is_known_tool(id) { return Err("未知工具。".into()); }
    let backgrounds = app.state::<tool_background::Backgrounds>();
    let start = || builtin.map_or(Ok(()), |tool| backgrounds.start(app, tool));
    let checks = app.state::<tool_close::ToolCloseChecks>();
    if !checks.begin_exit() { return Err("另一个关闭或停用操作正在进行。".into()); }
    let _ = app.emit("app:exit-check-started", ());
    let result = (|| {
        let previous = AppSettings::load(app)?;
        if previous.tool_enabled.get(id).copied().unwrap_or(true) == enabled { return Ok(previous); }
        let labels = tool_window_labels(app, id);
        let mut window_states = HashMap::new();
        if !enabled {
            for label in &labels {
                window_states.insert(label.clone(), capture_close_window_state(app, label)?);
            }
            for label in &labels {
                if !checks.check_window(app, label, "disable")? {
                    return Err("工具关闭已取消，请处理未保存的内容后重试。".into());
                }
            }
            if tool_window_labels(app, id) != labels {
                return Err("工具窗口在关闭检查期间发生变化，请重试。".into());
            }
        }
        let shortcuts = app.state::<LauncherShortcutStatus>();
        if !enabled && builtin.is_some() {
            if let Err(error) = backgrounds.stop(id) {
                return match start() {
                    Err(rollback) => Err(format!("{error}；恢复工具失败：{rollback}")),
                    Ok(()) => Err(error),
                };
            }
            if tool_window_labels(app, id) != labels {
                start()?;
                return Err("工具窗口在停止后台任务期间发生变化，请重试。".into());
            }
        }
        let mut settings_committed = false;
        let apply = (|| {
            {
                let _guard = SETTINGS_TRANSACTION_LOCK.lock().map_err(|_| "设置正在更新，请稍后重试。")?;
                let current = AppSettings::load(app)?;
                let mut next = current.clone();
                next.tool_enabled.insert(id.into(), enabled);
                shortcuts.replace(app, &shortcut_policy(app, &next)?)?;
                AppSettings::save(app, &current, &next)?;
                settings_committed = true;
            }
            if enabled { start()?; }
            if !enabled {
                tool_close::destroy_in_order(
                    &labels,
                    |label| {
                        let window = app.get_webview_window(label).ok_or_else(|| "窗口已不存在。".to_string())?;
                        window.destroy().map_err(|error| error.to_string())?;
                        if let Err(error) = app.state::<window_operations::WindowOperations>().clear(label) {
                            log::error!("无法清理窗口实例 {label}：{error}");
                        }
                        Ok(())
                    },
                    |label| {
                        let state = window_states.get(label).ok_or("未记录窗口状态。")?;
                        restore_close_window_state(app, label, state)
                    },
                )?;
            }
            Ok(())
        })();
        if let Err(error) = apply {
            let mut failures = Vec::new();
            if enabled && let Err(reason) = backgrounds.stop(id) { failures.push(reason); }
            if let Err(reason) = (|| {
                let _guard = SETTINGS_TRANSACTION_LOCK.lock().map_err(|_| "设置正在更新，请稍后重试。")?;
                let current = AppSettings::load(app)?;
                let mut restored = current.clone();
                if settings_committed {
                    restored.tool_enabled.insert(id.into(), !enabled);
                    AppSettings::save(app, &current, &restored)?;
                }
                shortcuts.replace(app, &shortcut_policy(app, &restored)?)
            })() { failures.push(reason); }
            if !enabled && let Err(reason) = start() { failures.push(reason); }
            return if failures.is_empty() { Err(error) } else {
                Err(format!("{error}；回滚失败：{}", failures.join("；")))
            };
        }
        log::info!("设置变更 项=toolEnabled.{id} 原值={} 新值={enabled}", !enabled);
        let saved = AppSettings::load(app)?;
        let _ = app.emit("app:settings-changed", saved.clone());
        Ok(saved)
    })();
    let _ = app.emit("app:exit-check-cancelled", ());
    checks.end_exit();
    result
}

#[tauri::command]
async fn set_tool_enabled(window: tauri::WebviewWindow, id: String, enabled: bool) -> Result<AppSettings, String> {
    if window.label() != "settings" { return Err("只能在设置窗口启用或停用工具。".into()); }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || change_tool_enabled(&app, &id, enabled))
        .await.map_err(|error| error.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TimeContextPayload {
    now: String,
    time_zone: String,
    locale: String,
}

#[tauri::command]
fn get_time_context() -> Result<TimeContextPayload, String> {
    let time_zone =
        iana_time_zone::get_timezone().map_err(|error| format!("无法读取系统时区：{error}"))?;
    Ok(TimeContextPayload {
        now: Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
        time_zone,
        locale: "zh-CN".into(),
    })
}

impl Default for WindowPositionStore {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(HashMap::new())))
    }
}

#[tauri::command]
async fn load_app_settings(app: AppHandle, window: tauri::WebviewWindow, diagnostic: Option<logging::Trace>) -> Result<AppSettings, String> {
    let trace = logging::Trace::from_ipc(diagnostic, window.label(), "settings.read");
    tauri::async_runtime::spawn_blocking(move || {
        let _scope = trace.enter();
        AppSettings::load(&app)
    })
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn load_settings_page_settings(app: AppHandle, window: tauri::WebviewWindow, diagnostic: Option<logging::Trace>) -> Result<AppSettings, String> {
    load_app_settings(app,window,diagnostic).await
}

#[tauri::command]
async fn save_app_settings(
    window: tauri::WebviewWindow,
    diagnostic: Option<logging::Trace>,
    changes: serde_json::Map<String, serde_json::Value>,
    config_revision: String,
    shortcuts_revision: String,
) -> Result<(), String> {
    if window.label() != "settings" { return Err("只能在设置窗口修改应用设置。".into()); }
    let app = window.app_handle().clone();
    let trace = logging::Trace::from_ipc(diagnostic, window.label(), "settings.save");
    tauri::async_runtime::spawn_blocking(move || {
        let _scope = trace.enter();
        commit_app_settings(&app, changes, config_revision, shortcuts_revision)
    })
        .await.map_err(|error| error.to_string())?
}

fn commit_app_settings(
    app: &AppHandle, changes: serde_json::Map<String, serde_json::Value>,
    config_revision: String, shortcuts_revision: String,
) -> Result<(), String> {
    let _settings_guard = SETTINGS_TRANSACTION_LOCK.try_lock().map_err(|_| "设置正在更新，请稍后重试。")?;
    if app.state::<tool_close::ToolCloseChecks>().is_busy() { return Err("正在退出或停用工具，请稍后重试。".into()); }
    let previous = AppSettings::load(app)?;
    if !ENV.production() && (changes.contains_key("startAtLogin") || changes.contains_key("autoCheckUpdates")) {
        return Err("开发版不支持开机启动和自动更新。".into());
    }
    let settings = previous.with_changes(changes, config_revision, shortcuts_revision)?;
    let service = app.state::<unified_config::UnifiedConfig>();
    let Some((file, revision, changes)) = AppSettings::prepare_save(&service, &previous, &settings)? else { return Ok(()); };
    let status = app.state::<LauncherShortcutStatus>();
    let registered = status.snapshot()?;
    if file == config_store::ConfigFile::Shortcuts {
        if let Err(error) = status.replace(app, &shortcut_policy(app, &settings)?) {
            let _ = app.emit("app:shortcut-registration-error", &error);
            return Err(error);
        }
    }
    let change_autostart = ENV.production() && previous.start_at_login != settings.start_at_login;
    let set_autostart = |enabled| if enabled { app.autolaunch().enable() } else { app.autolaunch().disable() };
    let prior_autostart = if change_autostart {
        let enabled = app.autolaunch().is_enabled().map_err(|error| error.to_string())?;
        set_autostart(settings.start_at_login).map_err(|error| error.to_string())?;
        Some(enabled)
    } else { None };
    if let Err(error) = service.update_changes(file, &revision, &changes) {
        if let Some(enabled) = prior_autostart && let Err(rollback) = set_autostart(enabled) {
            return Err(format!("{error}；恢复开机启动失败：{rollback}"));
        }
        return match status.replace(app, &registered) {
            Ok(()) => Err(error.to_string()),
            Err(rollback) => {
                let error = format!("{error}；恢复系统快捷键失败：{rollback}");
                let _ = app.emit("app:shortcut-registration-error", &error);
                Err(error)
            }
        };
    }
    let saved = AppSettings::load(app)?;
    logging::configure(&saved);
    let _ = app.emit("app:log-policy", logging::policy());
    log::info!("应用配置已提交 文件={}", file.name());
    let _ = app.emit("app:settings-changed", saved);
    Ok(())
}

fn is_known_tool(id: &str) -> bool {
    builtin_tools::get(id).is_some()
}

fn normalize_shortcut(shortcut: &str) -> String {
    shortcut
        .split('+')
        .map(|part| {
            let part = part.trim();
            if part.eq_ignore_ascii_case("win") || part.eq_ignore_ascii_case("meta") {
                "Super"
            } else {
                part
            }
        })
        .collect::<Vec<_>>()
        .join("+")
}

fn shortcuts_match(left: &str, right: &str) -> bool {
    match (
        normalize_shortcut(left).parse::<Shortcut>(),
        normalize_shortcut(right).parse::<Shortcut>(),
    ) {
        (Ok(left), Ok(right)) => left == right,
        _ => false,
    }
}

fn filter_conflicting_globals(
    launcher: &str,
    all_tools: &BTreeMap<String, String>,
    enabled: &BTreeMap<String, bool>,
    windows: &[String],
) -> Registrations {
    let globals: Vec<(Owner, &str)> = std::iter::once((Owner::App, launcher))
        .chain(all_tools.iter().filter(|(id, value)| is_known_tool(id)
            && !value.trim().is_empty() && !value.eq_ignore_ascii_case("none"))
            .map(|(id, value)| (Owner::Tool(id.clone()), value.as_str())))
        .collect();
    globals.iter().filter(|(owner, value)| {
        let active = match owner {
            Owner::App => true,
            Owner::Tool(id) => enabled.get(id).copied().unwrap_or(true),
        };
        active && !windows.iter().any(|key| shortcuts_match(key, value))
            && !globals.iter().any(|(other_owner, other)| other_owner != owner && shortcuts_match(other, value))
    }).map(|(owner, value)| (owner.clone(), normalize_shortcut(value))).collect()
}

#[derive(Serialize)]
struct WindowShortcut {
    label: String,
    value: String,
}

fn window_shortcuts(app: &AppHandle, settings: &AppSettings) -> Result<Vec<WindowShortcut>, String> {
    let mut windows: Vec<WindowShortcut> = settings.tool_keys.iter().filter_map(|(id, value)| builtin_tools::get(id)
        .map(|tool| WindowShortcut { label: format!("{}主界面快捷键", tool.title), value: value.clone() })).collect();
    windows.extend(app.state::<unified_config::UnifiedConfig>().window_shortcuts()?);
    Ok(windows)
}

#[tauri::command]
fn get_window_shortcuts(window: tauri::WebviewWindow) -> Result<Vec<WindowShortcut>, String> {
    if window.label() != "settings" { return Err("只能在设置窗口读取快捷键列表。".into()); }
    let app = window.app_handle();
    window_shortcuts(app, &AppSettings::load(app)?)
}

fn shortcut_policy(app: &AppHandle, settings: &AppSettings) -> Result<Registrations, String> {
    if !ENV.global_shortcuts() { return Ok(Registrations::new()); }
    let windows = window_shortcuts(app, settings)?.into_iter().map(|entry| entry.value).collect::<Vec<_>>();
    Ok(filter_conflicting_globals(&settings.leader_shortcut, &settings.tool_global_shortcuts, &settings.tool_enabled, &windows))
}

// Called with SETTINGS_TRANSACTION_LOCK held after a window shortcut changes.
fn refresh_shortcut_registrations(app: &AppHandle) -> Result<(), String> {
    let settings = AppSettings::load(app)?;
    app.state::<LauncherShortcutStatus>().replace(app, &shortcut_policy(app, &settings)?)
}

fn should_return_to_launcher_on_close(label: &str, preference: bool) -> bool {
    preference && builtin_tools::window_spec(label).map_or(label != "settings", |spec| spec.return_to_launcher)
}

#[tauri::command]
fn get_registered_shortcuts(window: tauri::WebviewWindow) -> Result<Vec<WindowShortcut>, String> {
    if window.label() != "settings" { return Err("只能在设置窗口读取快捷键状态。".into()); }
    Ok(window.state::<LauncherShortcutStatus>().snapshot()?.into_iter().map(|(owner, value)| {
        let label = match owner { Owner::App => "launcher".into(), Owner::Tool(id) => format!("tool:{id}") };
        WindowShortcut { label, value }
    }).collect())
}

#[tauri::command]
async fn hide_main_window(window: tauri::WebviewWindow, instance: String) -> Result<(), String> {
    if window.label() != "main" { return Err("只能关闭当前主界面。".into()); }
    tauri::async_runtime::spawn_blocking(move || {
        let app = window.app_handle().clone();
        let checks = app.state::<tool_close::ToolCloseChecks>();
        let _admission = checks.begin_creation()?;
        let operations = app.state::<window_operations::WindowOperations>();
        let lock = operations.lock_for("main").ok_or("主界面未注册。")?;
        let _guard = lock.lock().map_err(|_| "主界面状态不可用。")?;
        if !operations.is_current("main", &instance)? { return Err("主界面实例已关闭或发生变化。".into()); }
        if let Ok(position) = window.outer_position() {
            remember_launcher_position(&app, position, window.is_visible().unwrap_or(false),
                window.is_minimized().unwrap_or(true), window.is_maximized().unwrap_or(true));
        }
        if AppSettings::load(&app)?.release_memory_on_window_close {
            launcher_destroy::destroy(&window)?;
            operations.remove("main", &instance)?;
        } else {
            window.hide().map_err(|error| error.to_string())?;
        }
        Ok(())
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn show_main_window(app: AppHandle, window: tauri::WebviewWindow, diagnostic: Option<logging::Trace>) -> Result<(), String> {
    let trace = logging::Trace::from_ipc(diagnostic,window.label(),"launcher.show");
    tauri::async_runtime::spawn_blocking(move || trace.step("windows","launcher.show",1000,serde_json::json!({}),||ensure_main_window(&app)))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
fn remember_window_position(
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
async fn open_settings_window_command(app: AppHandle, window: tauri::WebviewWindow, section: Option<String>, diagnostic: Option<logging::Trace>) -> Result<(), String> {
    let trace = logging::Trace::from_ipc(diagnostic, window.label(), "settings.open");
    tauri::async_runtime::spawn_blocking(move || trace.step("windows", "settings.open", 1000, serde_json::json!({}), || request_settings_window(&app, section.as_deref())))
        .await.map_err(|error| error.to_string())?
}

fn should_destroy_closed_window(label: &str, release_memory: bool) -> bool {
    release_memory || builtin_tools::window_spec(label)
        .map_or(label != "settings", |spec| spec.temporary)
}

#[cfg(test)]
mod window_close_policy_tests {
    use super::should_destroy_closed_window;

    #[test]
    fn common_windows_follow_preference_and_temporary_windows_are_destroyed() {
        for label in ["settings", "builtin:toto:main", "builtin:toto:history", "builtin:json:main", "builtin:design-system:main"] {
            assert!(should_destroy_closed_window(label, true));
            assert!(!should_destroy_closed_window(label, false));
        }
        for label in ["builtin:toto:reminder:123", "builtin:toto:daily-review:test", "demo-tool"] {
            assert!(should_destroy_closed_window(label, true));
            assert!(should_destroy_closed_window(label, false));
        }
    }
}

fn close_window(window: tauri::WebviewWindow, label: String, instance: Option<String>) -> Result<(), String> {
    validate_closable_window_label(&label)?;
    if window.label() != label { return Err("只能关闭当前窗口。".into()); }
    let app = window.app_handle().clone();
    let checks = app.state::<tool_close::ToolCloseChecks>();
    let _admission = checks.begin_creation()?;
    let operations = app.state::<window_operations::WindowOperations>();
    let lock = operations.lock_for(&label);
    let _guard = lock.as_ref().map(|lock| lock.lock().map_err(|_| "工具窗口状态不可用。")).transpose()?;
    if lock.is_some() && !operations.is_current(&label, instance.as_deref().ok_or("缺少窗口实例标识。")?)? {
        return Err("窗口实例已关闭或发生变化。".into());
    }
    if !builtin_tools::window_spec(&label).is_some_and(|spec| spec.temporary)
        && let Some(store) = app.try_state::<WindowPositionStore>() {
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
    let return_to_launcher = {
        let preferred = AppSettings::load(&app)
            .map(|settings| settings.return_to_launcher_on_tool_close)
            .unwrap_or_else(|error| {
                log::warn!(
                    "Could not read the launcher return preference while closing {label}: {error}"
                );
                false
            });
        should_return_to_launcher_on_close(&label, preferred)
    };
    let destroy = should_destroy_closed_window(&label, AppSettings::load(&app)?.release_memory_on_window_close);
    if destroy {
        window.destroy().map_err(|error| error.to_string())?;
        if let Some(instance) = instance.as_deref() {
            if lock.is_some() { operations.remove(&label, instance)?; }
        }
    } else {
        window.hide().map_err(|error| error.to_string())?;
    }
    if label == "settings" {
        let _ = app.emit_to("main", "app:settings-closed", ());
    }
    if return_to_launcher {
        show_main(&app);
    }
    Ok(())
}

fn validate_closable_window_label(label: &str) -> Result<(), String> {
    if label == "main" {
        return Err("不能通过工具窗口关闭命令关闭主窗口。".into());
    }
    Ok(())
}

#[tauri::command]
async fn set_pending_data_root(window: tauri::WebviewWindow, pending: Option<String>) -> Result<(), String> {
    if window.label() != "settings" { return Err("只能在设置窗口修改待切换目录。".into()); }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || save_pending_data_root(&app, pending.as_deref()))
        .await.map_err(|error| error.to_string())?
}

fn save_pending_data_root(app: &AppHandle, pending: Option<&str>) -> Result<(), String> {
    let _guard = SETTINGS_TRANSACTION_LOCK.try_lock().map_err(|_| "设置正在更新，请稍后重试。")?;
    if app.state::<tool_close::ToolCloseChecks>().is_busy() {
        return Err("正在退出或停用工具，请稍后重试。".into());
    }
    data_root::set_pending_data_root(app, pending)?;
    match AppSettings::load(app) {
        Ok(settings) => { let _ = app.emit("app:settings-changed", settings); }
        Err(error) => log::warn!("待切换目录已保存，但无法广播设置：{error}"),
    }
    Ok(())
}

/// Caller holds the window identity lock and an admission lease.
fn build_managed_window(
    app: &AppHandle,
    label: &str,
    instance: &str,
    initial_data: Option<serde_json::Value>,
    build: impl FnOnce() -> Result<tauri::WebviewWindow, String>,
    before_show: impl FnOnce() -> Result<(), String>,
) -> Result<tauri::WebviewWindow, String> {
    let ready = app.state::<window_ready::WindowReady>();
    let operations = app.state::<window_operations::WindowOperations>();
    let receiver = ready.register(instance, label)?;
    if let Err(error) = operations.activate_with_data(label, instance, initial_data) {
        ready.cancel(instance);
        return Err(error);
    }
    let window = match build() {
        Ok(window) => window,
        Err(error) => {
            ready.cancel(instance);
            let _ = operations.remove(label, instance);
            return Err(error);
        }
    };
    let cleanup_app = app.clone();
    let cleanup_label = label.to_string();
    let cleanup_instance = instance.to_string();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            if let Err(error) = cleanup_app.state::<window_operations::WindowOperations>().remove(&cleanup_label, &cleanup_instance) {
                log::error!("无法清理窗口实例 {cleanup_label}：{error}");
            }
        }
    });
    let ready_result = receiver.recv_timeout(Duration::from_secs(30));
    // Vite may still be scanning and optimizing dependencies on a cold start.
    // Keep release behavior unchanged and do not display an unready window.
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
        return Err(format!("等待窗口 {label} 就绪超时。页面可能未加载、初始化失败或未完成就绪握手。"));
    }
    if let Err(error) = before_show().and_then(|()| tool_windows::show_window(&window)) {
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
    Ok(window)
}

fn request_tool_window(app: &AppHandle, id: &str) -> Result<(), String> {
    let tool = builtin_tools::resolve(id).ok_or("Unknown built-in tool.")?;
    let trace = logging::Trace::current().unwrap_or_else(|| logging::Trace::root(&tool.id,"window.open","shortcut"));
    trace.step("windows", "window.open", 1000, serde_json::json!({"target":tool.id}),
        || tool_windows::open(app, &tool.id, "main", None, None, None, None))
}

#[tauri::command]
async fn close_window_command(window: tauri::WebviewWindow, label: String, instance: Option<String>, diagnostic: Option<logging::Trace>) -> Result<(), String> {
    let trace = logging::Trace::from_ipc(diagnostic,window.label(),"window.close");
    tauri::async_runtime::spawn_blocking(move || trace.step("windows","window.close",1000,serde_json::json!({}),|| close_window(window, label, instance)))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
fn complete_window_ready(window: tauri::WebviewWindow, ready: State<'_, window_ready::WindowReady>, instance: String) -> Result<(), String> {
    ready.complete(&instance, window.label())
}

#[tauri::command]
fn report_window_readiness(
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
        window.label(), instance, listeners_ready, launcher_settings, launcher_keyboard,
    );
    Ok(())
}

#[tauri::command]
async fn open_registered_tool_window(app: AppHandle, window: tauri::WebviewWindow, id: String, diagnostic: Option<logging::Trace>) -> Result<(), String> {
    let trace = logging::Trace::from_ipc(diagnostic,window.label(),"window.open");
    tauri::async_runtime::spawn_blocking(move || {
        let _scope = trace.enter();
        request_tool_window(&app, &id)
    })
        .await.map_err(|error| error.to_string())?
}

fn show_main(app: &AppHandle) {
    show_main_from(app, "internal");
}

fn show_main_from(app: &AppHandle, source: &str) {
    let trace = logging::Trace::current().unwrap_or_else(|| logging::Trace::root("launcher","launcher.show",source));
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = trace.step("windows","launcher.show",1000,serde_json::json!({}),||ensure_main_window(&app));
    });
}

fn ensure_main_window(app: &AppHandle) -> Result<(), String> {
    ensure_main_window_with_policy(app, false)
}

fn remember_launcher_position(app: &AppHandle, position: PhysicalPosition<i32>, visible: bool, minimized: bool, maximized: bool) {
    if launcher_position::recordable(position, visible, minimized, maximized) {
        if let Ok(mut stored) = app.state::<LauncherPositionStore>().0.lock() {
            *stored = Some(position);
        }
    }
}

fn restored_launcher_position(app: &AppHandle) -> Option<PhysicalPosition<i32>> {
    let position = *app.state::<LauncherPositionStore>().0.lock().ok()?;
    let areas: Vec<_> = app.available_monitors().ok()?.iter().map(|monitor| {
        let area = monitor.work_area();
        launcher_position::WorkArea {
            x: area.position.x, y: area.position.y,
            width: area.size.width, height: area.size.height,
            scale: monitor.scale_factor(),
        }
    }).collect();
    launcher_position::restore(position?, &areas)
}

fn ensure_main_window_with_policy(app: &AppHandle, ignore_existing: bool) -> Result<(), String> {
    let checks = app.state::<tool_close::ToolCloseChecks>();
    let _admission = checks.begin_creation()?;
    let operations = app.state::<window_operations::WindowOperations>();
    let lock = operations.lock_for("main").ok_or("主界面未注册。")?;
    let _guard = lock.lock().map_err(|_| "主界面状态不可用。")?;
    if let Some(window) = app.get_webview_window("main") {
        if ignore_existing && window.is_visible().map_err(|error| format!("检查主界面可见状态失败：{error}"))? { return Ok(()); }
        if !operations.has_instance("main")? { return Err("主界面正在关闭，请稍后重试。".into()); }
        window.show().map_err(|error| format!("显示主界面失败：{error}"))?;
        window.unminimize().map_err(|error| format!("恢复主界面失败：{error}"))?;
        window.set_focus().map_err(|error| format!("激活主界面失败：{error}"))?;
    } else {
        let instance = uuid::Uuid::new_v4().to_string();
        let size = &window_sizes::SHELL.launcher;
        let builder = app_environment::window(app, "main", tauri::WebviewUrl::App(format!("/?instance={instance}").into()), "JuJu")
            .inner_size(size.width, size.height).min_inner_size(size.min_width, size.min_height)
            .decorations(false).resizable(false).visible(false).center()
            .on_page_load(|window, payload| {
                log::info!("主界面页面加载 窗口={} 阶段={:?} 来源={}://{}",
                    window.label(), payload.event(), payload.url().scheme(),
                    payload.url().host_str().unwrap_or("未知"));
            });
        let position = restored_launcher_position(app);
        let window = build_managed_window(app, "main", &instance, None, || {
            let window = builder.build().map_err(|error| error.to_string())?;
            if let Some(position) = position {
                if let Err(error) = window.set_position(Position::Physical(position)) {
                    log::warn!("无法恢复主界面位置：{error}");
                }
            }
            Ok(window)
        }, || Ok(()))?;
        if let Err(error) = window.set_focus() { log::warn!("无法激活主界面：{error}"); }
    }
    Ok(())
}

fn valid_settings_section(section: &str) -> bool {
    matches!(section, "general" | "shortcuts" | "storage" | "display" | "holidays" | "updates")
        || builtin_tools::get(section).is_some_and(|tool| tool.settings || tool.shortcut_settings)
}

fn open_main_from_tray(app: &AppHandle) {
    let gate = app.state::<Arc<tray_open_gate::TrayOpenGate>>().inner().clone();
    let Some(lease) = gate.try_begin() else { return };
    let app = app.clone();
    std::thread::spawn(move || {
        let _lease = lease;
        if let Err(error) = ensure_main_window_with_policy(&app, true) {
            log::error!("无法从托盘打开主界面：{error}");
        }
    });
}

fn request_settings_window(app: &AppHandle, section: Option<&str>) -> Result<(), String> {
    if section.is_some_and(|section| !valid_settings_section(section)) {
        return Err("未知设置页面。".into());
    }
    let checks = app.state::<tool_close::ToolCloseChecks>();
    let _admission = checks.begin_creation()?;
    let operations = app.state::<window_operations::WindowOperations>();
    let lock = operations.lock_for("settings").ok_or("设置窗口未注册。")?;
    let _lock = lock.lock().map_err(|_| "设置窗口状态不可用。")?;
    if let Some(window) = app.get_webview_window("settings") {
        if !operations.has_instance("settings")? {
            return Err("设置窗口正在关闭，请稍后重试。".into());
        }
        if let Some(section) = section {
            app.emit_to("settings", "app:navigate-settings", section).map_err(|error| error.to_string())?;
        }
        if !window.is_visible().map_err(|error| error.to_string())? {
            app.emit_to("settings", "app:settings-reopened", ()).map_err(|error| error.to_string())?;
        }
        window.show().map_err(|error| error.to_string())?;
        window.unminimize().map_err(|error| error.to_string())?;
        return window.set_focus().map_err(|error| error.to_string());
    }
    let instance = uuid::Uuid::new_v4().to_string();
    let url = format!("/?window=settings&instance={instance}{}", section.map(|section| format!("&section={section}")).unwrap_or_default());
    let position = app.try_state::<WindowPositionStore>()
        .and_then(|store| store.0.lock().ok().and_then(|positions| positions.get("settings").copied()));
    let size = &window_sizes::SHELL.settings;
    let mut builder = app_environment::window(app, "settings", tauri::WebviewUrl::App(url.into()), "JuJu 设置")
        .inner_size(position.and_then(|p| p.width).unwrap_or(size.width).max(size.min_width),
                    position.and_then(|p| p.height).unwrap_or(size.height).max(size.min_height))
        .min_inner_size(size.min_width, size.min_height).decorations(false).visible(false)
        .maximized(position.is_some_and(|p| p.maximized));
    if let Some(position) = position { builder = builder.position(position.x, position.y); }
    else { builder = builder.center(); }
    let ready = app.state::<window_ready::WindowReady>();
    let receiver = ready.register(&instance, "settings")?;
    let window = match builder.build() {
        Ok(window) => window,
        Err(error) => { ready.cancel(&instance); return Err(error.to_string()); }
    };
    if let Err(error) = operations.activate("settings", &instance) {
        ready.cancel(&instance);
        if let Err(cleanup) = window.destroy() { log::error!("无法清理设置窗口：{cleanup}"); }
        return Err(error);
    }
    if receiver.recv_timeout(Duration::from_secs(30)).is_err() {
        ready.cancel(&instance);
        if let Err(error) = window.destroy() { log::error!("无法清理未就绪的设置窗口：{error}"); }
        let _ = operations.remove("settings", &instance);
        return Err("等待设置窗口就绪超时。".into());
    }
    if let Err(error) = window.show() {
        if let Err(cleanup) = window.destroy() { log::error!("无法清理设置窗口：{cleanup}"); }
        let _ = operations.remove("settings", &instance);
        return Err(error.to_string());
    }
    if let Err(error) = window.unminimize().and_then(|_| window.set_focus()) {
        log::warn!("无法激活设置窗口：{error}");
    }
    Ok(())
}

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let menu = tauri::menu::MenuBuilder::new(app)
        .text("show", ENV.title("JuJu"))
        .text("settings", "设置")
        .separator()
        .text("exit", "退出")
        .build()?;
    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip(ENV.title("JuJu"));

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder
        .on_menu_event(|app, event| {
            match tray_action(event.id().as_ref()) {
                Some(TrayAction::Show) => show_main_from(app,"user"),
                Some(TrayAction::Settings) => {
                    let app = app.clone();
                    std::thread::spawn(move || {
                        if let Err(error) = request_settings_window(&app, None) {
                            log::error!("无法打开设置窗口：{error}");
                        }
                    });
                }
                Some(TrayAction::Exit) => exit_app(app),
                None => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                open_main_from_tray(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

#[tauri::command]
fn open_data_directory(app: AppHandle, path: String) -> Result<(), String> {
    let directory = std::path::Path::new(&path);
    let settings = AppSettings::load(&app)?;
    let root = std::path::Path::new(&settings.data_root);
    let pending = settings
        .pending_data_root
        .as_deref()
        .map(std::path::Path::new);
    let is_tool = builtin_tools::TOOLS.iter().any(|tool| directory == root.join("tools").join(&tool.id));
    if !directory.is_absolute() || !(directory == root || Some(directory) == pending || is_tool) {
        return Err("无法打开指定的目录。".into());
    }
    if is_tool {
        file_io::create_dir_all(directory).map_err(|error| format!("无法创建目录：{error}"))?;
    }
    if !file_io::is_dir(&directory) {
        return Err("目录不存在或无法访问。".into());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer.exe")
            .arg(directory)
            .spawn()
            .map_err(|error| format!("无法打开目录：{error}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("当前系统不支持打开目录。".into())
    }
}

fn active_tool_window_labels(app: &AppHandle) -> Vec<String> {
    let mut labels: Vec<_> = app.webview_windows().keys()
        .filter(|label| !matches!(label.as_str(), "main" | "settings"))
        .cloned().collect();
    labels.sort();
    labels
}

#[derive(Debug, PartialEq, Eq)]
enum TrayAction { Show, Settings, Exit }

fn tray_action(id: &str) -> Option<TrayAction> {
    match id {
        "show" => Some(TrayAction::Show),
        "settings" => Some(TrayAction::Settings),
        "exit" => Some(TrayAction::Exit),
        _ => None,
    }
}

fn prepare_tool_windows_for_exit(app: &AppHandle) -> Result<bool, String> {
    let labels = active_tool_window_labels(app);
    let checks = app.state::<tool_close::ToolCloseChecks>();
    tool_close::apply_after_checks(
        || tool_close::check_in_order(
            &labels,
            |label| checks.check_window(app, label, "exit"),
            || active_tool_window_labels(app),
        ),
        || Ok(()),
    )
}

#[tauri::command]
async fn restart_for_data_root(window: tauri::WebviewWindow) -> Result<bool, String> {
    if window.label() != "settings" {
        return Err("无权重启应用。".into());
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let checks = app.state::<tool_close::ToolCloseChecks>();
        if !checks.begin_exit() {
            return Err("另一个关闭或停用操作正在进行。".into());
        }
        let _ = app.emit("app:exit-check-started", ());
        let result = (|| {
            let guard = SETTINGS_TRANSACTION_LOCK
                .try_lock()
                .map_err(|_| "设置正在更新，请稍后重试。")?;
            drop(guard);
            if !prepare_tool_windows_for_exit(&app)? {
                return Ok(false);
            }
            tool_background::stop_all(&app)?;
            app.request_restart();
            Ok(true)
        })();
        if !matches!(result, Ok(true)) {
            let _ = app.emit("app:exit-check-cancelled", ());
            checks.end_exit();
        }
        result
    })
    .await
    .map_err(|error| error.to_string())?
}

fn exit_app(app: &AppHandle) {
    if !app.state::<tool_close::ToolCloseChecks>().begin_exit() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = app.emit("app:exit-check-started", ());
        let checks = app.state::<tool_close::ToolCloseChecks>();
        let result = (|| {
            drop(SETTINGS_TRANSACTION_LOCK.try_lock().map_err(|_| "设置正在更新，请稍后重试。")?);
            let ready = prepare_tool_windows_for_exit(&app)?;
            if ready { tool_background::stop_all(&app)?; }
            Ok::<_, String>(ready)
        })();
        if matches!(result, Ok(true)) {
            app.exit(0);
        } else {
            let _ = app.emit("app:exit-check-cancelled", ());
            checks.end_exit();
            if let Err(reason) = result {
                log::error!("Could not exit juju: {reason}");
                let _ = app.emit("app:storage-error", reason);
                show_main(&app);
            }
        }
    });
}

#[cfg(test)]
mod tool_activation_tests {
    use super::{Owner, should_keep_running_without_windows, tray_action, validate_closable_window_label, TrayAction};
    use std::collections::BTreeMap;

    #[test]
    fn global_conflicts_are_filtered_without_changing_configuration() {
        let tools = BTreeMap::from([
            ("json".to_string(), "Alt+Q".to_string()),
            ("toto".to_string(), "Alt+Q".to_string()),
        ]);
        let enabled = BTreeMap::new();
        let active = super::filter_conflicting_globals("Ctrl+Shift+L", &tools, &enabled, &[]);
        assert_eq!(active, BTreeMap::from([(Owner::App, "Ctrl+Shift+L".into())]));
        let tools = BTreeMap::from([
            ("json".to_string(), "Alt+Q".to_string()),
            ("toto".to_string(), "Alt+T".to_string()),
        ]);
        let active = super::filter_conflicting_globals("Ctrl+Shift+L", &tools, &enabled, &["Alt+Q".into()]);
        assert!(active.contains_key(&Owner::App));
        assert!(!active.contains_key(&Owner::Tool("json".into())));
        assert_eq!(active.get(&Owner::Tool("toto".into())).map(String::as_str), Some("Alt+T"));
        assert_eq!(tools.get("json").map(String::as_str), Some("Alt+Q"));
    }

    #[test]
    fn stale_capture_session_cannot_cancel_a_new_one() {
        let mut current = None;
        super::update_shortcut_capture(&mut current, true, "old".into());
        super::update_shortcut_capture(&mut current, true, "new".into());
        super::update_shortcut_capture(&mut current, false, "old".into());
        assert_eq!(current.as_deref(), Some("new"));
        super::update_shortcut_capture(&mut current, false, "new".into());
        assert_eq!(current, None);
    }

    #[test]
    fn settings_section_is_restricted_to_known_pages() {
        for section in ["general", "shortcuts", "storage", "display", "holidays", "updates", "toto", "json", "mysql", "design-system"] {
            assert!(super::valid_settings_section(section));
        }
        assert!(!super::valid_settings_section("../settings"));
        assert!(!super::valid_settings_section("json&instance=other"));
        assert!(!super::valid_settings_section(""));
    }

    #[test]
    fn disabled_tools_do_not_register_shortcuts_and_others_default_enabled() {
        let shortcuts = BTreeMap::from([
            ("toto".to_string(), "Alt+T".to_string()),
            ("json".to_string(), "Alt+J".to_string()),
            ("future".to_string(), "invalid++".to_string()),
        ]);
        let enabled = BTreeMap::from([("toto".to_string(), false)]);
        let active = super::filter_conflicting_globals("Ctrl+Alt+Space", &shortcuts, &enabled, &[]);
        assert!(!active.contains_key(&Owner::Tool("toto".into())));
        assert!(!active.contains_key(&Owner::Tool("future".into())));
        assert_eq!(active.get(&Owner::Tool("json".into())).map(String::as_str), Some("Alt+J"));
    }

    #[test]
    fn failed_registration_tracks_actual_state_and_restores_previous_binding() {
        let previous = BTreeMap::from([(Owner::App, "Ctrl+Alt+Space".into())]);
        let desired = BTreeMap::from([(Owner::App, "Ctrl+Alt+Y".into())]);
        let mut actual = previous.clone();
        let mut operations = Vec::new();
        assert!(super::reconcile_registrations(&mut actual, &desired, |value, enable| {
            operations.push((value.to_owned(), enable));
            if enable { Err("occupied".into()) } else { Ok(()) }
        }).is_err());
        assert!(actual.is_empty());
        super::reconcile_registrations(&mut actual, &previous, |value, enable| {
            operations.push((value.to_owned(), enable));
            Ok(())
        }).unwrap();
        assert_eq!(actual, previous);
        assert_eq!(operations, [("Ctrl+Alt+Space".into(), false), ("Ctrl+Alt+Y".into(), true), ("Ctrl+Alt+Space".into(), true)]);
        assert!(super::reconcile_registrations(&mut actual, &desired, |_, _| Err("cannot unregister".into())).is_err());
        assert_eq!(actual, previous);
    }

    #[test]
    fn tool_close_command_cannot_destroy_main_window() {
        assert!(validate_closable_window_label("main").is_err());
        for label in ["builtin:design-system:main", "builtin:json:main", "builtin:toto:main", "settings"] {
            assert!(validate_closable_window_label(label).is_ok());
        }
    }

    #[test]
    fn closing_last_window_keeps_background_but_explicit_exit_is_allowed() {
        assert!(should_keep_running_without_windows(None));
        assert!(!should_keep_running_without_windows(Some(0)));
        assert!(!should_keep_running_without_windows(Some(1)));
    }

    #[test]
    fn native_tray_actions_match_menu_ids() {
        assert_eq!(tray_action("show"), Some(TrayAction::Show));
        assert_eq!(tray_action("settings"), Some(TrayAction::Settings));
        assert_eq!(tray_action("exit"), Some(TrayAction::Exit));
        assert_eq!(tray_action("unknown"), None);
    }

}

#[cfg(windows)]
fn disable_form_history(webview: tauri::Webview) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings4;
    use windows_core::Interface;

    if let Err(error) = webview.with_webview(|view| {
        // SAFETY: Tauri runs this callback on the WebView2 controller's UI thread.
        let settings = unsafe {
            view.controller().CoreWebView2()
                .and_then(|core| core.Settings())
                .and_then(|settings| settings.cast::<ICoreWebView2Settings4>())
        };
        match settings {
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
        log::warn!("无法配置 WebView2 表单设置：{error}");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    assert_eq!(context.config().identifier, ENV.identifier(), "构建渠道与应用标识不匹配");
    let mut builder = tauri::Builder::default()
        .on_window_event(|window, event| {
            // Wry routes drops on a WebviewWindow's main webview to its window.
            if let WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                tool_file_transfer::record_drop(window, paths);
            }
            if matches!(event, WindowEvent::Destroyed)
                && let Some(readers) = window.app_handle().try_state::<connections::MysqlReaders>()
            {
                readers.release_window(window.label());
            }
            if window.label() == "settings" && matches!(event, WindowEvent::Destroyed) {
                if let Some(capture) = window.app_handle().try_state::<ShortcutCapture>() {
                    if let Ok(mut current) = capture.0.lock() { *current = None; }
                }
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                if matches!(window.label(), "main" | "settings")
                    || builtin_tools::window_identity(window.label()).is_some()
                {
                    api.prevent_close();
                    if let Err(error) = window.app_handle().emit_to(window.label(), "app:request-tool-window-close", ()) {
                        log::error!("无法请求工具窗口安全关闭 {}：{error}", window.label());
                    }
                }
                if let Some(store) = window.app_handle().try_state::<WindowPositionStore>() {
                    if let Ok(mut positions) = store.0.lock() {
                        if let Some(entry) = positions.get_mut(window.label()) {
                            entry.maximized = window.is_maximized().unwrap_or(false);
                        }
                    }
                }
            }
            if let WindowEvent::Moved(position) = event {
                if window.label() != "main"
                    && !builtin_tools::window_spec(window.label()).is_some_and(|spec| spec.temporary)
                    && let Some(store) = window.app_handle().try_state::<WindowPositionStore>() {
                    if let Ok(mut positions) = store.0.lock() {
                        let scale = window.scale_factor().unwrap_or(1.0);
                        if !window.is_maximized().unwrap_or(false) {
                            let entry = positions.entry(window.label().to_string()).or_insert(
                                WindowPosition {
                                    x: 0.0,
                                    y: 0.0,
                                    width: None,
                                    height: None,
                                    maximized: false,
                                },
                            );
                            entry.x = position.x as f64 / scale;
                            entry.y = position.y as f64 / scale;
                        }
                    }
                }
            }
            if let WindowEvent::Resized(size) = event {
                if window.label() != "main" && !window.is_maximized().unwrap_or(false)
                    && !window.is_minimized().unwrap_or(false)
                    && !builtin_tools::window_spec(window.label()).is_some_and(|spec| spec.temporary)
                {
                    if let (Some(store), Ok(position), Ok(scale)) = (
                        window.app_handle().try_state::<WindowPositionStore>(),
                        window.outer_position(),
                        window.scale_factor(),
                    ) {
                        if let Ok(mut positions) = store.0.lock() {
                            let entry = positions.entry(window.label().to_string()).or_insert(
                                WindowPosition {
                                    x: position.x as f64 / scale,
                                    y: position.y as f64 / scale,
                                    width: None,
                                    height: None,
                                    maximized: false,
                                },
                            );
                            entry.width = Some(size.width as f64 / scale);
                            entry.height = Some(size.height as f64 / scale);
                        }
                    }
                }
            }
        })
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            show_main(app);
        }))
        .plugin(tauri::plugin::Builder::<tauri::Wry>::new("form-history")
            .on_webview_ready(|_webview| {
                #[cfg(windows)]
                disable_form_history(_webview);
            })
            .build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init());
    if ENV.production() {
        builder = builder
            .plugin(tauri_plugin_updater::Builder::new().pubkey(update_check::public_key()).build())
            .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None));
    }
    builder
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if app.state::<tool_close::ToolCloseChecks>().is_busy() { return; }
                    if event.state() == ShortcutState::Pressed {
                        let shortcut = shortcut.to_string();
                        let Some(status) = app.try_state::<LauncherShortcutStatus>() else {
                            return;
                        };
                        let Ok(registered) = status.snapshot() else { return; };
                        let Some((owner, value)) = registered.iter().find(|(_, value)| shortcuts_match(value, &shortcut)) else { return; };
                        let recording = app.state::<ShortcutCapture>().0.lock().map(|current| current.is_some()).unwrap_or(false)
                            && app.get_webview_window("settings").is_some_and(|window| window.is_focused().unwrap_or(false));
                        if recording {
                            if let Err(error) = app.emit_to("settings", "app:shortcut-captured", value) {
                                log::error!("无法发送录入的快捷键：{error}");
                            }
                            return;
                        }
                        if SETTINGS_TRANSACTION_LOCK.try_lock().is_err() { return; }
                        if let Owner::Tool(tool) = owner.clone() {
                            let app = app.clone();
                            std::thread::spawn(move || {
                                if let Err(error) = request_tool_window(&app, &tool) {
                                    let message = format!("无法通过快捷键打开工具 {tool}：{error}");
                                    if let Err(reason) = update_check::notify_issue(app.clone(), message) {
                                        log::error!("无法显示工具启动错误：{reason}");
                                    }
                                }
                            });
                        } else { show_main_from(app,"shortcut"); }
                    }
                })
                .build(),
        )
        .manage(ShortcutCapture::default())
        .manage(tool_close::ToolCloseChecks::default())
        .manage(window_ready::WindowReady::default())
        .manage(LauncherPositionStore::default())
        .manage(Arc::new(tray_open_gate::TrayOpenGate::default()))
        .manage(window_operations::WindowOperations::new(["main".into(), "settings".into()]))
        .manage(tool_background::Backgrounds::default())
        .manage(connections::Connections::default())
        .manage(connections::MysqlReaders::default())
        .manage(tool_file_transfer::ToolFileDrops::default())
        .manage(update_check::UpdateOperation::default())
        .manage(update_check::UpdateCheckState::default())
        .invoke_handler(tauri::generate_handler![
            update_check::check_for_updates,
            update_check::get_update_status,
            update_check::notify_issue,
            update_check::install_update,
            tool_background::run_tool_request,
            tool_windows::read_builtin_window_data,
            connections::save_mysql_connection,
            connections::profiles::list_mysql_profiles,
            connections::profiles::save_mysql_profile,
            connections::profiles::delete_mysql_profile,
            connections::profiles::reveal_mysql_password,
            connections::profiles::test_mysql_profile,
            connections::metadata::open_mysql_reader,
            connections::certificates::commit_mysql_connections,
            tool_directories::choose_tool_directory,
            tool_directories::tool_directory_operation,
            connections::metadata::read_mysql_metadata,
            connections::metadata::close_mysql_reader,
            external_files::choose_external_file,
            tool_documents::read_tool_document,
            tool_documents::write_tool_document,
            tool_documents::delete_tool_document,
            unified_config::read_tool_config,
            unified_config::update_tool_config,
            tool_documents::list_tool_files,
            tool_documents::move_tool_file,
            tool_file_transfer::choose_tool_import_files,
            tool_file_transfer::export_tool_text,
            tool_file_transfer::read_tool_file_drop,
            tool_file_transfer::copy_tool_file,
            tool_windows::open_builtin_window,
            logging::open_log_directory,
            logging::log_frontend_error,
            logging::log_frontend_events,
            logging::diagnostics,
            logging::log_directory_path,
            holidays::holiday_snapshot,
            holidays::holiday_set_overrides,
            holidays::holiday_toggle_overrides,
            holidays::holiday_fetch,
            get_time_context,
            restart_for_data_root,
            open_data_directory,
            load_app_settings,
            load_settings_page_settings,
            save_app_settings,
            get_window_shortcuts,
            get_registered_shortcuts,
            set_shortcut_capture,
            set_pending_data_root,
            set_tool_enabled,
            hide_main_window,
            show_main_window,
            open_settings_window_command,
            close_window_command,
            complete_tool_close_check,
            remember_window_position,
            open_registered_tool_window,
            complete_window_ready,
            report_window_readiness,
        ])
        .setup(|app| {
            use tauri_plugin_dialog::DialogExt;
            let startup_error = |message: String| {
                app.dialog().message(&message).title(ENV.title("JuJu 启动失败"))
                    .kind(tauri_plugin_dialog::MessageDialogKind::Error).blocking_show();
                std::io::Error::other(message)
            };
            app.manage(app_paths::AppPaths::initialize().map_err(startup_error)?);
            logging::initialize(app.handle());
            app.manage(WindowPositionStore::default());
            let settings = AppSettings::startup_check(app.handle()).map_err(startup_error)?;
            build_tray(app)?;
            logging::configure(&settings);
            holidays::start_background(app.handle());
            if ENV.production() {
                let autostart = app.autolaunch();
                let autostart_enabled = autostart.is_enabled().map_err(std::io::Error::other)?;
                if settings.start_at_login && !autostart_enabled {
                    autostart.enable().map_err(std::io::Error::other)?;
                } else if !settings.start_at_login && autostart_enabled {
                    autostart.disable().map_err(std::io::Error::other)?;
                }
            }
            let desired = shortcut_policy(app.handle(), &settings)
                .unwrap_or_else(|error| {
                    log::warn!("无法安全检查快捷键，跳过全局快捷键注册：{error}");
                    BTreeMap::new()
                });
            let registered = desired.into_iter().filter(|(_, shortcut)| {
                match app.global_shortcut().register(shortcut.as_str()) {
                    Ok(()) => true,
                    Err(error) => {
                        log::warn!("系统无法注册快捷键 {shortcut}：{error}");
                        false
                    }
                }
            }).collect();
            app.manage(LauncherShortcutStatus(Mutex::new(registered)));
            for tool in builtin_tools::TOOLS.iter().filter(|tool| settings.tool_enabled.get(&tool.id) != Some(&false)) {
                if let Err(error) = app.state::<tool_background::Backgrounds>().start_initial(app.handle(), tool) {
                    log::error!("工具后台启动失败 工具={} 错误={error}", tool.id);
                }
            }

            if !settings.start_minimized { show_main_from(app.handle(),"startup"); }

            if ENV.production() && settings.auto_check_updates {
                update_check::start_automatic_check(app.handle().clone());
            }
            Ok(())
        })
        .build(context)
        .expect("error while building juju desktop application")
        .run(|_app, event| {
            if matches!(event, tauri::RunEvent::Exit) { logging::shutdown(); }
            if let tauri::RunEvent::ExitRequested { code, api, .. } = event {
                if should_keep_running_without_windows(code) {
                    api.prevent_exit();
                }
            }
        });
}

fn should_keep_running_without_windows(code: Option<i32>) -> bool {
    code.is_none()
}
