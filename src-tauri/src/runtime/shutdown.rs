use crate::{
    background, config::SETTINGS_TRANSACTION_LOCK, windows::management::show_main,
    windows::tool_close,
};
use tauri::AppHandle;
use tauri::Emitter;
use tauri::Manager;

pub(crate) fn active_tool_window_labels(app: &AppHandle) -> Vec<String> {
    let mut labels: Vec<_> = app
        .webview_windows()
        .keys()
        .filter(|label| !matches!(label.as_str(), "main" | "settings"))
        .cloned()
        .collect();
    labels.sort();
    labels
}

pub(crate) fn prepare_tool_windows_for_exit(app: &AppHandle) -> Result<bool, String> {
    let labels = active_tool_window_labels(app);
    let checks = app.state::<tool_close::ToolCloseChecks>();
    tool_close::apply_after_checks(
        || {
            tool_close::check_in_order(
                &labels,
                |label| checks.check_window(app, label, "exit"),
                || active_tool_window_labels(app),
            )
        },
        || Ok(()),
    )
}

#[tauri::command]
pub(crate) async fn restart_for_data_root(window: tauri::WebviewWindow) -> Result<bool, String> {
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
            background::stop_all(&app)?;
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

pub(crate) fn exit_app(app: &AppHandle) {
    if !app.state::<tool_close::ToolCloseChecks>().begin_exit() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = app.emit("app:exit-check-started", ());
        let checks = app.state::<tool_close::ToolCloseChecks>();
        let result = (|| {
            drop(
                SETTINGS_TRANSACTION_LOCK
                    .try_lock()
                    .map_err(|_| "设置正在更新，请稍后重试。")?,
            );
            let ready = prepare_tool_windows_for_exit(&app)?;
            if ready {
                background::stop_all(&app)?;
            }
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
