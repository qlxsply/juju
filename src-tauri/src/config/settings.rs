use crate::config::config_reconcile::Owner;
use crate::config::config_store::{ConfigChange, ConfigFile};
use crate::config::unified_config::UnifiedConfig;
use crate::{
    runtime::app_paths::AppPaths,
    runtime::data_root::{self, DataRoot},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::LazyLock;
use tauri::{AppHandle, Manager};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ResourceMode {
    Economy,
    Balanced,
    Performance,
}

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
    pub developer_mode: bool,
    pub developer_mode_acknowledged: bool,
    pub log_level: String,
    pub log_modules: Vec<String>,
    pub return_to_launcher_on_tool_close: bool,
    pub release_memory_on_window_close: bool,
    pub resource_mode: ResourceMode,
    pub prewarm_tools: bool,
    pub launcher_timeout_milliseconds: u32,
    pub leader_shortcut: String,
    pub tool_order: Vec<String>,
    pub tool_enabled: BTreeMap<String, bool>,
    pub tool_keys: BTreeMap<String, String>,
    pub tool_global_shortcuts: BTreeMap<String, String>,
}

#[cfg(test)]
mod tool_order_tests {
    use super::{AppSettings, UnifiedConfig};
    use crate::runtime::data_root::ensure_data_root;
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
        assert_eq!(
            serde_json::to_value(settings).unwrap()["autoCheckUpdates"],
            false
        );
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
        let declarations: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/app/config-declarations.json"))
                .unwrap();
        let defaults = serde_json::to_value(AppSettings::default()).unwrap();
        for entry in declarations
            .as_array()
            .unwrap()
            .iter()
            .filter(|entry| entry["editable"] == true)
        {
            let id = entry["id"].as_str().unwrap();
            let expected = if crate::runtime::app_environment::ENV.production() {
                &entry["default"]
            } else {
                entry.get("developmentDefault").unwrap_or(&entry["default"])
            };
            assert_eq!(defaults.get(id), Some(expected), "默认值不一致：{id}");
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
        let backups: Vec<_> = fs::read_dir(&root)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| {
                path.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("config.json.backup-")
            })
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(fs::read(&backups[0]).unwrap(), damaged);
        assert_eq!(fs::read(business).unwrap(), b"{\"value\":42}");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[cfg(feature = "production")]
    fn developer_mode_requires_confirmation_on_save_and_recovery() {
        let root = std::env::temp_dir().join(format!("juju-confirm-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let service = UnifiedConfig::new(&root).unwrap();
        service.initialize().unwrap();
        let initial = AppSettings::read(&service).unwrap();
        let mut next = initial.clone();
        next.developer_mode = true;
        assert!(AppSettings::save_to_service(&service, &initial, &next).is_err());
        assert!(!AppSettings::read(&service).unwrap().developer_mode);
        next.developer_mode_acknowledged = true;
        AppSettings::save_to_service(&service, &initial, &next).unwrap();
        let rules = crate::config::config_reconcile::generated_declarations("config").unwrap();
        let mut stale = service.read_all(super::ConfigFile::Settings).unwrap().value;
        stale["app"]["developerModeAcknowledged"] = serde_json::json!(false);
        let raw = serde_json::to_vec(&stale).unwrap();
        let repaired = crate::config::config_reconcile::reconcile(Some(&raw), &rules).unwrap();
        assert!(repaired.backup_required);
        assert_eq!(repaired.document["app"]["developerMode"], false);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn developer_mode_preserves_explicit_choice_after_restart() {
        let root = std::env::temp_dir().join(format!("juju-dev-mode-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let service = UnifiedConfig::new(&root).unwrap();
        service.initialize().unwrap();
        let initial = AppSettings::read(&service).unwrap();
        assert_eq!(
            initial.developer_mode,
            !crate::runtime::app_environment::ENV.production()
        );
        assert!(!initial.developer_mode_acknowledged);
        let mut next = initial.clone();
        next.developer_mode = !initial.developer_mode;
        next.developer_mode_acknowledged = true;
        AppSettings::save_to_service(&service, &initial, &next).unwrap();
        let reopened = UnifiedConfig::new(&root).unwrap();
        reopened.initialize().unwrap();
        let saved = AppSettings::read(&reopened).unwrap();
        assert_eq!(saved.developer_mode, next.developer_mode);
        assert!(saved.developer_mode_acknowledged);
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
    #[test]
    fn release_memory_defaults_on_and_round_trips() {
        let defaults: AppSettings = serde_json::from_str("{}").unwrap();
        assert!(defaults.release_memory_on_window_close);
        let settings: AppSettings =
            serde_json::from_str(r#"{"releaseMemoryOnWindowClose":false}"#).unwrap();
        assert!(!settings.release_memory_on_window_close);
        assert_eq!(
            serde_json::to_value(settings).unwrap()["releaseMemoryOnWindowClose"],
            false
        );
    }
    #[test]
    fn legacy_config_is_backed_up_and_paths_are_derived() {
        let root =
            std::env::temp_dir().join(format!("juju-portable-config-{}", uuid::Uuid::new_v4()));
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
        let backup = fs::read_dir(&root)
            .unwrap()
            .map(|entry| entry.unwrap())
            .find(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("config.json.backup-")
            })
            .unwrap();
        assert_eq!(fs::read(backup.path()).unwrap(), original);
        let saved: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(saved.get("dataRoot").is_none());
        assert!(saved.get("pendingDataRoot").is_none());
        assert!(saved["app"].get("dataRoot").is_none());
        assert!(saved["app"].get("pendingDataRoot").is_none());
        fs::remove_dir_all(root).unwrap();
    }
}

fn app_default<T: serde::de::DeserializeOwned>(kind: &str, id: &str) -> T {
    static DEFAULTS: LazyLock<BTreeMap<(String, String), serde_json::Value>> =
        LazyLock::new(|| {
            let generated: serde_json::Value = serde_json::from_str(include_str!(concat!(
                env!("OUT_DIR"),
                "/config_declarations.json"
            )))
            .expect("validated configuration metadata");
            generated["app"]
                .as_array()
                .expect("validated app declarations")
                .iter()
                .map(|entry| {
                    (
                        (
                            entry["kind"]
                                .as_str()
                                .expect("validated declaration kind")
                                .to_string(),
                            entry["id"]
                                .as_str()
                                .expect("validated declaration ID")
                                .to_string(),
                        ),
                        entry["default"].clone(),
                    )
                })
                .collect()
        });
    serde_json::from_value(
        DEFAULTS
            .get(&(kind.to_string(), id.to_string()))
            .unwrap_or_else(|| panic!("missing app declaration: {kind}/{id}"))
            .clone(),
    )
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
            developer_mode: app_default("config", "developerMode"),
            developer_mode_acknowledged: app_default("config", "developerModeAcknowledged"),
            log_level: app_default("config", "logLevel"),
            log_modules: app_default("config", "logModules"),
            return_to_launcher_on_tool_close: app_default("config", "returnToLauncherOnToolClose"),
            release_memory_on_window_close: app_default("config", "releaseMemoryOnWindowClose"),
            resource_mode: app_default("config", "resourceMode"),
            prewarm_tools: app_default("config", "prewarmTools"),
            launcher_timeout_milliseconds: app_default("config", "launcherTimeoutMilliseconds"),
            leader_shortcut: app_default("shortcut", "leaderShortcut"),
            tool_order: app_default("config", "toolOrder"),
            tool_enabled: BTreeMap::new(),
            tool_keys: crate::registry::builtin_tools::TOOLS
                .iter()
                .map(|tool| (tool.id.clone(), tool.default_key.clone()))
                .collect(),
            tool_global_shortcuts: crate::registry::builtin_tools::TOOLS
                .iter()
                .filter(|tool| tool.settings || tool.shortcut_settings)
                .map(|tool| (tool.id.clone(), "None".into()))
                .collect(),
        }
    }
}

impl AppSettings {
    pub fn startup_check(app: &AppHandle) -> Result<Self, String> {
        let root = DataRoot::open(&app.state::<AppPaths>())?;
        let config = UnifiedConfig::new(&root.path)?;
        config.initialize()?;
        let settings = Self::read(&config)?;
        if !app.manage(root) {
            return Err("业务数据目录已初始化。".into());
        }
        if !app.manage(config) {
            return Err("配置服务已初始化。".into());
        }
        Ok(settings)
    }

    pub fn load(app: &AppHandle) -> Result<Self, String> {
        let service = app
            .try_state::<UnifiedConfig>()
            .ok_or("配置服务未初始化。")?;
        let mut settings = Self::read(&service)?;
        settings.pending_data_root = data_root::read_pending_data_root(&app.state::<AppPaths>())?;
        Ok(settings)
    }

    fn read(service: &UnifiedConfig) -> Result<Self, String> {
        let config = service.read_all(ConfigFile::Settings)?;
        let shortcuts = service.read_all(ConfigFile::Shortcuts)?;
        let mut fields = config.value["app"]
            .as_object()
            .ok_or("应用配置结构无效。")?
            .clone();
        fields.extend(
            shortcuts.value["app"]
                .as_object()
                .ok_or("应用快捷键结构无效。")?
                .clone(),
        );
        for (key, file, id) in [
            ("toolEnabled", &config, "toolEnabled"),
            ("toolKeys", &shortcuts, "launcherKey"),
            ("toolGlobalShortcuts", &shortcuts, "globalShortcut"),
        ] {
            let values: serde_json::Map<String, Value> = file.value["tools"]
                .as_object()
                .ok_or("工具配置结构无效。")?
                .iter()
                .filter_map(|(tool, namespace)| Some((tool.clone(), namespace.get(id)?.clone())))
                .collect();
            fields.insert(key.into(), Value::Object(values));
        }
        let mut settings: Self =
            serde_json::from_value(Value::Object(fields)).map_err(|error| error.to_string())?;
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
        &self,
        changes: serde_json::Map<String, Value>,
        config_revision: String,
        shortcuts_revision: String,
    ) -> Result<Self, String> {
        let mut fields = serde_json::to_value(self).map_err(|error| error.to_string())?;
        let declared: Value =
            serde_json::from_str(include_str!("../../../src/app/config-declarations.json"))
                .map_err(|error| error.to_string())?;
        let legacy_release = changes
            .get("releaseMemoryOnWindowClose")
            .and_then(Value::as_bool);
        let mode_changed = changes.contains_key("resourceMode");
        for (key, value) in changes {
            if matches!(key.as_str(), "toolKeys" | "toolGlobalShortcuts") {
                let existing = fields[&key].as_object_mut().ok_or("工具快捷键设置无效。")?;
                for (tool, shortcut) in value.as_object().ok_or("工具快捷键设置无效。")? {
                    if !existing.contains_key(tool) {
                        return Err(format!("未声明的快捷键配置：{tool}/{key}"));
                    }
                    existing.insert(tool.clone(), shortcut.clone());
                }
            } else if declared
                .as_array()
                .ok_or("应用配置声明无效。")?
                .iter()
                .any(|entry| entry["id"] == key && entry["editable"] == true)
            {
                fields[&key] = value;
            } else {
                return Err(format!("未声明或不可编辑的应用配置：{key}"));
            }
        }
        let mut next: Self = serde_json::from_value(fields).map_err(|error| error.to_string())?;
        if mode_changed {
            next.release_memory_on_window_close = next.resource_mode == ResourceMode::Economy;
        } else if let Some(release) = legacy_release {
            next.resource_mode = if release {
                ResourceMode::Economy
            } else {
                ResourceMode::Performance
            };
        }
        next.config_revision = config_revision;
        next.shortcuts_revision = shortcuts_revision;
        Ok(next)
    }

    fn save_to_service(
        service: &UnifiedConfig,
        previous: &Self,
        settings: &Self,
    ) -> Result<(), String> {
        if let Some((file, revision, changes)) = Self::prepare_save(service, previous, settings)? {
            service
                .update_changes(file, &revision, &changes)
                .map_err(|error| error.to_string())?;
        }
        Ok(())
    }

    pub fn prepare_save(
        service: &UnifiedConfig,
        previous: &Self,
        settings: &Self,
    ) -> Result<Option<(ConfigFile, String, Vec<ConfigChange>)>, String> {
        let before = serde_json::to_value(previous).map_err(|error| error.to_string())?;
        let after = serde_json::to_value(settings).map_err(|error| error.to_string())?;
        let changes = |file| {
            service
                .declarations(file)
                .iter()
                .filter_map(|entry| {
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
                    (old != Some(new)).then(|| ConfigChange {
                        owner: entry.owner.clone(),
                        id: entry.id.clone(),
                        value: new.clone(),
                    })
                })
                .collect::<Vec<_>>()
        };
        let config = changes(ConfigFile::Settings);
        let shortcuts = changes(ConfigFile::Shortcuts);
        let (file, current_revision, expected_revision, changes) =
            match (config.is_empty(), shortcuts.is_empty()) {
                (false, false) => return Err("请分别保存普通设置与快捷键。".into()),
                (true, true) => return Ok(None),
                (false, true) => (
                    ConfigFile::Settings,
                    &previous.config_revision,
                    &settings.config_revision,
                    config,
                ),
                (true, false) => (
                    ConfigFile::Shortcuts,
                    &previous.shortcuts_revision,
                    &settings.shortcuts_revision,
                    shortcuts,
                ),
            };
        if current_revision != expected_revision {
            return Err("配置已变更，请刷新后重试。".into());
        }
        service.validate_changes(file, expected_revision, &changes)?;
        Ok(Some((file, expected_revision.clone(), changes)))
    }
}
