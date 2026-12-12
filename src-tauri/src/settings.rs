use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use crate::file_io as fs;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use tauri::{AppHandle, Manager};
use crate::config_reconcile::Owner;
use crate::config_store::{ConfigChange, ConfigFile};
use crate::unified_config::UnifiedConfig;
use serde_json::Value;

const DATA_ROOT_POINTER: &str = "data-location.json";
const PENDING_DATA_ROOT_POINTER: &str = "data-location.pending.json";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppSettings {
    pub config_revision: String,
    pub shortcuts_revision: String,
    pub start_at_login: bool,
    pub start_minimized: bool,
    pub compact_launcher: bool,
    pub auto_hide_launcher: bool,
    pub theme: String,
    pub data_root: String,
    pub pending_data_root: Option<String>,
    pub show_tool_notifications: bool,
    pub auto_check_updates: bool,
    pub debug_logging: bool,
    pub return_to_launcher_on_tool_close: bool,
    pub release_memory_on_window_close: bool,
    pub launcher_timeout_milliseconds: u32,
    pub leader_shortcut: String,
    pub tool_order: Vec<String>,
    pub tool_enabled: BTreeMap<String, bool>,
    pub tool_keys: BTreeMap<String, String>,
    pub tool_global_shortcuts: BTreeMap<String, String>,
}

#[cfg(test)]
mod tool_order_tests {
    use super::{AppSettings, DATA_ROOT_POINTER, UnifiedConfig, resolve_data_root, ensure_data_root};
    use std::fs;

    #[test]
    fn old_settings_default_to_registration_order() {
        let settings: AppSettings = serde_json::from_str("{}").unwrap();
        assert!(settings.tool_order.is_empty());
        assert!(settings.tool_enabled.is_empty());
        assert!(settings.auto_check_updates);
        assert!(!settings.debug_logging);
    }

    #[test]
    fn automatic_update_check_can_be_disabled() {
        let settings: AppSettings = serde_json::from_str(r#"{"autoCheckUpdates":false}"#).unwrap();
        assert!(!settings.auto_check_updates);
        assert_eq!(serde_json::to_value(settings).unwrap()["autoCheckUpdates"], false);
    }

    #[test]
    fn debug_logging_defaults_off_and_round_trips() {
        let defaults: AppSettings = serde_json::from_str("{}").unwrap();
        assert!(!defaults.debug_logging);
        let enabled: AppSettings = serde_json::from_str(r#"{"debugLogging":true}"#).unwrap();
        assert!(enabled.debug_logging);
        assert_eq!(serde_json::to_value(enabled).unwrap()["debugLogging"], true);
    }

    #[test]
    fn declared_application_defaults_match_the_current_model() {
        let declarations: serde_json::Value = serde_json::from_str(include_str!("../../src/app/config-declarations.json")).unwrap();
        let defaults = serde_json::to_value(AppSettings::default()).unwrap();
        for entry in declarations.as_array().unwrap().iter().filter(|entry| entry["editable"] == true) {
            let id = entry["id"].as_str().unwrap();
            assert_eq!(defaults.get(id), Some(&entry["default"]), "默认值不一致：{id}");
        }
    }

    #[test]
    fn tool_enabled_round_trips_without_losing_unknown_tools() {
        let settings: AppSettings =
            serde_json::from_str(r#"{"toolEnabled":{"toto":false,"future-tool":false}}"#).unwrap();
        let serialized = serde_json::to_value(settings).unwrap();
        assert_eq!(serialized["toolEnabled"]["toto"], false);
        assert_eq!(serialized["toolEnabled"]["future-tool"], false);
    }

    #[test]
    fn tool_order_round_trips_unknown_ids() {
        let settings: AppSettings =
            serde_json::from_str(r#"{"toolOrder":["toto","future-tool","json"]}"#).unwrap();
        let serialized = serde_json::to_value(settings).unwrap();
        assert_eq!(
            serialized["toolOrder"],
            serde_json::json!(["toto", "future-tool", "json"])
        );
    }

    #[test]
    fn data_root_defaults_inside_app_data_and_honors_external_pointer() {
        let root = std::env::temp_dir().join(format!("juju-settings-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let external = root.join("external");
        assert_eq!(resolve_data_root(&root).unwrap(), root.join("data"));
        let pointer = serde_json::json!({ "dataRoot": external }).to_string();
        fs::write(root.join(DATA_ROOT_POINTER), pointer).unwrap();
        assert_eq!(resolve_data_root(&root).unwrap(), external);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn invalid_data_root_pointer_is_not_silently_replaced() {
        let root = std::env::temp_dir().join(format!("juju-settings-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        fs::write(root.join(DATA_ROOT_POINTER), r#"{"dataRoot":"relative"}"#).unwrap();
        assert!(resolve_data_root(&root).is_err());
        assert!(root.join(DATA_ROOT_POINTER).exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn existing_data_root_recovers_missing_and_invalid_configs() {
        let root = std::env::temp_dir().join(format!("juju-recovery-{}", uuid::Uuid::new_v4()));
        let documents = root.join("tools/json/documents");
        fs::create_dir_all(&documents).unwrap();
        let business = documents.join("算费参数.json");
        fs::write(&business, b"{\"value\":42}").unwrap();
        ensure_data_root(&root).unwrap();
        let service = UnifiedConfig::new(&root).unwrap();
        service.initialize().unwrap();
        let settings = AppSettings::read(&service).unwrap();
        assert_eq!(settings.theme, "system");
        let damaged = br#"{"theme":0}"#;
        fs::write(root.join("config.json"), damaged).unwrap();
        service.initialize().unwrap();
        assert_eq!(AppSettings::read(&service).unwrap().theme, "system");
        let backups: Vec<_> = fs::read_dir(&root).unwrap().map(|entry| entry.unwrap().path())
            .filter(|path| path.file_name().unwrap().to_string_lossy().starts_with("config.json.backup-"))
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(fs::read(&backups[0]).unwrap(), damaged);
        assert_eq!(fs::read(business).unwrap(), b"{\"value\":42}");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn app_settings_save_is_scoped_and_rejects_stale_or_mixed_changes() {
        let root = std::env::temp_dir().join(format!("juju-config-save-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let service = UnifiedConfig::new(&root).unwrap();
        service.initialize().unwrap();
        let initial = AppSettings::read(&service).unwrap();
        let shortcuts = fs::read(root.join("shortcuts.json")).unwrap();
        let mut next = initial.clone();
        next.theme = "dark".into();
        AppSettings::save_to_service(&service, &initial, &next).unwrap();
        let saved = AppSettings::read(&service).unwrap();
        assert_eq!(saved.theme, "dark");
        assert_eq!(fs::read(root.join("shortcuts.json")).unwrap(), shortcuts);
        assert!(AppSettings::save_to_service(&service, &saved, &initial).is_err());
        let mut mixed = saved.clone();
        mixed.theme = "light".into();
        mixed.leader_shortcut = "Ctrl+Alt+9".into();
        assert!(AppSettings::save_to_service(&service, &saved, &mixed).is_err());
        assert_eq!(AppSettings::read(&service).unwrap().theme, "dark");
        fs::remove_dir_all(root).unwrap();
    }
}

fn app_default<T: serde::de::DeserializeOwned>(kind: &str, id: &str) -> T {
    static DEFAULTS: LazyLock<BTreeMap<(String, String), serde_json::Value>> = LazyLock::new(|| {
        let generated: serde_json::Value = serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/config_declarations.json")))
            .expect("validated configuration metadata");
        generated["app"].as_array().expect("validated app declarations").iter().map(|entry| {
            ((entry["kind"].as_str().expect("validated declaration kind").to_string(),
                entry["id"].as_str().expect("validated declaration ID").to_string()), entry["default"].clone())
        }).collect()
    });
    serde_json::from_value(DEFAULTS.get(&(kind.to_string(), id.to_string())).unwrap_or_else(|| panic!("missing app declaration: {kind}/{id}")).clone())
        .unwrap_or_else(|_| panic!("invalid app declaration default: {id}"))
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            config_revision: String::new(),
            shortcuts_revision: String::new(),
            start_at_login: app_default("config", "startAtLogin"),
            start_minimized: app_default("config", "startMinimized"),
            compact_launcher: app_default("config", "compactLauncher"),
            auto_hide_launcher: app_default("config", "autoHideLauncher"),
            theme: app_default("config", "theme"),
            data_root: String::new(),
            pending_data_root: None,
            show_tool_notifications: app_default("config", "showToolNotifications"),
            auto_check_updates: app_default("config", "autoCheckUpdates"),
            debug_logging: app_default("config", "debugLogging"),
            return_to_launcher_on_tool_close: app_default("config", "returnToLauncherOnToolClose"),
            release_memory_on_window_close: app_default("config", "releaseMemoryOnWindowClose"),
            launcher_timeout_milliseconds: app_default("config", "launcherTimeoutMilliseconds"),
            leader_shortcut: app_default("shortcut", "leaderShortcut"),
            tool_order: app_default("config", "toolOrder"),
            tool_enabled: BTreeMap::new(),
            tool_keys: crate::builtin_tools::TOOLS.iter()
                .map(|tool| (tool.id.clone(), tool.default_key.clone())).collect(),
            tool_global_shortcuts: crate::builtin_tools::TOOLS.iter()
                .filter(|tool| tool.settings || tool.shortcut_settings)
                .map(|tool| (tool.id.clone(), "None".into())).collect(),
        }
    }
}

impl AppSettings {
    pub fn startup_check(app: &AppHandle) -> Result<Self, String> {
        let directory = app_data_directory(app)?;
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        activate_pending_data_root(&directory)?;
        let root = resolve_data_root(&directory)?;
        ensure_data_root(&root)?;
        let config = UnifiedConfig::new(&root)?;
        config.initialize()?;
        let settings = Self::read(&config)?;
        ensure_data_root_pointer(&directory, &root)?;
        if !app.manage(config) { return Err("配置服务已初始化。".into()); }
        Ok(settings)
    }

    pub fn load(app: &AppHandle) -> Result<Self, String> {
        let service = app.try_state::<UnifiedConfig>().ok_or("配置服务未初始化。")?;
        let mut settings = Self::read(&service)?;
        settings.pending_data_root = read_pending_data_root(&app_data_directory(app)?)?;
        Ok(settings)
    }

    fn read(service: &UnifiedConfig) -> Result<Self, String> {
        let config = service.read_all(ConfigFile::Settings)?;
        let shortcuts = service.read_all(ConfigFile::Shortcuts)?;
        let mut fields = config.value["app"].as_object().ok_or("应用配置结构无效。")?.clone();
        fields.extend(shortcuts.value["app"].as_object().ok_or("应用快捷键结构无效。")?.clone());
        for (key, file, id) in [
            ("toolEnabled", &config, "toolEnabled"),
            ("toolKeys", &shortcuts, "launcherKey"),
            ("toolGlobalShortcuts", &shortcuts, "globalShortcut"),
        ] {
            let values: serde_json::Map<String, Value> = file.value["tools"].as_object().ok_or("工具配置结构无效。")?
                .iter().filter_map(|(tool, namespace)| Some((tool.clone(), namespace.get(id)?.clone()))).collect();
            fields.insert(key.into(), Value::Object(values));
        }
        let mut settings: Self = serde_json::from_value(Value::Object(fields)).map_err(|error| error.to_string())?;
        settings.config_revision = config.revision;
        settings.shortcuts_revision = shortcuts.revision;
        settings.data_root = service.root.to_string_lossy().into_owned();
        Ok(settings)
    }

    pub fn save(app: &AppHandle, previous: &Self, settings: &Self) -> Result<(), String> {
        let service = app.state::<UnifiedConfig>();
        Self::save_to_service(&service, previous, settings)
    }

    pub fn with_changes(
        &self, changes: serde_json::Map<String, Value>, config_revision: String, shortcuts_revision: String,
    ) -> Result<Self, String> {
        let mut fields = serde_json::to_value(self).map_err(|error| error.to_string())?;
        let declared: Value = serde_json::from_str(include_str!("../../src/app/config-declarations.json"))
            .map_err(|error| error.to_string())?;
        for (key, value) in changes {
            if matches!(key.as_str(), "toolKeys" | "toolGlobalShortcuts") {
                let existing = fields[&key].as_object_mut().ok_or("工具快捷键设置无效。")?;
                for (tool, shortcut) in value.as_object().ok_or("工具快捷键设置无效。")? {
                    if !existing.contains_key(tool) { return Err(format!("未声明的快捷键配置：{tool}/{key}")); }
                    existing.insert(tool.clone(), shortcut.clone());
                }
            } else if declared.as_array().ok_or("应用配置声明无效。")?.iter()
                .any(|entry| entry["id"] == key && entry["editable"] == true) {
                fields[&key] = value;
            } else {
                return Err(format!("未声明或不可编辑的应用配置：{key}"));
            }
        }
        let mut next: Self = serde_json::from_value(fields).map_err(|error| error.to_string())?;
        next.config_revision = config_revision;
        next.shortcuts_revision = shortcuts_revision;
        Ok(next)
    }

    fn save_to_service(service: &UnifiedConfig, previous: &Self, settings: &Self) -> Result<(), String> {
        if let Some((file, revision, changes)) = Self::prepare_save(service, previous, settings)? {
            service.update_changes(file, &revision, &changes).map_err(|error| error.to_string())?;
        }
        Ok(())
    }

    pub fn prepare_save(
        service: &UnifiedConfig, previous: &Self, settings: &Self,
    ) -> Result<Option<(ConfigFile, String, Vec<ConfigChange>)>, String> {
        let before = serde_json::to_value(previous).map_err(|error| error.to_string())?;
        let after = serde_json::to_value(settings).map_err(|error| error.to_string())?;
        let changes = |file| service.declarations(file).iter().filter_map(|entry| {
            let (old, new) = match &entry.owner {
                Owner::App => (before.get(&entry.id), after.get(&entry.id)),
                Owner::Tool(tool) => {
                    let key = match (file, entry.id.as_str()) {
                        (ConfigFile::Settings, "toolEnabled") => "toolEnabled",
                        (ConfigFile::Shortcuts, "launcherKey") => "toolKeys",
                        (ConfigFile::Shortcuts, "globalShortcut") => "toolGlobalShortcuts",
                        _ => return None,
                    };
                    (before[key].get(tool), after[key].get(tool))
                }
            };
            let new = new?;
            (old != Some(new)).then(|| ConfigChange { owner: entry.owner.clone(), id: entry.id.clone(), value: new.clone() })
        }).collect::<Vec<_>>();
        let config = changes(ConfigFile::Settings);
        let shortcuts = changes(ConfigFile::Shortcuts);
        let (file, current_revision, expected_revision, changes) = match (config.is_empty(), shortcuts.is_empty()) {
            (false, false) => return Err("请分别保存普通设置与快捷键。".into()),
            (true, true) => return Ok(None),
            (false, true) => (ConfigFile::Settings, &previous.config_revision, &settings.config_revision, config),
            (true, false) => (ConfigFile::Shortcuts, &previous.shortcuts_revision, &settings.shortcuts_revision, shortcuts),
        };
        if current_revision != expected_revision { return Err("配置已变更，请刷新后重试。".into()); }
        service.validate_changes(file, expected_revision, &changes)?;
        Ok(Some((file, expected_revision.clone(), changes)))
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct DataRootPointer {
    data_root: String,
}

fn read_pending_data_root(directory: &Path) -> Result<Option<String>, String> {
    let path = directory.join(PENDING_DATA_ROOT_POINTER);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("无法读取待切换目录 {}：{error}", path.display())),
    };
    let pointer: DataRootPointer = serde_json::from_slice(&bytes)
        .map_err(|error| format!("待切换目录文件无效：{error}"))?;
    if !Path::new(&pointer.data_root).is_absolute() {
        return Err("待切换数据目录必须是绝对路径。".into());
    }

    Ok(Some(pointer.data_root))
}

#[cfg(test)]
mod pointer_tests {
    use super::{AppSettings, DATA_ROOT_POINTER, PENDING_DATA_ROOT_POINTER, resolve_data_root,
        ensure_data_root, stage_data_root, activate_pending_data_root,
        write_data_root_pointer};
    use std::fs;
    #[test]
    fn release_memory_defaults_on_and_round_trips() {
        let defaults: AppSettings = serde_json::from_str("{}").unwrap();
        assert!(defaults.release_memory_on_window_close);
        let settings: AppSettings = serde_json::from_str(r#"{"releaseMemoryOnWindowClose":false}"#).unwrap();
        assert!(!settings.release_memory_on_window_close);
        assert_eq!(serde_json::to_value(settings).unwrap()["releaseMemoryOnWindowClose"], false);
    }
    #[test]
    fn legacy_config_is_backed_up_and_paths_are_derived() {
        let root = std::env::temp_dir().join(format!("juju-portable-config-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("config.json");
        fs::write(&path, r#"{"theme":"dark","dataRoot":{"invalid":true},"pendingDataRoot":42,"futureOption":{"x":1},"toolKeys":{"future":42,"future-valid":"J"},"toolEnabled":{"future":false,"future-invalid":{}},"toolGlobalShortcuts":{"future":"invalid++","future-invalid":42},"toolOrder":["future"]}"#).unwrap();
        let original = fs::read(&path).unwrap();
        let service = super::UnifiedConfig::new(&root).unwrap();
        service.initialize().unwrap();
        let settings = AppSettings::read(&service).unwrap();
        assert_eq!(settings.theme, "system");
        assert_eq!(settings.data_root, root.to_string_lossy());
        assert!(settings.pending_data_root.is_none());
        assert!(!settings.tool_enabled.contains_key("future"));
        let backup = fs::read_dir(&root).unwrap().map(|entry| entry.unwrap())
            .find(|entry| entry.file_name().to_string_lossy().starts_with("config.json.backup-")).unwrap();
        assert_eq!(fs::read(backup.path()).unwrap(), original);
        let saved: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(saved.get("dataRoot").is_none());
        assert!(saved.get("pendingDataRoot").is_none());
        assert!(saved["app"].get("dataRoot").is_none());
        assert!(saved["app"].get("pendingDataRoot").is_none());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn root_change_is_staged_until_startup_and_is_idempotent() {
        let root = std::env::temp_dir().join(format!("juju-pointer-{}", uuid::Uuid::new_v4()));
        let local = root.join("local");
        let old = root.join("old");
        let new = root.join("new");
        fs::create_dir_all(&local).unwrap();
        ensure_data_root(&old).unwrap();
        ensure_data_root(&new).unwrap();
        write_data_root_pointer(&local.join(DATA_ROOT_POINTER), &old).unwrap();
        stage_data_root(&local, &old, Some(new.to_str().unwrap())).unwrap();
        assert_eq!(resolve_data_root(&local).unwrap(), old);
        assert!(local.join(PENDING_DATA_ROOT_POINTER).exists());
        activate_pending_data_root(&local).unwrap();
        assert_eq!(resolve_data_root(&local).unwrap(), new);
        assert!(!local.join(PENDING_DATA_ROOT_POINTER).exists());
        // Simulate a crash after the pointer was written but before pending was removed.
        write_data_root_pointer(&local.join(PENDING_DATA_ROOT_POINTER), &new).unwrap();
        activate_pending_data_root(&local).unwrap();
        assert_eq!(resolve_data_root(&local).unwrap(), new);
        assert!(!local.join(PENDING_DATA_ROOT_POINTER).exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn invalid_pending_pointer_never_changes_the_active_root() {
        let root = std::env::temp_dir().join(format!("juju-invalid-pointer-{}", uuid::Uuid::new_v4()));
        let local = root.join("local");
        let old = root.join("old");
        fs::create_dir_all(&local).unwrap();
        ensure_data_root(&old).unwrap();
        write_data_root_pointer(&local.join(DATA_ROOT_POINTER), &old).unwrap();
        fs::write(local.join(PENDING_DATA_ROOT_POINTER), r#"{"dataRoot":"relative"}"#).unwrap();
        assert!(activate_pending_data_root(&local).is_err());
        assert_eq!(resolve_data_root(&local).unwrap(), old);
        assert!(local.join(PENDING_DATA_ROOT_POINTER).exists());
        stage_data_root(&local, &old, None).unwrap();
        assert!(!local.join(PENDING_DATA_ROOT_POINTER).exists());
        fs::remove_dir_all(root).unwrap();
    }


}

fn write_data_root_pointer(path: &Path, root: &Path) -> Result<(), String> {
    let contents = serde_json::to_string_pretty(&DataRootPointer {
        data_root: root.to_string_lossy().into_owned(),
    }).map_err(|error| error.to_string())?;
    write_text_atomic(path, &contents)
}

fn ensure_data_root_pointer(directory: &Path, root: &Path) -> Result<(), String> {
    let path = directory.join(DATA_ROOT_POINTER);
    match fs::read(&path) {
        Ok(_) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => write_data_root_pointer(&path, root),
        Err(error) => Err(format!("无法读取数据目录指针 {}：{error}", path.display())),
    }
}

fn stage_data_root(directory: &Path, current: &Path, pending: Option<&str>) -> Result<(), String> {
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let path = directory.join(PENDING_DATA_ROOT_POINTER);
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
    stage_data_root(&app_data_directory(app)?, &app.state::<UnifiedConfig>().root, pending)
}

fn activate_pending_data_root(directory: &Path) -> Result<(), String> {
    let Some(pending) = read_pending_data_root(directory)? else { return Ok(()) };
    let current = resolve_data_root(directory)?;
    let target = PathBuf::from(pending);
    validate_pending_data_root(&target, &current)?;
    ensure_data_root(&target)?;
    UnifiedConfig::new(&target)?.initialize()?;
    write_data_root_pointer(&directory.join(DATA_ROOT_POINTER), &target)?;
    fs::remove_file(directory.join(PENDING_DATA_ROOT_POINTER))
        .map_err(|error| format!("数据目录已切换，但无法清理待切换文件：{error}"))?;
    Ok(())
}

pub fn app_data_directory(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .local_data_dir()
        .map(|path| path.join("juju"))
        .map_err(|error| format!("无法定位应用数据目录：{error}"))
}

fn resolve_data_root(app_data: &Path) -> Result<PathBuf, String> {
    let pointer = app_data.join(DATA_ROOT_POINTER);
    if fs::exists(&pointer) {
        let contents = fs::read_to_string(pointer).map_err(|error| error.to_string())?;
        let pointer: DataRootPointer =
            serde_json::from_str(&contents).map_err(|error| error.to_string())?;
        let root = PathBuf::from(pointer.data_root);
        if !root.is_absolute() {
            return Err("数据目录引导文件必须包含绝对路径。".into());
        }
        return Ok(root);
    }

    Ok(app_data.join("data"))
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
    let source = fs::canonicalize(source)
        .unwrap_or_else(|_| source.to_path_buf());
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

fn ensure_data_root(root: &Path) -> Result<(), String> {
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
        Err(error) => return Err(format!("无法读取数据目录标记 {}：{error}", marker_path.display())),
    };
    if marker.as_ref().and_then(|value| value["schemaVersion"].as_u64()) != Some(1) {
        write_text_atomic(&marker_path, "{\n  \"schemaVersion\": 1\n}\n")?;
    }
    Ok(())
}
