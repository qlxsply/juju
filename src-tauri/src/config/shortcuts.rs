use crate::{
    config::config_reconcile::Owner, config::settings::AppSettings, config::unified_config,
    registry::builtin_tools, runtime::app_environment::ENV,
};
use serde::Serialize;
use std::collections::BTreeMap;
use std::sync::Mutex;
use tauri::Manager;
use tauri::{AppHandle, State};
use tauri_plugin_global_shortcut::GlobalShortcutExt;
use tauri_plugin_global_shortcut::Shortcut;

type Registrations = BTreeMap<Owner, String>;

#[derive(Default)]
pub(crate) struct LauncherShortcutStatus(pub(crate) Mutex<Registrations>);

impl LauncherShortcutStatus {
    pub(crate) fn snapshot(&self) -> Result<Registrations, String> {
        self.0
            .lock()
            .map(|state| state.clone())
            .map_err(|_| "快捷键状态不可用。".into())
    }

    pub(crate) fn replace(&self, app: &AppHandle, next: &Registrations) -> Result<(), String> {
        let previous = self.snapshot()?;
        let mut actual = previous.clone();
        let modify = |actual: &mut Registrations, desired: &Registrations| {
            reconcile_registrations(actual, desired, |value, enabled| {
                let host = app.global_shortcut();
                if enabled {
                    host.register(value)
                } else {
                    host.unregister(value)
                }
                .map_err(|error| {
                    format!(
                        "系统{}快捷键 {value} 失败：{error}",
                        if enabled { "注册" } else { "注销" }
                    )
                })
            })
        };
        let result =
            modify(&mut actual, next).or_else(|error| match modify(&mut actual, &previous) {
                Ok(()) => Err(error),
                Err(rollback) => Err(format!("{error}；恢复系统快捷键失败：{rollback}")),
            });
        *self.0.lock().map_err(|_| "快捷键状态不可用。")? = actual;
        result
    }
}

pub(crate) fn reconcile_registrations(
    actual: &mut Registrations,
    desired: &Registrations,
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
pub(crate) struct ShortcutCapture(pub(crate) Mutex<Option<String>>);

pub(crate) fn update_shortcut_capture(
    current: &mut Option<String>,
    enabled: bool,
    session: String,
) {
    if enabled {
        *current = Some(session);
    } else if current.as_deref() == Some(&session) {
        *current = None;
    }
}

#[tauri::command]
pub(crate) fn set_shortcut_capture(
    window: tauri::WebviewWindow,
    capture: State<'_, ShortcutCapture>,
    enabled: bool,
    session: String,
) -> Result<(), String> {
    if window.label() != "settings" {
        return Err("只能在设置窗口录入快捷键。".into());
    }
    if session.is_empty() || session.len() > 128 {
        return Err("无效的快捷键录入会话。".into());
    }
    let mut current = capture.0.lock().map_err(|_| "快捷键录入状态不可用。")?;
    update_shortcut_capture(&mut current, enabled, session);
    Ok(())
}

fn is_known_tool(id: &str) -> bool {
    builtin_tools::get(id).is_some()
}

pub(crate) fn normalize_shortcut(shortcut: &str) -> String {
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

pub(crate) fn shortcuts_match(left: &str, right: &str) -> bool {
    match (
        normalize_shortcut(left).parse::<Shortcut>(),
        normalize_shortcut(right).parse::<Shortcut>(),
    ) {
        (Ok(left), Ok(right)) => left == right,
        _ => false,
    }
}

pub(crate) fn filter_conflicting_globals(
    launcher: &str,
    all_tools: &BTreeMap<String, String>,
    enabled: &BTreeMap<String, bool>,
    windows: &[String],
) -> Registrations {
    let globals: Vec<(Owner, &str)> = std::iter::once((Owner::App, launcher))
        .chain(
            all_tools
                .iter()
                .filter(|(id, value)| {
                    is_known_tool(id)
                        && !value.trim().is_empty()
                        && !value.eq_ignore_ascii_case("none")
                })
                .map(|(id, value)| (Owner::Tool(id.clone()), value.as_str())),
        )
        .collect();
    globals
        .iter()
        .filter(|(owner, value)| {
            let active = match owner {
                Owner::App => true,
                Owner::Tool(id) => enabled.get(id).copied().unwrap_or(true),
            };
            active
                && !windows.iter().any(|key| shortcuts_match(key, value))
                && !globals.iter().any(|(other_owner, other)| {
                    other_owner != owner && shortcuts_match(other, value)
                })
        })
        .map(|(owner, value)| (owner.clone(), normalize_shortcut(value)))
        .collect()
}

#[derive(Serialize)]
pub(crate) struct WindowShortcut {
    pub(crate) label: String,
    pub(crate) value: String,
}

fn window_shortcuts(
    app: &AppHandle,
    settings: &AppSettings,
) -> Result<Vec<WindowShortcut>, String> {
    let mut windows: Vec<WindowShortcut> = settings
        .tool_keys
        .iter()
        .filter_map(|(id, value)| {
            builtin_tools::get(id).map(|tool| WindowShortcut {
                label: format!("{}主界面快捷键", tool.title),
                value: value.clone(),
            })
        })
        .collect();
    windows.extend(
        app.state::<unified_config::UnifiedConfig>()
            .window_shortcuts()?,
    );
    Ok(windows)
}

#[tauri::command]
pub(crate) fn get_window_shortcuts(
    window: tauri::WebviewWindow,
) -> Result<Vec<WindowShortcut>, String> {
    if window.label() != "settings" {
        return Err("只能在设置窗口读取快捷键列表。".into());
    }
    let app = window.app_handle();
    window_shortcuts(app, &AppSettings::load(app)?)
}

pub(crate) fn shortcut_policy(
    app: &AppHandle,
    settings: &AppSettings,
) -> Result<Registrations, String> {
    if !ENV.global_shortcuts() {
        return Ok(Registrations::new());
    }
    let windows = window_shortcuts(app, settings)?
        .into_iter()
        .map(|entry| entry.value)
        .collect::<Vec<_>>();
    Ok(filter_conflicting_globals(
        &settings.leader_shortcut,
        &settings.tool_global_shortcuts,
        &settings.tool_enabled,
        &windows,
    ))
}

// Called with SETTINGS_TRANSACTION_LOCK held after a window shortcut changes.
pub(crate) fn refresh_shortcut_registrations(app: &AppHandle) -> Result<(), String> {
    let settings = AppSettings::load(app)?;
    app.state::<LauncherShortcutStatus>()
        .replace(app, &shortcut_policy(app, &settings)?)
}

#[tauri::command]
pub(crate) fn get_registered_shortcuts(
    window: tauri::WebviewWindow,
) -> Result<Vec<WindowShortcut>, String> {
    if window.label() != "settings" {
        return Err("只能在设置窗口读取快捷键状态。".into());
    }
    Ok(window
        .state::<LauncherShortcutStatus>()
        .snapshot()?
        .into_iter()
        .map(|(owner, value)| {
            let label = match owner {
                Owner::App => "launcher".into(),
                Owner::Tool(id) => format!("tool:{id}"),
            };
            WindowShortcut { label, value }
        })
        .collect())
}
