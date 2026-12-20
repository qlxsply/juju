use crate::config::unified_config::UnifiedConfig;
use crate::filesystem::file_io as fs;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

use crate::runtime::app_paths::AppPaths;
use sha2::{Digest, Sha256};

pub struct DataRoot {
    pub path: PathBuf,
    pub key: String,
}

impl DataRoot {
    pub fn open(directory: &AppPaths) -> Result<Self, String> {
        activate_pending_data_root(directory)?;
        let path = resolve_data_root(directory)?;
        ensure_data_root(&path)?;
        let canonical = fs::canonicalize(&path).map_err(|e| e.to_string())?;
        let key = format!(
            "{:x}",
            Sha256::digest(canonical.as_os_str().as_encoded_bytes())
        );
        ensure_data_root_pointer(directory, &path)?;
        Ok(Self { path, key })
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct DataRootPointer {
    data_root: String,
}

pub fn read_pending_data_root(directory: &AppPaths) -> Result<Option<String>, String> {
    let path = directory.pending_data_location_file();
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("无法读取待切换目录 {}：{error}", path.display())),
    };
    let pointer: DataRootPointer =
        serde_json::from_slice(&bytes).map_err(|error| format!("待切换目录文件无效：{error}"))?;
    if !Path::new(&pointer.data_root).is_absolute() {
        return Err("待切换数据目录必须是绝对路径。".into());
    }

    Ok(Some(pointer.data_root))
}

#[cfg(test)]
mod pointer_tests {
    use super::{
        AppPaths, DataRoot, activate_pending_data_root, ensure_data_root, resolve_data_root,
        stage_data_root, write_data_root_pointer,
    };
    use std::fs;
    #[test]
    fn data_root_defaults_inside_app_data_and_honors_external_pointer() {
        let root =
            std::env::temp_dir().join(format!("juju-settings-test-{}", uuid::Uuid::new_v4()));
        let paths = AppPaths::production(&root);
        fs::create_dir_all(paths.app_root()).unwrap();
        let external = root.join("external");
        assert_eq!(resolve_data_root(&paths).unwrap(), root.join("juju/data"));
        let pointer = serde_json::json!({ "dataRoot": external }).to_string();
        fs::write(paths.data_location_file(), pointer).unwrap();
        assert_eq!(resolve_data_root(&paths).unwrap(), external);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn invalid_data_root_pointer_is_not_silently_replaced() {
        let root =
            std::env::temp_dir().join(format!("juju-settings-test-{}", uuid::Uuid::new_v4()));
        let paths = AppPaths::production(&root);
        fs::create_dir_all(paths.app_root()).unwrap();
        fs::write(paths.data_location_file(), r#"{"dataRoot":"relative"}"#).unwrap();
        assert!(resolve_data_root(&paths).is_err());
        assert!(paths.data_location_file().exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn root_change_is_staged_until_startup_and_is_idempotent() {
        let root = std::env::temp_dir().join(format!("juju-pointer-{}", uuid::Uuid::new_v4()));
        let local = AppPaths::production(&root);
        let old = root.join("old");
        let new = root.join("new");
        fs::create_dir_all(local.app_root()).unwrap();
        ensure_data_root(&old).unwrap();
        ensure_data_root(&new).unwrap();
        write_data_root_pointer(&local.data_location_file(), &old).unwrap();
        stage_data_root(&local, &old, Some(new.to_str().unwrap())).unwrap();
        assert_eq!(resolve_data_root(&local).unwrap(), old);
        assert!(local.pending_data_location_file().exists());
        activate_pending_data_root(&local).unwrap();
        assert_eq!(resolve_data_root(&local).unwrap(), new);
        assert!(!local.pending_data_location_file().exists());
        // Simulate a crash after the pointer was written but before pending was removed.
        write_data_root_pointer(&local.pending_data_location_file(), &new).unwrap();
        activate_pending_data_root(&local).unwrap();
        assert_eq!(resolve_data_root(&local).unwrap(), new);
        assert!(!local.pending_data_location_file().exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn invalid_pending_pointer_never_changes_the_active_root() {
        let root =
            std::env::temp_dir().join(format!("juju-invalid-pointer-{}", uuid::Uuid::new_v4()));
        let local = AppPaths::production(&root);
        let old = root.join("old");
        fs::create_dir_all(local.app_root()).unwrap();
        ensure_data_root(&old).unwrap();
        write_data_root_pointer(&local.data_location_file(), &old).unwrap();
        fs::write(
            local.pending_data_location_file(),
            r#"{"dataRoot":"relative"}"#,
        )
        .unwrap();
        assert!(activate_pending_data_root(&local).is_err());
        assert_eq!(resolve_data_root(&local).unwrap(), old);
        assert!(local.pending_data_location_file().exists());
        stage_data_root(&local, &old, None).unwrap();
        assert!(!local.pending_data_location_file().exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn runtime_is_scoped_to_environment_tool_and_canonical_business_root() {
        let base = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let dev = AppPaths::development(&base.join("test.exe")).unwrap();
        let prod = AppPaths::production(&base);
        let first = DataRoot::open(&dev).unwrap();
        assert!(!prod.app_root().exists());
        let state = dev.tool_runtime_dir("toto", &first).unwrap();
        fs::write(state.join("reviews.json"), "{}").unwrap();
        let other = DataRoot::open(&prod).unwrap();
        assert_ne!(first.path, other.path);
        write_data_root_pointer(&dev.data_location_file(), &other.path).unwrap();
        let shared = DataRoot::open(&dev).unwrap();
        assert_eq!(shared.key, other.key);
        assert_ne!(shared.key, first.key);
        let switched = dev.tool_runtime_dir("toto", &shared).unwrap();
        assert!(!switched.join("reviews.json").exists());
        assert_ne!(switched, prod.tool_runtime_dir("toto", &other).unwrap());
        assert_ne!(switched, dev.tool_runtime_dir("json", &shared).unwrap());
        write_data_root_pointer(&dev.data_location_file(), &first.path.join(".")).unwrap();
        let restored = DataRoot::open(&dev).unwrap();
        assert_eq!(dev.tool_runtime_dir("toto", &restored).unwrap(), state);
        fs::remove_dir_all(base).unwrap();
    }
}

fn write_data_root_pointer(path: &Path, root: &Path) -> Result<(), String> {
    let contents = serde_json::to_string_pretty(&DataRootPointer {
        data_root: root.to_string_lossy().into_owned(),
    })
    .map_err(|error| error.to_string())?;
    write_text_atomic(path, &contents)
}

fn ensure_data_root_pointer(directory: &AppPaths, root: &Path) -> Result<(), String> {
    let path = directory.data_location_file();
    match fs::read(&path) {
        Ok(_) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            write_data_root_pointer(&path, root)
        }
        Err(error) => Err(format!("无法读取数据目录指针 {}：{error}", path.display())),
    }
}

fn stage_data_root(
    directory: &AppPaths,
    current: &Path,
    pending: Option<&str>,
) -> Result<(), String> {
    let path = directory.pending_data_location_file();
    match pending {
        Some(value) => {
            let target = Path::new(value);
            validate_pending_data_root(target, current)?;
            if target == current {
                match fs::remove_file(&path) {
                    Ok(()) => Ok(()),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                    Err(error) => Err(format!("无法取消待切换目录：{error}")),
                }
            } else {
                write_data_root_pointer(&path, target)
            }
        }
        None => match fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!("无法取消待切换目录：{error}")),
        },
    }
}

pub fn set_pending_data_root(app: &AppHandle, pending: Option<&str>) -> Result<(), String> {
    stage_data_root(
        &app.state::<AppPaths>(),
        &app.state::<DataRoot>().path,
        pending,
    )
}

fn activate_pending_data_root(directory: &AppPaths) -> Result<(), String> {
    let Some(pending) = read_pending_data_root(directory)? else {
        return Ok(());
    };
    let current = resolve_data_root(directory)?;
    let target = PathBuf::from(pending);
    validate_pending_data_root(&target, &current)?;
    ensure_data_root(&target)?;
    UnifiedConfig::new(&target)?.initialize()?;
    write_data_root_pointer(&directory.data_location_file(), &target)?;
    fs::remove_file(directory.pending_data_location_file())
        .map_err(|error| format!("数据目录已切换，但无法清理待切换文件：{error}"))?;
    Ok(())
}

fn resolve_data_root(app_data: &AppPaths) -> Result<PathBuf, String> {
    let pointer = app_data.data_location_file();
    let contents = match fs::read_to_string(&pointer) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(app_data.default_data_root());
        }
        Err(error) => return Err(format!("无法读取 {}：{error}", pointer.display())),
    };
    let pointer: DataRootPointer =
        serde_json::from_str(&contents).map_err(|error| error.to_string())?;
    let root = PathBuf::from(pointer.data_root);
    if !root.is_absolute() {
        return Err("数据目录引导文件必须包含绝对路径。".into());
    }
    Ok(root)
}

fn validate_pending_data_root(target: &Path, source: &Path) -> Result<(), String> {
    if !target.is_absolute() {
        return Err("数据目录必须是绝对路径。".into());
    }
    if let Ok(metadata) = fs::symlink_metadata(target) {
        if fs::redirected(&metadata) {
            return Err("数据目录不能是符号链接或联接目录。".into());
        }
    }
    let target = canonicalize_with_missing_path(target)?;
    let source = fs::canonicalize(source).unwrap_or_else(|_| source.to_path_buf());
    if target.starts_with(&source) && target != source {
        return Err("新目录不能位于当前目录内。".into());
    }
    if fs::exists(&target) {
        let metadata = fs::symlink_metadata(&target).map_err(|error| error.to_string())?;
        if fs::redirected(&metadata) {
            return Err("数据目录不能是符号链接或联接目录。".into());
        }
        let marker = target.join("juju.json");
        if fs::exists(&marker) {
            let contents = fs::read_to_string(marker).map_err(|error| error.to_string())?;
            let marker: serde_json::Value =
                serde_json::from_str(&contents).map_err(|error| error.to_string())?;
            if marker["schemaVersion"].as_u64() != Some(1) {
                return Err("数据目录标记无效或版本不受支持。".into());
            }
        } else if fs::read_dir(&target)
            .map_err(|error| error.to_string())?
            .next()
            .is_some()
        {
            return Err("目标目录必须为空或包含有效的 juju.json 标记。".into());
        }
    }
    Ok(())
}

fn canonicalize_with_missing_path(path: &Path) -> Result<PathBuf, String> {
    let mut ancestor = path;
    let mut suffix = Vec::new();
    while !fs::exists(ancestor) {
        let name = ancestor
            .file_name()
            .ok_or_else(|| "无法解析数据目录路径。".to_string())?;
        suffix.push(name.to_os_string());
        ancestor = ancestor
            .parent()
            .ok_or_else(|| "无法解析数据目录路径。".to_string())?;
    }
    let mut resolved = fs::canonicalize(ancestor).map_err(|error| error.to_string())?;
    for component in suffix.iter().rev() {
        resolved.push(component);
    }
    Ok(resolved)
}

fn write_text_atomic(path: &Path, contents: &str) -> Result<(), String> {
    fs::write_atomic(path, contents).map_err(|error| error.to_string())
}

pub(crate) fn ensure_data_root(root: &Path) -> Result<(), String> {
    if !root.is_absolute() {
        return Err("数据目录必须是绝对路径。".into());
    }
    fs::create_dir_all(root).map_err(|error| error.to_string())?;
    let metadata = fs::symlink_metadata(root).map_err(|error| error.to_string())?;
    if fs::redirected(&metadata) {
        return Err("数据目录不能是符号链接或联接目录。".into());
    }
    let marker_path = root.join("juju.json");
    let marker = match fs::read(&marker_path) {
        Ok(marker) => serde_json::from_slice::<serde_json::Value>(&marker).ok(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => {
            return Err(format!(
                "无法读取数据目录标记 {}：{error}",
                marker_path.display()
            ));
        }
    };
    if marker
        .as_ref()
        .and_then(|value| value["schemaVersion"].as_u64())
        != Some(1)
    {
        write_text_atomic(&marker_path, "{\n  \"schemaVersion\": 1\n}\n")?;
    }
    Ok(())
}
