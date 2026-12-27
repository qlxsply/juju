use crate::{
    config::SETTINGS_TRANSACTION_LOCK, config::config_store, config::settings::AppSettings,
    config::shortcuts::LauncherShortcutStatus, config::shortcuts::shortcut_policy,
    config::unified_config, filesystem::file_io, logging, registry::builtin_tools,
    runtime::app_environment::ENV, runtime::data_root, windows::tool_close,
};
use tauri::AppHandle;
use tauri::Emitter;
use tauri::Manager;
use tauri_plugin_autostart::ManagerExt;

#[tauri::command]
pub(crate) async fn load_app_settings(
    app: AppHandle,
    window: tauri::WebviewWindow,
    diagnostic: Option<logging::Trace>,
) -> Result<AppSettings, String> {
    let trace = logging::Trace::from_ipc(diagnostic, window.label(), "settings.read");
    tauri::async_runtime::spawn_blocking(move || {
        let _scope = trace.enter();
        AppSettings::load(&app)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn load_settings_page_settings(
    app: AppHandle,
    window: tauri::WebviewWindow,
    diagnostic: Option<logging::Trace>,
) -> Result<AppSettings, String> {
    load_app_settings(app, window, diagnostic).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedSettings {
    settings: AppSettings,
    unsynced_windows: Vec<String>,
    reload_error: Option<String>,
}

#[tauri::command]
pub(crate) async fn save_app_settings(
    window: tauri::WebviewWindow,
    diagnostic: Option<logging::Trace>,
    changes: serde_json::Map<String, serde_json::Value>,
    config_revision: String,
    shortcuts_revision: String,
) -> Result<SavedSettings, String> {
    if window.label() != "settings" {
        return Err("只能在设置窗口修改应用设置。".into());
    }
    let app = window.app_handle().clone();
    let trace = logging::Trace::from_ipc(diagnostic, window.label(), "settings.save");
    tauri::async_runtime::spawn_blocking(move || {
        let _scope = trace.enter();
        commit_app_settings(&app, changes, config_revision, shortcuts_revision)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn commit_app_settings(
    app: &AppHandle,
    changes: serde_json::Map<String, serde_json::Value>,
    config_revision: String,
    shortcuts_revision: String,
) -> Result<SavedSettings, String> {
    let _settings_guard = SETTINGS_TRANSACTION_LOCK
        .try_lock()
        .map_err(|_| "设置正在更新，请稍后重试。")?;
    if app.state::<tool_close::ToolCloseChecks>().is_busy() {
        return Err("正在退出或停用工具，请稍后重试。".into());
    }
    let previous = AppSettings::load(app)?;
    if !ENV.production()
        && (changes.contains_key("startAtLogin") || changes.contains_key("autoCheckUpdates"))
    {
        return Err("开发版不支持开机启动和自动更新。".into());
    }
    let mut settings = previous.with_changes(changes, config_revision, shortcuts_revision)?;
    let service = app.state::<unified_config::UnifiedConfig>();
    let Some((file, revision, changes)) =
        AppSettings::prepare_save(&service, &previous, &settings)?
    else {
        return Ok(SavedSettings {
            settings: previous,
            unsynced_windows: Vec::new(),
            reload_error: None,
        });
    };
    let status = app.state::<LauncherShortcutStatus>();
    let registered = status.snapshot()?;
    if file == config_store::ConfigFile::Shortcuts {
        if let Err(error) = status.replace(app, &shortcut_policy(app, &settings)?) {
            let _ = app.emit("app:shortcut-registration-error", &error);
            return Err(error);
        }
    }
    let change_autostart = ENV.production() && previous.start_at_login != settings.start_at_login;
    let set_autostart = |enabled| {
        if enabled {
            app.autolaunch().enable()
        } else {
            app.autolaunch().disable()
        }
    };
    let prior_autostart = if change_autostart {
        let enabled = app
            .autolaunch()
            .is_enabled()
            .map_err(|error| error.to_string())?;
        set_autostart(settings.start_at_login).map_err(|error| error.to_string())?;
        Some(enabled)
    } else {
        None
    };
    let written = service
        .update_changes(file, &revision, &changes)
        .map_err(|error| {
            if let Some(enabled) = prior_autostart
                && let Err(rollback) = set_autostart(enabled)
            {
                return format!("{error}；恢复开机启动失败：{rollback}");
            }
            match status.replace(app, &registered) {
                Ok(()) => error.to_string(),
                Err(rollback) => {
                    let error = format!("{error}；恢复系统快捷键失败：{rollback}");
                    let _ = app.emit("app:shortcut-registration-error", &error);
                    error
                }
            }
        })?;
    #[cfg(windows)]
    let unsynced = if previous.developer_mode != settings.developer_mode {
        crate::windows::developer_mode::apply(app, settings.developer_mode)
    } else {
        Vec::new()
    };
    #[cfg(not(windows))]
    let unsynced = Vec::new();
    let (saved, reload_error) = match AppSettings::load(app) {
        Ok(saved) => (saved, None),
        Err(error) => {
            log::warn!("设置已保存，重新读取失败：{error}");
            match file {
                config_store::ConfigFile::Settings => {
                    settings.config_revision = written.revision;
                    settings.shortcuts_revision = previous.shortcuts_revision;
                }
                config_store::ConfigFile::Shortcuts => {
                    settings.shortcuts_revision = written.revision;
                    settings.config_revision = previous.config_revision;
                }
            }
            (settings, Some(error))
        }
    };
    logging::configure(&saved);
    crate::windows::resources::configure(app, &saved);
    let _ = app.emit("app:log-policy", logging::policy());
    log::info!("应用配置已提交 文件={}", file.name());
    let _ = app.emit("app:settings-changed", &saved);
    Ok(SavedSettings {
        settings: saved,
        unsynced_windows: unsynced,
        reload_error,
    })
}

#[tauri::command]
pub(crate) async fn set_pending_data_root(
    window: tauri::WebviewWindow,
    pending: Option<String>,
) -> Result<(), String> {
    if window.label() != "settings" {
        return Err("只能在设置窗口修改待切换目录。".into());
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || save_pending_data_root(&app, pending.as_deref()))
        .await
        .map_err(|error| error.to_string())?
}

fn save_pending_data_root(app: &AppHandle, pending: Option<&str>) -> Result<(), String> {
    let _guard = SETTINGS_TRANSACTION_LOCK
        .try_lock()
        .map_err(|_| "设置正在更新，请稍后重试。")?;
    if app.state::<tool_close::ToolCloseChecks>().is_busy() {
        return Err("正在退出或停用工具，请稍后重试。".into());
    }
    data_root::set_pending_data_root(app, pending)?;
    match AppSettings::load(app) {
        Ok(settings) => {
            let _ = app.emit("app:settings-changed", settings);
        }
        Err(error) => log::warn!("待切换目录已保存，但无法广播设置：{error}"),
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn open_data_directory(app: AppHandle, path: String) -> Result<(), String> {
    let directory = std::path::Path::new(&path);
    let settings = AppSettings::load(&app)?;
    let root = std::path::Path::new(&settings.data_root);
    let pending = settings
        .pending_data_root
        .as_deref()
        .map(std::path::Path::new);
    let is_tool = builtin_tools::TOOLS
        .iter()
        .any(|tool| directory == root.join("tools").join(&tool.id));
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
