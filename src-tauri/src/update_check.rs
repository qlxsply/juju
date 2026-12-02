use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

/// The same checked-in key is embedded in the app and used by release verification.
pub fn public_key() -> &'static str {
    include_str!("../../juju.key.pub").trim()
}

#[derive(Default)]
pub struct UpdateOperation(AtomicBool);

struct Attempt<'a>(&'a AtomicBool);
impl Drop for Attempt<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailableVersion {
    version: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    downloaded: u64,
    total: Option<u64>,
}

fn trusted_release_url(url: &reqwest::Url) -> bool {
    url.scheme() == "https" && url.host_str() == Some("github.com")
        && url.path().starts_with("/qlxsply/juju/releases/download/")
        && url.username().is_empty() && url.password().is_none()
}

async fn get_update(app: &AppHandle) -> Result<Option<Update>, String> {
    let update = app.updater_builder()
        .timeout(Duration::from_secs(120))
        .build().map_err(|error| format!("无法初始化更新检查：{error}"))?
        .check().await.map_err(|error| format!("检查更新失败：{error}"))?;
    if let Some(update) = &update {
        let url = &update.download_url;
        if !trusted_release_url(url) {
            return Err("更新包地址不是可信的 juju GitHub Release。".into());
        }
    }
    Ok(update)
}

#[cfg(test)]
mod tests {
    use super::{public_key, trusted_release_url};
    use base64::{Engine, engine::general_purpose::STANDARD};
    use minisign_verify::PublicKey;

    #[test]
    fn public_key_has_valid_minisign_format() {
        let decoded = String::from_utf8(STANDARD.decode(public_key()).unwrap()).unwrap();
        assert!(PublicKey::decode(&decoded).is_ok());
    }

    #[test]
    fn update_download_must_use_official_https_release() {
        assert!(trusted_release_url(&"https://github.com/qlxsply/juju/releases/download/juju_v1.2.3/juju.exe".parse().unwrap()));
        for url in [
            "http://github.com/qlxsply/juju/releases/download/x/a",
            "https://evil.example/qlxsply/juju/releases/download/x/a",
            "https://github.com/else/juju/releases/download/x/a",
            "https://attacker@github.com/qlxsply/juju/releases/download/x/a",
        ] {
            assert!(!trusted_release_url(&url.parse().unwrap()));
        }
    }
}

#[tauri::command]
pub async fn check_for_updates(app: AppHandle) -> Result<Option<AvailableVersion>, String> {
    Ok(get_update(&app).await?.map(|update| AvailableVersion { version: update.version }))
}

#[tauri::command]
pub async fn install_update(app: AppHandle, version: String) -> Result<(), String> {
    let operation = app.state::<UpdateOperation>();
    if operation.0.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
        return Err("更新操作正在进行。".into());
    }
    let _attempt = Attempt(&operation.0);
    let update = get_update(&app).await?.ok_or("当前没有可安装的更新。")?;
    if update.version != version {
        return Err("更新版本已变化，请重新检查。".into());
    }
    let mut downloaded = 0_u64;
    let progress_app = app.clone();
    let bytes = update.download(
        move |chunk, total| {
            downloaded = downloaded.saturating_add(chunk as u64);
            let _ = progress_app.emit("app:update-progress", DownloadProgress { downloaded, total });
        },
        || {},
    ).await.map_err(|error| format!("下载或验证更新失败：{error}"))?;

    // No installer is started before the download signature has been verified.
    let app_for_install = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let app = app_for_install;
        let checks = app.state::<crate::tool_close::ToolCloseChecks>();
        if !checks.begin_exit() {
            return Err("另一个关闭或停用操作正在进行。".into());
        }
        let _ = app.emit("app:exit-check-started", ());
        let result = (|| {
            let _settings_guard = crate::SETTINGS_TRANSACTION_LOCK.try_lock()
                .map_err(|_| "设置正在更新，请稍后重试。")?;
            let enabled = crate::load_app_settings(app.clone())?.tool_enabled
                .get("toto").copied().unwrap_or(true);
            let labels = crate::active_tool_window_labels(&app);
            if !crate::prepare_tool_windows_for_exit(&app)? {
                return Err("更新已取消，应用将继续运行。".into());
            }
            // Drain ToTo callbacks before the final window-set check.
            if crate::active_tool_window_labels(&app) != labels {
                return Err("关闭检查后工具窗口发生变化，请重新更新。".into());
            }
            if enabled {
                if let Err(error) = crate::stop_toto_background(&app) {
                    return match crate::start_toto_background(&app, false) {
                        Ok(()) => Err(error),
                        Err(rollback) => Err(format!("{error}；恢复 ToTo 失败：{rollback}")),
                    };
                }
            }
            let install = if crate::active_tool_window_labels(&app) != labels {
                Err("关闭检查后工具窗口发生变化，请重新更新。".to_string())
            } else {
                update.install(bytes).map_err(|error| format!("安装更新失败：{error}"))
            };
            if install.is_err() && enabled {
                if let Err(error) = crate::start_toto_background(&app, false) {
                    return Err(format!("{}；恢复 ToTo 失败：{error}", install.unwrap_err()));
                }
            }
            install
        })();
        // Windows exits on successful install; errors must unlock surviving windows.
        let _ = app.emit("app:exit-check-cancelled", ());
        checks.end_exit();
        result
    }).await.map_err(|error| format!("更新任务失败：{error}"))?
}
