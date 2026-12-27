use crate::{
    background, config::SETTINGS_TRANSACTION_LOCK, config::settings::AppSettings,
    config::shortcuts::LauncherShortcutStatus, config::shortcuts::shortcut_policy,
    registry::builtin_tools, windows::tool_close, windows::window_operations,
};
use std::collections::HashMap;
use tauri::AppHandle;
use tauri::Emitter;
use tauri::Manager;

fn tool_window_labels(app: &AppHandle, id: &str) -> Vec<String> {
    let mut labels: Vec<_> = app
        .webview_windows()
        .keys()
        .filter(|label| builtin_tools::window_identity(label).is_some_and(|(owner, _)| owner == id))
        .cloned()
        .collect();
    labels.sort();
    labels
}

struct CloseWindowState {
    visible: bool,
    minimized: bool,
    focused: bool,
}

fn capture_close_window_state(app: &AppHandle, label: &str) -> Result<CloseWindowState, String> {
    let window = app
        .get_webview_window(label)
        .ok_or_else(|| format!("窗口不存在：{label}"))?;
    Ok(CloseWindowState {
        visible: window.is_visible().map_err(|error| error.to_string())?,
        minimized: window.is_minimized().map_err(|error| error.to_string())?,
        focused: window.is_focused().map_err(|error| error.to_string())?,
    })
}

fn restore_close_window_state(
    app: &AppHandle,
    label: &str,
    state: &CloseWindowState,
) -> Result<(), String> {
    let window = app
        .get_webview_window(label)
        .ok_or_else(|| format!("窗口已不存在：{label}"))?;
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
    if builtin_tools::get(id).is_none() {
        return Err("未知工具。".into());
    }
    let backgrounds = app.state::<background::Backgrounds>();
    let start = || builtin.map_or(Ok(()), |tool| backgrounds.start(app, tool));
    let checks = app.state::<tool_close::ToolCloseChecks>();
    if !checks.begin_exit() {
        return Err("另一个关闭或停用操作正在进行。".into());
    }
    let _ = app.emit("app:exit-check-started", ());
    let result = (|| {
        let previous = AppSettings::load(app)?;
        if previous.tool_enabled.get(id).copied().unwrap_or(true) == enabled {
            return Ok(previous);
        }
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
                let _guard = SETTINGS_TRANSACTION_LOCK
                    .lock()
                    .map_err(|_| "设置正在更新，请稍后重试。")?;
                let current = AppSettings::load(app)?;
                let mut next = current.clone();
                next.tool_enabled.insert(id.into(), enabled);
                shortcuts.replace(app, &shortcut_policy(app, &next)?)?;
                AppSettings::save(app, &current, &next)?;
                settings_committed = true;
            }
            if enabled
                && builtin.is_some_and(|tool| {
                    tool.background_start == builtin_tools::BackgroundStart::Startup
                })
            {
                start()?;
            }
            if !enabled {
                tool_close::destroy_in_order(
                    &labels,
                    |label| {
                        let window = app
                            .get_webview_window(label)
                            .ok_or_else(|| "窗口已不存在。".to_string())?;
                        window.destroy().map_err(|error| error.to_string())?;
                        if let Err(error) = app
                            .state::<window_operations::WindowOperations>()
                            .clear(label)
                        {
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
            if enabled && let Err(reason) = backgrounds.stop(id) {
                failures.push(reason);
            }
            if let Err(reason) = (|| {
                let _guard = SETTINGS_TRANSACTION_LOCK
                    .lock()
                    .map_err(|_| "设置正在更新，请稍后重试。")?;
                let current = AppSettings::load(app)?;
                let mut restored = current.clone();
                if settings_committed {
                    restored.tool_enabled.insert(id.into(), !enabled);
                    AppSettings::save(app, &current, &restored)?;
                }
                shortcuts.replace(app, &shortcut_policy(app, &restored)?)
            })() {
                failures.push(reason);
            }
            if !enabled && let Err(reason) = start() {
                failures.push(reason);
            }
            return if failures.is_empty() {
                Err(error)
            } else {
                Err(format!("{error}；回滚失败：{}", failures.join("；")))
            };
        }
        log::info!(
            "设置变更 项=toolEnabled.{id} 原值={} 新值={enabled}",
            !enabled
        );
        let saved = AppSettings::load(app)?;
        crate::windows::resources::configure(app, &saved);
        let _ = app.emit("app:settings-changed", saved.clone());
        Ok(saved)
    })();
    let _ = app.emit("app:exit-check-cancelled", ());
    checks.end_exit();
    result
}

#[tauri::command]
pub(crate) async fn set_tool_enabled(
    window: tauri::WebviewWindow,
    id: String,
    enabled: bool,
) -> Result<AppSettings, String> {
    if window.label() != "settings" {
        return Err("只能在设置窗口启用或停用工具。".into());
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || change_tool_enabled(&app, &id, enabled))
        .await
        .map_err(|error| error.to_string())?
}
