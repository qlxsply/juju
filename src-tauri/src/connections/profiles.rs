use super::*;
use sha2::{Digest, Sha256};
use sqlx::Connection as _;
use std::path::Path;

const PROFILE_LIMIT: u64 = 64 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Profile {
    #[serde(flatten)]
    pub config: ConnectionConfig,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    secret_id: Option<Uuid>,
}

impl Profile {
    pub fn credential(&self) -> Uuid {
        self.secret_id.unwrap_or(self.config.id)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileSummary {
    config: ConnectionConfig,
    name: String,
    revision: String,
    has_password: bool,
}

#[derive(Deserialize, Serialize)]
struct CredentialChange {
    previous: Option<Uuid>,
    replacement: Option<Uuid>,
}

fn revision(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn bytes(path: &Path) -> Result<Option<Vec<u8>>, ServiceError> {
    file_io::read_regular_limited(path, PROFILE_LIMIT).map_err(|e| e.to_string().into())
}

fn decode(bytes: &[u8], id: Uuid) -> Result<Profile, ServiceError> {
    let profile: Profile = serde_json::from_slice(bytes).map_err(|_| "连接配置无效。")?;
    if profile.config.id != id {
        return Err("连接标识不匹配。".into());
    }
    profile.config.validate()?;
    Ok(profile)
}

pub(super) fn read_at(
    path: &Path,
    id: Uuid,
    expected: Option<&str>,
) -> Result<Option<Profile>, ServiceError> {
    let current = bytes(path)?;
    if let Some(expected) = expected {
        check_revision(current.as_deref(), Some(expected))?;
    }
    current.map(|bytes| decode(&bytes, id)).transpose()
}

fn recover(path: &Path, current: Option<&Profile>) -> Result<(), ServiceError> {
    let journal = path.with_extension("pending");
    if let Some(bytes) = bytes(&journal)? {
        let change: CredentialChange =
            serde_json::from_slice(&bytes).map_err(|_| "凭据变更记录无效。")?;
        if let Some(orphan) = retired_credential(current.map(Profile::credential), change) {
            credentials::restore(orphan, None)?;
        }
        file_io::remove_file(journal).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn retired_credential(active: Option<Uuid>, change: CredentialChange) -> Option<Uuid> {
    if active == change.replacement {
        change.previous
    } else {
        change.replacement
    }
}

fn announce_change(path: &Path, change: CredentialChange) -> Result<(), ServiceError> {
    let json = serde_json::to_vec(&change).map_err(|e| e.to_string())?;
    file_io::write_atomic(path.with_extension("pending"), json).map_err(|e| e.to_string().into())
}

fn summarize(profile: Profile, bytes: &[u8]) -> Result<ProfileSummary, ServiceError> {
    Ok(ProfileSummary {
        has_password: credentials::read(profile.credential())?.is_some(),
        name: profile
            .name
            .unwrap_or_else(|| format!("{}:{}", profile.config.host, profile.config.port)),
        config: profile.config,
        revision: revision(bytes),
    })
}

fn ensure_idle(connections: &Connections, id: Uuid) -> Result<(), ServiceError> {
    if connections
        .0
        .lock()
        .map_err(|_| "连接服务不可用。")?
        .get(&id)
        .is_some_and(|connection| connection.strong_count() > 0)
    {
        return Err(ServiceError::new(
            ErrorCode::Busy,
            "连接正在使用，请先结束当前操作。",
        ));
    }
    Ok(())
}

fn check_revision(previous: Option<&[u8]>, expected: Option<&str>) -> Result<(), ServiceError> {
    if previous.map(revision).as_deref() != expected {
        return Err(ServiceError::new(
            ErrorCode::Conflict,
            "连接已变更，请重新读取。",
        ));
    }
    Ok(())
}

pub(super) fn save(
    connections: &Connections,
    app: &AppHandle,
    config: ConnectionConfig,
    name: Option<String>,
    password: Option<String>,
    expected: Option<Option<String>>,
) -> Result<ProfileSummary, ServiceError> {
    config
        .validate()
        .map_err(|e| ServiceError::new(ErrorCode::InvalidInput, e))?;
    let path = config_path(app, config.id)?;
    let lock = file_io::resource_lock(&path.with_extension("lock")).map_err(|e| e.to_string())?;
    let _guard = lock.lock().map_err(|_| "连接配置不可用。")?;
    ensure_idle(connections, config.id)?;
    let previous = bytes(&path)?;
    if let Some(expected) = expected {
        check_revision(previous.as_deref(), expected.as_deref())?;
    }
    let old = previous
        .as_deref()
        .map(|bytes| decode(bytes, config.id))
        .transpose()?;
    recover(&path, old.as_ref())?;
    let old_secret = old.as_ref().map(Profile::credential);
    let mut profile = Profile {
        config,
        name: old.and_then(|old| old.name),
        secret_id: old_secret,
    };
    if let Some(name) = name {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 100 || name.chars().any(char::is_control) {
            return Err(ServiceError::new(ErrorCode::InvalidInput, "连接名称无效。"));
        }
        profile.name = Some(name.to_owned());
    }
    if let Some(password) = password {
        let id = Uuid::new_v4();
        announce_change(
            &path,
            CredentialChange {
                previous: old_secret,
                replacement: Some(id),
            },
        )?;
        credentials::write(id, &password)?;
        profile.secret_id = Some(id);
    } else if credentials::read(profile.credential())?.is_none() {
        return Err("请先补录此连接的凭据。".into());
    }
    let json = serde_json::to_vec_pretty(&profile).map_err(|e| e.to_string())?;
    file_io::write_atomic_if_unchanged(&path, previous.as_deref(), &json, PROFILE_LIMIT).map_err(
        |error| {
            if error.kind() == std::io::ErrorKind::AlreadyExists {
                ServiceError::new(ErrorCode::Conflict, "连接已变更，请重新读取。")
            } else {
                error.to_string().into()
            }
        },
    )?;
    if let Err(error) = recover(&path, Some(&profile)) {
        log::warn!(
            "连接已保存，待清理旧凭据 连接={} 错误={error}",
            profile.config.id
        );
    }
    summarize(profile, &json)
}

pub(super) fn authorize(window: &WebviewWindow, instance: &str) -> Result<(), ServiceError> {
    if builtin_tools::window_identity(window.label()).is_none()
        || window
            .state::<crate::window_operations::WindowOperations>()
            .current_instance(window.label())?
            .as_deref()
            != Some(instance)
    {
        return Err(ServiceError::new(
            ErrorCode::Stopped,
            "工具窗口已关闭或无权访问连接服务。",
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn list_mysql_profiles(
    window: WebviewWindow,
    instance: String,
) -> Result<Vec<ProfileSummary>, ServiceError> {
    authorize(&window, &instance)?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let hint = config_path(&app, Uuid::nil())?;
        let mut summaries = Vec::new();
        for entry in file_io::read_dir(hint.parent().ok_or("连接目录不可用。")?)
            .map_err(|e| e.to_string())?
        {
            let path = entry.map_err(|e| e.to_string())?.path();
            let extension = path.extension().and_then(|value| value.to_str());
            if !matches!(extension, Some("json" | "pending")) {
                continue;
            }
            let Some(id) = path
                .file_stem()
                .and_then(|stem| Uuid::parse_str(stem.to_str()?).ok())
            else {
                continue;
            };
            if path.file_name()
                != path
                    .with_file_name(format!("{id}.{}", extension.unwrap()))
                    .file_name()
            {
                continue;
            }
            let path = path.with_extension("json");
            let lock =
                file_io::resource_lock(&path.with_extension("lock")).map_err(|e| e.to_string())?;
            let _guard = lock.lock().map_err(|_| "连接配置不可用。")?;
            let current = bytes(&path)?;
            let profile = current
                .as_deref()
                .map(|bytes| decode(bytes, id))
                .transpose()?;
            if let Err(error) = recover(&path, profile.as_ref()) {
                log::warn!("凭据清理待重试 连接={id} 错误={error}");
            }
            if extension == Some("json")
                && let (Some(profile), Some(bytes)) = (profile, current)
            {
                summaries.push(summarize(profile, &bytes)?);
            }
        }
        summaries.sort_by(|a, b| a.name.cmp(&b.name).then(a.config.id.cmp(&b.config.id)));
        Ok(summaries)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_mysql_profile(
    window: WebviewWindow,
    instance: String,
    config: ConnectionConfig,
    name: String,
    password: Option<String>,
    revision: Option<String>,
) -> Result<ProfileSummary, ServiceError> {
    authorize(&window, &instance)?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let checks = app.state::<crate::tool_close::ToolCloseChecks>();
        let _operation = checks.begin_creation()?;
        save(
            &app.state::<Connections>(),
            &app,
            config,
            Some(name),
            password,
            Some(revision),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn delete_mysql_profile(
    window: WebviewWindow,
    instance: String,
    id: Uuid,
    revision: String,
) -> Result<bool, ServiceError> {
    authorize(&window, &instance)?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let checks = app.state::<crate::tool_close::ToolCloseChecks>();
        let _operation = checks.begin_creation()?;
        let path = config_path(&app, id)?;
        let lock =
            file_io::resource_lock(&path.with_extension("lock")).map_err(|e| e.to_string())?;
        let _guard = lock.lock().map_err(|_| "连接配置不可用。")?;
        ensure_idle(&app.state::<Connections>(), id)?;
        let current = bytes(&path)?;
        check_revision(current.as_deref(), Some(&revision))?;
        let profile = decode(current.as_deref().ok_or("连接不存在。")?, id)?;
        recover(&path, Some(&profile))?;
        announce_change(
            &path,
            CredentialChange {
                previous: Some(profile.credential()),
                replacement: None,
            },
        )?;
        file_io::remove_file(path.as_path()).map_err(|e| e.to_string())?;
        Ok(recover(&path, None).is_ok())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn read_password(app: &AppHandle, id: Uuid, expected: &str) -> Result<String, ServiceError> {
    let path = config_path(app, id)?;
    let lock = file_io::resource_lock(&path.with_extension("lock")).map_err(|e| e.to_string())?;
    let _guard = lock.lock().map_err(|_| "连接配置不可用。")?;
    let current = bytes(&path)?;
    check_revision(current.as_deref(), Some(expected))?;
    let profile = decode(current.as_deref().ok_or("连接不存在。")?, id)?;
    Ok(credentials::read(profile.credential())?.ok_or("此计算机上没有保存连接凭据。")?)
}

#[tauri::command]
pub async fn reveal_mysql_password(
    window: WebviewWindow,
    instance: String,
    id: Uuid,
    revision: String,
) -> Result<String, ServiceError> {
    authorize(&window, &instance)?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || read_password(&app, id, &revision))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn test_mysql_profile(
    window: WebviewWindow,
    instance: String,
    config: ConnectionConfig,
    password: Option<String>,
    revision: Option<String>,
) -> Result<String, ServiceError> {
    authorize(&window, &instance)?;
    config
        .validate()
        .map_err(|e| ServiceError::new(ErrorCode::InvalidInput, e))?;
    let secret = if let Some(password) = password {
        password
    } else {
        let app = window.app_handle().clone();
        let revision = revision.ok_or("请输入连接密码。")?;
        let id = config.id;
        tauri::async_runtime::spawn_blocking(move || read_password(&app, id, &revision))
            .await
            .map_err(|e| e.to_string())??
    };
    let mut connection = tokio::time::timeout(Duration::from_secs(config.connect_timeout_sec), config
            .options(&secret)
            .connect())
            .await.map_err(|_| ServiceError::new(ErrorCode::Timeout, "连接 MySQL 超时。"))?
            .map_err(|error| mysql_read_error(error, "MySQL 连接测试失败。"))?;
    let test = async {
        let version: String = sqlx::query_scalar("SELECT VERSION()")
            .fetch_one(&mut connection)
            .await
            .map_err(|error| mysql_read_error(error, "MySQL 测试查询失败。"))?;
        let _ = connection.close().await;
        Ok(version)
    };
    tokio::time::timeout(Duration::from_secs(config.read_timeout_sec), test)
        .await
        .map_err(|_| ServiceError::new(ErrorCode::Timeout, "MySQL 连接测试超时。"))?
}

#[cfg(test)]
#[test]
fn recovers_only_the_unreferenced_credential() {
    let old = Uuid::new_v4();
    let new = Uuid::new_v4();
    let change = || CredentialChange {
        previous: Some(old),
        replacement: Some(new),
    };
    assert_eq!(retired_credential(Some(old), change()), Some(new));
    assert_eq!(retired_credential(Some(new), change()), Some(old));
    assert_eq!(
        retired_credential(
            None,
            CredentialChange {
                previous: Some(old),
                replacement: None
            }
        ),
        Some(old)
    );
    assert!(check_revision(Some(b"new"), Some(&revision(b"old"))).is_err());
}
