use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::{Update, UpdaterExt};

/// The same checked-in key is embedded in the app and used by release verification.
pub fn public_key() -> &'static str {
    include_str!("../../../juju.key.pub").trim()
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

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    checking: bool,
    checked: bool,
    version: Option<String>,
    latest_version: Option<String>,
}

#[derive(Default)]
pub struct UpdateCheckState {
    status: Mutex<UpdateStatus>,
    notification: Mutex<()>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct NotifiedVersions {
    versions: BTreeSet<String>,
}

fn reserve_notification(path: &std::path::Path, version: &str) -> Result<bool, String> {
    let mut state: NotifiedVersions = match crate::filesystem::file_io::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|error| error.to_string())?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => NotifiedVersions::default(),
        Err(error) => return Err(error.to_string()),
    };
    if !state.versions.insert(version.to_string()) {
        return Ok(false);
    }
    let bytes = serde_json::to_vec_pretty(&state).map_err(|error| error.to_string())?;
    crate::filesystem::file_io::write_atomic(path, bytes).map_err(|error| error.to_string())?;
    Ok(true)
}

fn release_notification(path: &std::path::Path, version: &str) -> Result<(), String> {
    let bytes = crate::filesystem::file_io::read(path).map_err(|error| error.to_string())?;
    let mut state: NotifiedVersions =
        serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    state.versions.remove(version);
    let bytes = serde_json::to_vec_pretty(&state).map_err(|error| error.to_string())?;
    crate::filesystem::file_io::write_atomic(path, bytes).map_err(|error| error.to_string())
}

fn send_update_notification(app: &AppHandle, version: &str) -> Result<(), String> {
    let state = app.state::<UpdateCheckState>();
    let _guard = state.notification.lock().map_err(|_| "通知状态不可用。")?;
    let directory = app
        .state::<crate::runtime::app_paths::AppPaths>()
        .updater_dir()?;
    let path = directory.join("update-notifications.json");
    if reserve_notification(&path, version)? {
        if let Err(error) = app
            .notification()
            .builder()
            .title("JuJu 发现新版本")
            .body(format!("发现新版本 v{version}，请在“更新与版本”中查看。"))
            .show()
        {
            if let Err(rollback) = release_notification(&path, version) {
                log::error!("更新通知记录回滚失败 版本={version}: {rollback}");
            }
            return Err(error.to_string());
        }
        log::info!("提醒展示 类型=系统更新 名称=juju新版本 版本={version}");
        log::debug!(
            "提醒详情 标题=juju 发现新版本 内容=发现新版本 v{version}，请在“更新与版本”中查看。"
        );
    } else {
        log::debug!("提醒跳过 类型=系统更新 版本={version} 原因=已记录");
    }
    Ok(())
}

#[tauri::command]
pub fn get_update_status(app: AppHandle) -> Result<UpdateStatus, String> {
    let state = app.state::<UpdateCheckState>();
    let status = state.status.lock().map_err(|_| "更新状态不可用。")?.clone();
    Ok(status)
}

#[tauri::command]
pub fn notify_issue(app: AppHandle, message: String) -> Result<(), String> {
    log::warn!("系统问题通知：{message}");
    app.notification()
        .builder()
        .title(crate::runtime::app_environment::ENV.title("JuJu"))
        .body(message)
        .show()
        .map_err(|error| error.to_string())?;
    log::info!("提醒展示 类型=系统错误 名称=juju");
    Ok(())
}

pub fn start_automatic_check(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        match check_for_updates(app.clone()).await {
            Ok(Some(update)) => {
                if let Err(error) = send_update_notification(&app, &update.version) {
                    log::error!("更新通知失败 版本={}: {error}", update.version);
                }
            }
            Ok(None) => log::debug!("启动更新检查 未发现新版本"),
            Err(error) => log::error!("启动更新检查失败: {error}"),
        }
    });
}

fn trusted_release_url(url: &reqwest::Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("github.com")
        && url.path().starts_with("/qlxsply/juju/releases/download/")
        && url.username().is_empty()
        && url.password().is_none()
}

async fn get_update(app: &AppHandle) -> Result<Option<Update>, String> {
    let update = app
        .updater_builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|error| format!("无法初始化更新检查：{error}"))?
        .check()
        .await
        .map_err(|error| format!("检查更新失败：{error}"))?;
    if let Some(update) = &update {
        let url = &update.download_url;
        if !trusted_release_url(url) {
            return Err("更新包地址不是可信的 juju GitHub Release。".into());
        }
    }
    Ok(update)
}

// Tauri returns None when the published version is not newer. Read the
// manifest only in that case so the settings page can still show its version.
async fn published_version() -> Option<String> {
    let response = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|error| log::error!("初始化版本清单查询失败：{error}"))
        .ok()?
        .get("https://github.com/qlxsply/juju/releases/latest/download/latest.json")
        .send()
        .await
        .map_err(|error| log::error!("获取版本清单失败：{error}"))
        .ok()?
        .error_for_status()
        .map_err(|error| log::error!("版本清单请求失败：{error}"))
        .ok()?;
    let manifest: serde_json::Value = response
        .json()
        .await
        .map_err(|error| log::error!("解析版本清单失败：{error}"))
        .ok()?;
    let result = parse_published_version(&manifest);
    if result.is_none() {
        log::error!("版本清单缺少有效版本");
    }
    result
}

fn parse_published_version(manifest: &serde_json::Value) -> Option<String> {
    let version = manifest.get("version")?.as_str()?;
    semver::Version::parse(version).ok()?;
    Some(version.to_string())
}

#[cfg(test)]
mod tests {
    use super::{
        parse_published_version, public_key, release_notification, reserve_notification,
        trusted_release_url,
    };
    use base64::{Engine, engine::general_purpose::STANDARD};
    use minisign_verify::PublicKey;

    #[test]
    fn public_key_has_valid_minisign_format() {
        let decoded = String::from_utf8(STANDARD.decode(public_key()).unwrap()).unwrap();
        assert!(PublicKey::decode(&decoded).is_ok());
    }

    #[test]
    fn update_download_must_use_official_https_release() {
        assert!(trusted_release_url(
            &"https://github.com/qlxsply/juju/releases/download/juju_v1.2.3/juju.exe"
                .parse()
                .unwrap()
        ));
        for url in [
            "http://github.com/qlxsply/juju/releases/download/x/a",
            "https://evil.example/qlxsply/juju/releases/download/x/a",
            "https://github.com/else/juju/releases/download/x/a",
            "https://attacker@github.com/qlxsply/juju/releases/download/x/a",
        ] {
            assert!(!trusted_release_url(&url.parse().unwrap()));
        }
    }

    #[test]
    fn notification_versions_persist_and_remain_distinct() {
        let root = std::env::temp_dir().join(format!("juju-update-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("notifications.json");
        assert!(reserve_notification(&path, "3.0.1").unwrap());
        assert!(!reserve_notification(&path, "3.0.1").unwrap());
        assert!(reserve_notification(&path, "3.0.2").unwrap());
        assert!(!reserve_notification(&path, "3.0.1").unwrap());
        release_notification(&path, "3.0.2").unwrap();
        assert!(reserve_notification(&path, "3.0.2").unwrap());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn published_version_requires_a_valid_semver() {
        assert_eq!(
            parse_published_version(&serde_json::json!({"version":"3.0.1"})).as_deref(),
            Some("3.0.1")
        );
        assert_eq!(
            parse_published_version(&serde_json::json!({"version":"invalid"})),
            None
        );
        assert_eq!(parse_published_version(&serde_json::json!({})), None);
    }
}

#[tauri::command]
pub async fn check_for_updates(app: AppHandle) -> Result<Option<AvailableVersion>, String> {
    if !crate::runtime::app_environment::ENV.production() {
        return Err("开发版不支持在线更新。".into());
    }
    let state = app.state::<UpdateCheckState>();
    {
        let mut status = state.status.lock().map_err(|_| "更新状态不可用。")?;
        if status.checking {
            return Err("更新检查正在进行。".into());
        }
        status.checking = true;
        let _ = app.emit("app:update-status", status.clone());
    }
    let result = get_update(&app).await.map(|update| {
        update.map(|update| AvailableVersion {
            version: update.version,
        })
    });
    let latest_version = match &result {
        Ok(Some(update)) => Some(update.version.clone()),
        Ok(None) => published_version().await,
        Err(_) => None,
    };
    {
        let mut status = state.status.lock().map_err(|_| "更新状态不可用。")?;
        status.checking = false;
        status.checked = true;
        status.latest_version = latest_version;
        status.version = result
            .as_ref()
            .ok()
            .and_then(|update| update.as_ref().map(|update| update.version.clone()));
        let _ = app.emit("app:update-status", status.clone());
    }
    result
}

#[tauri::command]
pub async fn install_update(app: AppHandle, version: String) -> Result<(), String> {
    if !crate::runtime::app_environment::ENV.production() {
        return Err("开发版不支持在线更新。".into());
    }
    let operation = app.state::<UpdateOperation>();
    if operation
        .0
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err("更新操作正在进行。".into());
    }
    let _attempt = Attempt(&operation.0);
    let update = get_update(&app).await?.ok_or("当前没有可安装的更新。")?;
    if update.version != version {
        return Err("更新版本已变化，请重新检查。".into());
    }
    let mut downloaded = 0_u64;
    let progress_app = app.clone();
    let bytes = update
        .download(
            move |chunk, total| {
                downloaded = downloaded.saturating_add(chunk as u64);
                let _ = progress_app.emit(
                    "app:update-progress",
                    DownloadProgress { downloaded, total },
                );
            },
            || {},
        )
        .await
        .map_err(|error| format!("下载或验证更新失败：{error}"))?;

    // No installer is started before the download signature has been verified.
    let app_for_install = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let app = app_for_install;
        let checks = app.state::<crate::windows::tool_close::ToolCloseChecks>();
        if !checks.begin_exit() {
            return Err("另一个关闭或停用操作正在进行。".into());
        }
        let _ = app.emit("app:exit-check-started", ());
        let result = (|| {
            drop(
                crate::config::SETTINGS_TRANSACTION_LOCK
                    .try_lock()
                    .map_err(|_| "设置正在更新，请稍后重试。")?,
            );
            let labels = crate::runtime::shutdown::active_tool_window_labels(&app);
            if !crate::runtime::shutdown::prepare_tool_windows_for_exit(&app)? {
                return Err("更新已取消，应用将继续运行。".into());
            }
            if crate::runtime::shutdown::active_tool_window_labels(&app) != labels {
                return Err("关闭检查后工具窗口发生变化，请重新更新。".into());
            }
            let stopped = crate::background::stop_all(&app)?;
            let install = if crate::runtime::shutdown::active_tool_window_labels(&app) != labels {
                Err("关闭检查后工具窗口发生变化，请重新更新。".to_string())
            } else {
                update
                    .install(bytes)
                    .map_err(|error| format!("安装更新失败：{error}"))
            };
            if let Err(error) = install {
                return match crate::background::restart(&app, &stopped) {
                    Ok(()) => Err(error),
                    Err(rollback) => Err(format!("{error}；恢复工具后台失败：{rollback}")),
                };
            }
            Ok(())
        })();
        // Windows exits on successful install; errors must unlock surviving windows.
        let _ = app.emit("app:exit-check-cancelled", ());
        checks.end_exit();
        result
    })
    .await
    .map_err(|error| format!("更新任务失败：{error}"))?
}
