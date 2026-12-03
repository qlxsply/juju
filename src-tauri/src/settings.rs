use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use crate::file_io as fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use tauri::{AppHandle, Manager};

const SETTINGS_FILE: &str = "config.json";
const DATA_ROOT_POINTER: &str = "data-location.json";

struct CachedAppSettings {
    root: PathBuf,
    settings: AppSettings,
}

static APP_SETTINGS_CACHE: LazyLock<Mutex<Option<CachedAppSettings>>> =
    LazyLock::new(|| Mutex::new(None));

struct CachedJsonSettings {
    root: PathBuf,
    settings: serde_json::Value,
}
static JSON_SETTINGS_CACHE: Mutex<Option<CachedJsonSettings>> = Mutex::new(None);

impl CachedAppSettings {
    fn commit(&mut self, mut snapshot: AppSettings) -> Result<(), String> {
        snapshot.data_root = self.root.to_string_lossy().into_owned();
        AppSettings::save_to_path(&self.root.join(SETTINGS_FILE), &snapshot)?;
        self.settings = AppSettings::load_from_root(&self.root)?;
        log::debug!("缓存更新 名称=应用配置 路径={} 值={:?}", self.root.display(), self.settings);
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppSettings {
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
    pub launcher_timeout_milliseconds: u32,
    pub leader_shortcut: String,
    pub tool_order: Vec<String>,
    pub tool_enabled: BTreeMap<String, bool>,
    pub tool_keys: BTreeMap<String, String>,
    pub tool_global_shortcuts: BTreeMap<String, String>,
    pub tool_settings: BTreeMap<String, serde_json::Value>,
}

#[cfg(test)]
mod tool_order_tests {
    use super::{AppSettings, CachedAppSettings, DATA_ROOT_POINTER, resolve_data_root, ensure_data_root, load_json_tool_settings_at};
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
        let settings = AppSettings::load_from_root(&root).unwrap();
        assert_eq!(settings.theme, "system");
        fs::write(root.join("config.json"), r#"{"theme":0}"#).unwrap();
        assert_eq!(AppSettings::load_from_root(&root).unwrap().theme, "system");
        fs::write(root.join("tools/json/settings.json"), b"{bad").unwrap();
        assert_eq!(load_json_tool_settings_at(&root).unwrap()["indentSize"], 2);
        fs::write(root.join("tools/json/settings.json"), br#"{"indentSize":999}"#).unwrap();
        assert_eq!(load_json_tool_settings_at(&root).unwrap()["indentSize"], 2);
        fs::write(root.join("tools/json/settings.json"), br#"{"indentSize":4}"#).unwrap();
        assert_eq!(load_json_tool_settings_at(&root).unwrap()["indentSize"], 4);
        fs::write(root.join("tools/json/settings.json"), br#"{"indentSize":6}"#).unwrap();
        assert_eq!(load_json_tool_settings_at(&root).unwrap()["indentSize"], 6);
        assert_eq!(fs::read(business).unwrap(), b"{\"value\":42}");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn app_config_cache_commits_last_write() {
        let root = std::env::temp_dir().join(format!("juju-config-cache-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let initial = AppSettings::load_from_root(&root).unwrap();
        let path = root.join("config.json");
        let mut cache = CachedAppSettings {
            settings: initial.clone(),
            root: root.clone(),
        };
        let mut next = initial.clone();
        next.theme = "dark".into();
        cache.commit(next).unwrap();
        assert_eq!(cache.settings.theme, "dark");
        let external = br#"{"theme":"light"}"#;
        fs::write(&path, external).unwrap();
        assert_eq!(AppSettings::load_from_root(&root).unwrap().theme, "light");
        assert_eq!(cache.settings.theme, "dark");
        let mut next = cache.settings.clone();
        next.theme = "system".into();
        cache.commit(next).unwrap();
        assert_eq!(cache.settings.theme, "system");
        let saved: AppSettings = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved.theme, "system");
        fs::remove_dir_all(root).unwrap();
    }
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            start_at_login: false,
            start_minimized: false,
            compact_launcher: false,
            auto_hide_launcher: true,
            theme: "system".into(),
            data_root: String::new(),
            pending_data_root: None,
            show_tool_notifications: true,
            auto_check_updates: true,
            debug_logging: false,
            return_to_launcher_on_tool_close: false,
            launcher_timeout_milliseconds: 2000,
            leader_shortcut: "Ctrl+Alt+Space".into(),
            tool_order: Vec::new(),
            tool_enabled: BTreeMap::new(),
            tool_keys: BTreeMap::from([
                ("json".into(), "J".into()),
                ("toto".into(), "T".into()),
                ("echo".into(), "E".into()),
                ("kairos".into(), "K".into()),
                ("mysqlschema".into(), "M".into()),
                ("design-system".into(), "D".into()),
            ]),
            tool_global_shortcuts: BTreeMap::from([
                ("json".into(), "None".into()),
                ("toto".into(), "None".into()),
                ("echo".into(), "None".into()),
                ("kairos".into(), "None".into()),
            ]),
            tool_settings: BTreeMap::new(),
        }
    }
}

impl AppSettings {
    pub fn startup_check(app: &AppHandle) -> Result<Self, String> {
        let root = current_data_root(app)?;
        let mut cache = APP_SETTINGS_CACHE.lock().map_err(|_| "应用配置缓存不可用。")?;
        ensure_data_root(&root)?;
        let settings = Self::load_from_root(&root)?;
        *cache = Some(CachedAppSettings { root, settings: settings.clone() });
        if settings.pending_data_root.is_none() {
            return Ok(settings);
        }
        // A previous process may have ended without the normal exit sequence.
        // Apply its saved pending directory before starting any tools.
        drop(cache);
        Self::apply_pending_data_root(app)?;
        let root = current_data_root(app)?;
        ensure_data_root(&root)?;
        let settings = Self::load_from_root(&root)?;
        *APP_SETTINGS_CACHE.lock().map_err(|_| "应用配置缓存不可用。")? =
            Some(CachedAppSettings { root, settings: settings.clone() });
        Ok(settings)
    }

    pub fn load(app: &AppHandle) -> Result<Self, String> {
        let mut cache = APP_SETTINGS_CACHE.lock().map_err(|_| "应用配置缓存不可用。")?;
        if let Some(cached) = cache.as_ref() {
            log::debug!("缓存命中 名称=应用配置 值={:?}", serde_json::to_value(&cached.settings));
            return Ok(cached.settings.clone());
        }
        let root = current_data_root(app)?;
        ensure_data_root(&root)?;
        let settings = Self::load_from_root(&root)?;
        log::debug!("缓存添加 名称=应用配置 路径={} 值={:?}", root.display(), serde_json::to_value(&settings));
        *cache = Some(CachedAppSettings { root, settings: settings.clone() });
        Ok(settings)
    }

    /// Read the current application's own configuration without changing its cache.
    pub fn read_for_refresh(app: &AppHandle) -> Result<Self, String> {
        let root = PathBuf::from(Self::load(app)?.data_root);
        ensure_data_root(&root)?;
        Self::load_from_root(&root)
    }

    fn load_from_root(data_root: &Path) -> Result<Self, String> {
        let path = data_root.join(SETTINGS_FILE);
        let contents = match fs::read(&path) {
            Ok(contents) => Some(contents),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(format!("无法读取配置 {}：{error}", path.display())),
        };
        let parsed = contents.as_ref().and_then(|bytes| serde_json::from_slice::<Self>(bytes).ok());
        let mut reset = parsed.is_none();
        let mut settings = parsed.unwrap_or_default();
        let defaults = Self::default();
        settings
            .tool_keys
            .retain(|tool, _| defaults.tool_keys.contains_key(tool));
        for (tool, key) in defaults.tool_keys {
            settings.tool_keys.entry(tool).or_insert(key);
        }
        for (tool, shortcut) in defaults.tool_global_shortcuts {
            settings
                .tool_global_shortcuts
                .entry(tool)
                .or_insert(shortcut);
        }
        settings.data_root = data_root.to_string_lossy().into_owned();
        if validate_app_settings(&settings).is_err()
            || settings.pending_data_root.as_ref().is_some_and(|pending| {
                validate_pending_data_root(Path::new(pending), data_root).is_err()
            })
        {
            settings = Self::default();
            settings.data_root = data_root.to_string_lossy().into_owned();
            reset = true;
        }
        if reset {
            log::warn!("初始化或重置应用配置：{}", path.display());
            Self::save_to_path(&path, &settings)?;
        }

        Ok(settings)
    }

    pub fn save(app: &AppHandle, settings: &Self) -> Result<(), String> {
        validate_app_settings(settings)?;
        // Ensure the cache is initialized before holding its lock for the transaction.
        Self::load(app)?;
        let mut cache = APP_SETTINGS_CACHE.lock().map_err(|_| "应用配置缓存不可用。")?;
        let cached = cache.as_mut().ok_or("应用配置缓存未初始化。")?;
        let data_root = &cached.root;
        if let Some(pending) = &settings.pending_data_root {
            validate_pending_data_root(Path::new(pending), data_root)?;
        }
        if let Err(error) = cached.commit(settings.clone()) {
            log::error!("应用配置缓存提交失败并失效：{error}");
            *cache = None;
            return Err(error);
        }
        Ok(())
    }

    pub fn apply_pending_data_root(app: &AppHandle) -> Result<(), String> {
        let mut settings = Self::load(app)?;
        let Some(pending) = settings.pending_data_root.clone() else {
            return Ok(());
        };
        let old_root = PathBuf::from(&settings.data_root);
        let new_root = PathBuf::from(&pending);
        validate_pending_data_root(&new_root, &old_root)?;
        ensure_data_root(&new_root)?;

        settings.pending_data_root = None;
        Self::save(app, &settings)?;
        let directory = app_data_directory(app)?;
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        let pointer = directory.join(DATA_ROOT_POINTER);
        let contents = serde_json::to_string_pretty(&DataRootPointer {
            data_root: new_root.to_string_lossy().into_owned(),
        })
        .map_err(|error| error.to_string())?;
        if let Err(error) = write_text_atomic(&pointer, &contents) {
            settings.pending_data_root = Some(pending);
            if let Err(rollback) = Self::save(app, &settings) {
                log::error!("恢复待迁移数据目录设置失败：{rollback}");
            }
            return Err(error);
        }
        Ok(())
    }

    fn save_to_path(path: &Path, settings: &Self) -> Result<(), String> {
        let contents = serde_json::to_string_pretty(settings).map_err(|error| error.to_string())?;
        fs::write_atomic(path, contents).map_err(|error| error.to_string())
    }
}

fn validate_app_settings(settings: &AppSettings) -> Result<(), String> {
    if !["system", "light", "dark"].contains(&settings.theme.as_str()) {
        return Err("主题设置无效。".into());
    }
    if crate::normalize_shortcut(&settings.leader_shortcut)
        .parse::<tauri_plugin_global_shortcut::Shortcut>().is_err()
        || settings.tool_global_shortcuts.values().any(|shortcut| {
            !shortcut.trim().is_empty() && !shortcut.eq_ignore_ascii_case("none")
                && crate::normalize_shortcut(shortcut)
                    .parse::<tauri_plugin_global_shortcut::Shortcut>().is_err()
        })
    {
        return Err("全局快捷键设置无效。".into());
    }
    if !(250..=30_000).contains(&settings.launcher_timeout_milliseconds) {
        return Err("主界面超时必须在 250 到 30000 毫秒之间。".into());
    }
    let keys: Vec<_> = settings.tool_keys.values().collect();
    if keys.iter().any(|key| {
        let mut characters = key.chars();
        !characters.next().is_some_and(char::is_alphanumeric) || characters.next().is_some()
    }) || keys
        .iter()
        .map(|key| key.to_lowercase())
        .collect::<std::collections::HashSet<_>>()
        .len()
        != keys.len()
    {
        return Err("各工具的单键必须是不重复的字母或数字。".into());
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct DataRootPointer {
    data_root: String,
}

pub fn app_data_directory(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .local_data_dir()
        .map(|path| path.join("juju"))
        .map_err(|error| format!("无法定位应用数据目录：{error}"))
}

pub fn default_json_tool_settings() -> serde_json::Value {
    serde_json::json!({
        "autosaveDelayMilliseconds": 800,
        "indentSize": 2,
        "keepWindowOnClose": true,
        "openMaximized": false,
        "globalShortcut": "None",
        "shortcuts": {
            "Save": "Alt+S",
            "Format": "Alt+F",
            "FoldAll": "Alt+Q",
            "UnfoldAll": "Alt+W",
            "New": "Alt+A",
            "UnfoldLevel": "Alt+E",
            "CopyText": "Ctrl+C",
            "CopyMinified": "Ctrl+Shift+C",
            "CopyFile": "Ctrl+Alt+Shift+C",
            "EnterDiff": "Alt+D",
            "ExitDiff": "Escape",
            "Rename": "Alt+R",
            "Delete": "Delete"
        }
    })
}

pub fn load_json_tool_settings(app: &AppHandle) -> Result<serde_json::Value, String> {
    let root = PathBuf::from(AppSettings::load(app)?.data_root);
    let mut cache = JSON_SETTINGS_CACHE.lock().map_err(|_| "JSON 配置缓存不可用。")?;
    if let Some(cached) = cache.as_ref().filter(|cached| cached.root == root) {
        log::debug!("缓存命中 名称=JSON配置 路径={} 值={}", root.display(), cached.settings);
        return Ok(cached.settings.clone());
    }
    let settings = load_json_tool_settings_at(&root)?;
    log::debug!("缓存添加 名称=JSON配置 路径={} 值={settings}", root.display());
    *cache = Some(CachedJsonSettings { root, settings: settings.clone() });
    Ok(settings)
}

pub fn refresh_json_tool_settings(app: &AppHandle) -> Result<(), String> {
    let root = PathBuf::from(AppSettings::load(app)?.data_root);
    let mut cache = JSON_SETTINGS_CACHE.lock().map_err(|_| "JSON 配置缓存不可用。")?;
    let settings = load_json_tool_settings_at(&root)?;
    log::debug!("缓存刷新 名称=JSON配置 路径={} 值={settings}", root.display());
    *cache = Some(CachedJsonSettings { root, settings });
    Ok(())
}

pub fn read_json_tool_settings_for_settings(app: &AppHandle) -> Result<serde_json::Value, String> {
    let root = PathBuf::from(AppSettings::load(app)?.data_root);
    load_json_tool_settings_at(&root)
}

fn load_json_tool_settings_at(root: &Path) -> Result<serde_json::Value, String> {
    let directory = root.join("tools").join("json");
    let path = directory.join("settings.json");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let contents = match fs::read(&path) {
        Ok(contents) => Some(contents),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(format!("无法读取配置 {}：{error}", path.display())),
    };
    let saved = contents.as_deref()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(bytes).ok())
        .and_then(|value| merge_json_settings(default_json_tool_settings(), value).ok())
        .filter(|value| validate_json_tool_settings(value).is_ok());
    if let Some(saved) = saved { return Ok(saved); }
    let defaults = default_json_tool_settings();
    let contents = serde_json::to_string_pretty(&defaults).map_err(|error| error.to_string())?;
    write_text_atomic(&path, &contents)?;
    Ok(defaults)
}

pub fn save_json_tool_settings(
    app: &AppHandle,
    settings: &serde_json::Value,
) -> Result<(), String> {
    validate_json_tool_settings(settings)?;
    load_json_tool_settings(app)?;
    let mut cache = JSON_SETTINGS_CACHE.lock().map_err(|_| "JSON 配置缓存不可用。")?;
    let cached = cache.as_mut().ok_or("JSON 配置缓存未初始化。")?;
    let root = &cached.root;
    let directory = root.join("tools").join("json");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let path = directory.join("settings.json");
    let contents = serde_json::to_string_pretty(settings).map_err(|error| error.to_string())?;
    write_text_atomic(&path, &contents)?;
    let root = cached.root.clone();
    *cache = None;
    log::debug!("缓存失效 名称=JSON配置 路径={}", root.display());
    let settings = load_json_tool_settings_at(&root)?;
    log::debug!("缓存更新 名称=JSON配置 路径={} 值={settings}", root.display());
    *cache = Some(CachedJsonSettings { root, settings });
    Ok(())
}

fn validate_json_tool_settings(settings: &serde_json::Value) -> Result<(), String> {
    let object = settings
        .as_object()
        .ok_or_else(|| "JSON 工具设置必须是 JSON 对象。".to_string())?;
    for key in ["keepWindowOnClose", "openMaximized"] {
        if !object.get(key).is_some_and(serde_json::Value::is_boolean) {
            return Err(format!("{key} 必须是布尔值。"));
        }
    }
    if !object.get("globalShortcut").is_some_and(serde_json::Value::is_string) {
        return Err("JSON 全局快捷键无效。".into());
    }
    let range = [
        ("autosaveDelayMilliseconds", 100, 10_000),
        ("indentSize", 1, 8),
    ];
    for (field, min, max) in range {
        if !object
            .get(field)
            .and_then(serde_json::Value::as_i64)
            .is_some_and(|value| (min..=max).contains(&value))
        {
            return Err(format!("{field} 必须在 {min} 到 {max} 之间。"));
        }
    }
    let shortcuts = object
        .get("shortcuts")
        .and_then(serde_json::Value::as_object)
        .ok_or_else(|| "JSON 快捷键设置无效。".to_string())?;
    let expected = [
        "Save",
        "Format",
        "FoldAll",
        "UnfoldAll",
        "New",
        "UnfoldLevel",
        "CopyText",
        "CopyMinified",
        "CopyFile",
        "EnterDiff",
        "ExitDiff",
        "Rename",
        "Delete",
    ];
    let mut normalized = BTreeMap::new();
    for command in expected {
        let shortcut = shortcuts
            .get(command)
            .and_then(serde_json::Value::as_str)
            .filter(|shortcut| !shortcut.trim().is_empty())
            .ok_or_else(|| format!("缺少 JSON 快捷键：{command}。"))?;
        let value = shortcut
            .chars()
            .filter(|character| !character.is_whitespace())
            .collect::<String>()
            .to_lowercase();
        if [
            "alt+f4",
            "ctrl+alt+delete",
            "ctrl+alt+space",
            "ctrl+alt+shift+space",
        ]
        .contains(&value.as_str())
        {
            return Err("JSON 快捷键不能使用系统或启动器保留组合键。".into());
        }
        normalized.insert(command, value);
    }
    let contexts: [&[&str]; 4] = [
        &[
            "Save",
            "Format",
            "FoldAll",
            "UnfoldAll",
            "New",
            "UnfoldLevel",
            "CopyMinified",
            "CopyFile",
            "EnterDiff",
        ],
        &[
            "Save",
            "Format",
            "FoldAll",
            "UnfoldAll",
            "New",
            "UnfoldLevel",
            "CopyMinified",
            "CopyFile",
            "EnterDiff",
            "CopyText",
        ],
        &[
            "Save",
            "Format",
            "FoldAll",
            "UnfoldAll",
            "New",
            "UnfoldLevel",
            "CopyMinified",
            "CopyFile",
            "EnterDiff",
            "Rename",
            "Delete",
        ],
        &["ExitDiff"],
    ];
    for context in contexts {
        let values: Vec<_> = context
            .iter()
            .map(|command| normalized[*command].clone())
            .collect();
        if values
            .iter()
            .collect::<std::collections::HashSet<_>>()
            .len()
            != values.len()
        {
            return Err("同一生效上下文中的 JSON 快捷键不能重复。".into());
        }
    }
    Ok(())
}

fn merge_json_settings(
    mut defaults: serde_json::Value,
    saved: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let saved = saved
        .as_object()
        .ok_or_else(|| "JSON 工具配置必须是 JSON 对象。".to_string())?;
    let defaults = defaults
        .as_object_mut()
        .ok_or_else(|| "JSON 工具默认设置无效。".to_string())?;
    for (key, value) in saved {
        if key == "shortcuts" {
            let saved_shortcuts = value.as_object().ok_or("JSON 快捷键设置无效。")?;
            if let Some(default_shortcuts) = defaults.get_mut(key).and_then(serde_json::Value::as_object_mut) {
                for (shortcut, value) in saved_shortcuts {
                    if default_shortcuts.contains_key(shortcut) {
                        if !value.is_string() { return Err("JSON 快捷键设置无效。".into()); }
                        default_shortcuts.insert(shortcut.clone(), value.clone());
                    }
                }
            }
        } else if defaults.contains_key(key) {
            defaults.insert(key.clone(), value.clone());
        }
    }
    Ok(serde_json::Value::Object(defaults.clone()))
}

fn current_data_root(app: &AppHandle) -> Result<PathBuf, String> {
    resolve_data_root(&app_data_directory(app)?)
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
        if metadata.file_type().is_symlink() {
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
        if metadata.file_type().is_symlink() {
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
    if metadata.file_type().is_symlink() {
        return Err("数据目录不能是符号链接。".into());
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
