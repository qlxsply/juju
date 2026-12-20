//! Unified configuration service, independent from tool business documents.
use crate::config::config_reconcile::{self, Declaration, Owner};
use crate::config::config_store::{
    self, ConfigChange, ConfigFile, FilesystemConfigStore, LoadedConfig,
};
use crate::service_error::{ErrorCode, ServiceError};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Emitter, Manager, WebviewWindow};

pub struct UnifiedConfig {
    pub root: PathBuf,
    store: Mutex<FilesystemConfigStore>,
    config: Vec<Declaration>,
    shortcuts: Vec<Declaration>,
    shortcut_metadata: Vec<ShortcutMetadata>,
}

struct ShortcutMetadata {
    owner: Owner,
    id: String,
    name: String,
    scope: String,
    contexts: Vec<String>,
    editable: bool,
    default: Value,
}

fn shortcut_metadata() -> Result<Vec<ShortcutMetadata>, String> {
    let document: Value = serde_json::from_str(include_str!(concat!(
        env!("OUT_DIR"),
        "/config_declarations.json"
    )))
    .map_err(|error| error.to_string())?;
    let mut output = Vec::new();
    let mut append = |owner: Owner, entries: &Value| -> Result<(), String> {
        for entry in entries.as_array().ok_or("配置声明无效。")? {
            if entry.get("kind").and_then(Value::as_str) != Some("shortcut") {
                continue;
            }
            let text = |key| {
                entry
                    .get(key)
                    .and_then(Value::as_str)
                    .ok_or("快捷键声明无效。")
            };
            let contexts = match entry.get("contexts") {
                None => Vec::new(),
                Some(value) => value
                    .as_array()
                    .ok_or("快捷键上下文无效。")?
                    .iter()
                    .map(|context| {
                        context
                            .as_str()
                            .map(str::to_owned)
                            .ok_or("快捷键上下文无效。")
                    })
                    .collect::<Result<Vec<_>, _>>()?,
            };
            output.push(ShortcutMetadata {
                owner: owner.clone(),
                id: text("id")?.to_owned(),
                name: text("name")?.to_owned(),
                scope: text("scope")?.to_owned(),
                contexts,
                editable: entry
                    .get("editable")
                    .and_then(Value::as_bool)
                    .ok_or("快捷键声明无效。")?,
                default: entry.get("default").ok_or("快捷键默认值缺失。")?.clone(),
            });
        }
        Ok(())
    };
    append(Owner::App, document.get("app").ok_or("应用声明缺失。")?)?;
    for (tool, entries) in document
        .get("tools")
        .and_then(Value::as_object)
        .ok_or("工具声明缺失。")?
    {
        append(Owner::Tool(tool.clone()), entries)?;
    }
    Ok(output)
}

fn shortcut_value<'a>(document: &'a Value, entry: &'a ShortcutMetadata) -> Option<&'a str> {
    if !entry.editable {
        return entry.default.as_str();
    }
    let namespace = match &entry.owner {
        Owner::App => document.get("app"),
        Owner::Tool(tool) => document.get("tools").and_then(|tools| tools.get(tool)),
    };
    namespace?.get(&entry.id)?.as_str()
}

fn overlaps(left: &ShortcutMetadata, right: &ShortcutMetadata) -> bool {
    match (left.scope.as_str(), right.scope.as_str()) {
        ("global", "global" | "window" | "launcher") | ("window" | "launcher", "global") => true,
        ("launcher", "launcher") => true,
        ("window", "window") if left.owner == right.owner => {
            left.contexts.is_empty()
                || right.contexts.is_empty()
                || left
                    .contexts
                    .iter()
                    .any(|context| right.contexts.contains(context))
        }
        _ => false,
    }
}

fn validate_shortcut_changes(
    document: &Value,
    metadata: &[ShortcutMetadata],
    changes: &[ConfigChange],
) -> Result<(), String> {
    let mut candidate = document.clone();
    let mut changed = Vec::new();
    for change in changes {
        let namespace = match &change.owner {
            Owner::App => candidate.get_mut("app"),
            Owner::Tool(tool) => candidate
                .get_mut("tools")
                .and_then(|tools| tools.get_mut(tool)),
        }
        .and_then(Value::as_object_mut)
        .ok_or("配置命名空间无效。")?;
        if namespace.get(&change.id) != Some(&change.value) {
            changed.push((&change.owner, change.id.as_str()));
            namespace.insert(change.id.clone(), change.value.clone());
        }
    }
    for left in metadata
        .iter()
        .filter(|entry| changed.contains(&(&entry.owner, entry.id.as_str())))
    {
        let Some(value) = shortcut_value(&candidate, left) else {
            continue;
        };
        for right in metadata {
            if left.owner == right.owner && left.id == right.id {
                continue;
            }
            if overlaps(left, right)
                && shortcut_value(&candidate, right)
                    .is_some_and(|other| crate::config::shortcuts::shortcuts_match(value, other))
            {
                return Err(format!("快捷键与其他声明冲突：{} / {}", left.id, right.id));
            }
        }
    }
    Ok(())
}

impl UnifiedConfig {
    pub fn new(root: &Path) -> Result<Self, String> {
        Ok(Self {
            root: root.to_path_buf(),
            store: Mutex::new(FilesystemConfigStore::new(root)?),
            config: config_reconcile::generated_declarations("config")?,
            shortcuts: config_reconcile::generated_declarations("shortcut")?,
            shortcut_metadata: shortcut_metadata()?,
        })
    }

    pub fn declarations(&self, file: ConfigFile) -> &[Declaration] {
        match file {
            ConfigFile::Settings => &self.config,
            ConfigFile::Shortcuts => &self.shortcuts,
        }
    }

    /// Each file is recovered independently; successful initialization of
    /// one file does not imply an atomic transaction across both files.
    pub fn initialize(&self) -> Result<(), String> {
        let mut store = self.store.lock().map_err(|_| "配置服务不可用。")?;
        config_store::initialize(&mut *store, ConfigFile::Settings, &self.config)?;
        config_store::initialize(&mut *store, ConfigFile::Shortcuts, &self.shortcuts)?;
        Ok(())
    }

    pub fn read_all(&self, file: ConfigFile) -> Result<LoadedConfig, String> {
        let mut store = self.store.lock().map_err(|_| "配置服务不可用。")?;
        config_store::read_current(&mut *store, file, self.declarations(file))
    }

    pub fn window_shortcuts(
        &self,
    ) -> Result<Vec<crate::config::shortcuts::WindowShortcut>, String> {
        let document = self.read_all(ConfigFile::Shortcuts)?.value;
        Ok(self
            .shortcut_metadata
            .iter()
            .filter(|entry| {
                entry.scope == "window" || (entry.scope == "launcher" && !entry.editable)
            })
            .filter_map(|entry| {
                let value = shortcut_value(&document, entry)?;
                let tool = match &entry.owner {
                    Owner::Tool(id) => crate::registry::builtin_tools::get(id)
                        .map(|tool| tool.title.as_str())
                        .unwrap_or(id),
                    Owner::App => "JuJu",
                };
                Some(crate::config::shortcuts::WindowShortcut {
                    label: format!("{tool} · {}", entry.name),
                    value: value.to_owned(),
                })
            })
            .collect())
    }

    /// Tool callers receive only their own namespace and the file revision.
    pub fn read_tool(&self, file: ConfigFile, tool: &str) -> Result<(Value, String), String> {
        if !self
            .declarations(file)
            .iter()
            .any(|entry| entry.owner == Owner::Tool(tool.to_owned()))
        {
            return Err("工具配置命名空间未声明。".into());
        }
        let snapshot = self.read_all(file)?;
        let values = snapshot
            .value
            .get("tools")
            .and_then(|tools| tools.get(tool))
            .ok_or("工具配置命名空间不存在。")?
            .clone();
        Ok((values, snapshot.revision))
    }

    #[cfg(test)]
    pub fn update(
        &self,
        file: ConfigFile,
        owner: &Owner,
        revision: &str,
        changes: Vec<(String, Value)>,
    ) -> Result<LoadedConfig, ServiceError> {
        let changes: Vec<_> = changes
            .into_iter()
            .map(|(id, value)| ConfigChange {
                owner: owner.clone(),
                id,
                value,
            })
            .collect();
        self.update_changes(file, revision, &changes)
    }

    pub fn update_changes(
        &self,
        file: ConfigFile,
        revision: &str,
        changes: &[ConfigChange],
    ) -> Result<LoadedConfig, ServiceError> {
        let mut store = self.store.lock().map_err(|_| "配置服务不可用。")?;
        if file == ConfigFile::Shortcuts {
            let current = config_store::read_current(&mut *store, file, &self.shortcuts)?;
            if current.revision != revision {
                return Err(ServiceError::new(
                    ErrorCode::Conflict,
                    "配置文件已变更，请重新读取。",
                ));
            }
            validate_shortcut_changes(&current.value, &self.shortcut_metadata, changes)
                .map_err(|error| ServiceError::new(ErrorCode::InvalidInput, error))?;
        }
        config_store::update_items(
            &mut *store,
            file,
            self.declarations(file),
            revision,
            changes,
        )
    }

    pub fn validate_changes(
        &self,
        file: ConfigFile,
        revision: &str,
        changes: &[ConfigChange],
    ) -> Result<(), String> {
        let current = self.read_all(file)?;
        if current.revision != revision {
            return Err("配置文件已变更，请重新读取。".into());
        }
        if file == ConfigFile::Shortcuts {
            validate_shortcut_changes(&current.value, &self.shortcut_metadata, changes)?;
        }
        config_store::apply_changes(&mut current.value.clone(), self.declarations(file), changes)?;
        Ok(())
    }
}

#[derive(serde::Serialize)]
pub struct ToolConfigSnapshot {
    values: Value,
    revision: String,
}

fn can_access(window: &WebviewWindow, tool: &str) -> bool {
    crate::filesystem::tool_documents::owns_window(window, tool)
        || (window.label() == "settings"
            && crate::registry::builtin_tools::get(tool).is_some_and(|tool| tool.settings))
}

#[tauri::command]
pub async fn read_tool_config(
    window: WebviewWindow,
    tool: String,
    file: ConfigFile,
    diagnostic: Option<crate::logging::Trace>,
) -> Result<ToolConfigSnapshot, ServiceError> {
    if !can_access(&window, &tool) {
        return Err(ServiceError::new(
            ErrorCode::InvalidInput,
            "窗口无权读取此工具的配置。",
        ));
    }
    let app = window.app_handle().clone();
    let trace = crate::logging::Trace::from_ipc(diagnostic, window.label(), "config.read");
    tauri::async_runtime::spawn_blocking(move || {
        let _scope = trace.enter();
        tool_snapshot(&app, &tool, file)
    })
    .await
    .map_err(|error| ServiceError::from(error.to_string()))?
}

pub(crate) fn tool_snapshot(
    app: &tauri::AppHandle,
    tool: &str,
    file: ConfigFile,
) -> Result<ToolConfigSnapshot, ServiceError> {
    let (values, revision) = app.state::<UnifiedConfig>().read_tool(file, tool)?;
    Ok(ToolConfigSnapshot { values, revision })
}

#[tauri::command]
pub async fn update_tool_config(
    diagnostic: Option<crate::logging::Trace>,
    window: WebviewWindow,
    tool: String,
    file: ConfigFile,
    revision: String,
    changes: std::collections::BTreeMap<String, Value>,
) -> Result<(), ServiceError> {
    if !can_access(&window, &tool) {
        return Err(ServiceError::new(
            ErrorCode::InvalidInput,
            "窗口无权修改此工具的配置。",
        ));
    }
    let app = window.app_handle().clone();
    let trace = crate::logging::Trace::from_ipc(diagnostic, window.label(), "config.save");
    tauri::async_runtime::spawn_blocking(move || {
        let _scope = trace.enter();
        commit_tool(&app, &tool, file, &revision, changes, None)
    })
    .await
    .map_err(|error| ServiceError::from(error.to_string()))?
}

pub(crate) fn commit_tool(
    app: &tauri::AppHandle,
    tool: &str,
    file: ConfigFile,
    revision: &str,
    changes: std::collections::BTreeMap<String, Value>,
    live: Option<&std::sync::atomic::AtomicBool>,
) -> Result<(), ServiceError> {
    let _guard = crate::config::SETTINGS_TRANSACTION_LOCK
        .try_lock()
        .map_err(|_| ServiceError::new(ErrorCode::Busy, "设置正在更新，请重试。"))?;
    if app
        .state::<crate::windows::tool_close::ToolCloseChecks>()
        .is_busy()
    {
        return Err(ServiceError::new(
            ErrorCode::Busy,
            "正在退出或停用工具，请稍后重试。",
        ));
    }
    if live.is_some_and(|live| !live.load(std::sync::atomic::Ordering::Acquire)) {
        return Err(ServiceError::new(ErrorCode::Stopped, "工具后台正在停止。"));
    }
    let service = app.state::<UnifiedConfig>();
    let owner = Owner::Tool(tool.to_owned());
    let changes = changes
        .into_iter()
        .map(|(id, value)| {
            let allowed = match file {
                ConfigFile::Settings => id != "toolEnabled",
                ConfigFile::Shortcuts => service
                    .shortcut_metadata
                    .iter()
                    .any(|entry| entry.owner == owner && entry.id == id && entry.scope == "window"),
            };
            if !allowed {
                return Err(ServiceError::new(
                    ErrorCode::InvalidInput,
                    "此配置项由宿主管理。",
                ));
            }
            Ok(ConfigChange {
                owner: owner.clone(),
                id,
                value,
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    if service.update_changes(file, revision, &changes)?.changed {
        if file == ConfigFile::Shortcuts
            && let Err(error) = crate::config::shortcuts::refresh_shortcut_registrations(app)
        {
            log::error!("快捷键已保存，但系统注册更新失败：{error}");
            let _ = app.emit("app:shortcut-registration-error", error);
        }
        let _ = app.emit(&format!("{tool}:settings-file-changed"), ());
        app.state::<crate::background::Backgrounds>()
            .config_changed(tool);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::PathBuf;

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let base = std::env::var_os("LOCALAPPDATA")
                .map(PathBuf::from)
                .map(|path| path.join("Temp").join("opencode"))
                .filter(|path| path.is_dir())
                .unwrap_or_else(std::env::temp_dir);
            let root = base.join(format!("juju-unified-config-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir(&root).unwrap();
            Self(root)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            if let Err(error) = std::fs::remove_dir_all(&self.0) {
                eprintln!("无法清理测试目录 {}：{error}", self.0.display());
            }
        }
    }

    #[test]
    fn first_run_creates_both_files_without_touching_tool_documents() {
        let fixture = Fixture::new();
        let document = fixture.0.join("user-document.csv");
        std::fs::write(&document, b"business,data").unwrap();
        let service = UnifiedConfig::new(&fixture.0).unwrap();
        service.initialize().unwrap();
        let (json, _) = service.read_tool(ConfigFile::Settings, "json").unwrap();
        let (shortcuts, _) = service.read_tool(ConfigFile::Shortcuts, "toto").unwrap();
        assert_eq!(json["indentSize"], 2);
        assert_eq!(shortcuts["shortcut_history"], "Alt+Q");
        assert_eq!(std::fs::read(document).unwrap(), b"business,data");
        assert!(fixture.0.join("config.json").is_file());
        assert!(fixture.0.join("shortcuts.json").is_file());
    }

    #[test]
    fn scoped_batch_rejects_stale_and_fixed_updates() {
        let fixture = Fixture::new();
        let service = UnifiedConfig::new(&fixture.0).unwrap();
        service.initialize().unwrap();
        let (_, revision) = service.read_tool(ConfigFile::Settings, "json").unwrap();
        let updated = service
            .update(
                ConfigFile::Settings,
                &Owner::Tool("json".into()),
                &revision,
                vec![("indentSize".into(), json!(4))],
            )
            .unwrap();
        assert_eq!(updated.value["tools"]["json"]["indentSize"], 4);
        assert!(
            service
                .update(
                    ConfigFile::Settings,
                    &Owner::Tool("json".into()),
                    &revision,
                    vec![("indentSize".into(), json!(3))]
                )
                .is_err()
        );
        assert!(
            service
                .read_tool(ConfigFile::Settings, "not-a-tool")
                .is_err()
        );
        let (_, revision) = service.read_tool(ConfigFile::Shortcuts, "json").unwrap();
        assert!(
            service
                .update(
                    ConfigFile::Shortcuts,
                    &Owner::Tool("json".into()),
                    &revision,
                    vec![("editorUndo".into(), json!("Ctrl+Y"))]
                )
                .is_err()
        );
    }

    #[test]
    fn old_config_is_backed_up_not_interpreted_and_shortcuts_are_independent() {
        let fixture = Fixture::new();
        let old = br#"{"theme":"dark","future":{"business":1}}"#;
        std::fs::write(fixture.0.join("config.json"), old).unwrap();
        let service = UnifiedConfig::new(&fixture.0).unwrap();
        service.initialize().unwrap();
        assert_eq!(
            service.read_all(ConfigFile::Settings).unwrap().value["app"]["theme"],
            "system"
        );
        assert_eq!(
            service.read_all(ConfigFile::Shortcuts).unwrap().value["app"]["leaderShortcut"],
            "Ctrl+Alt+Space"
        );
        let backups: Vec<_> = std::fs::read_dir(&fixture.0)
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
        assert_eq!(std::fs::read(&backups[0]).unwrap(), old);
    }

    #[test]
    fn invalid_item_is_backed_up_and_other_file_is_unchanged() {
        let fixture = Fixture::new();
        let service = UnifiedConfig::new(&fixture.0).unwrap();
        service.initialize().unwrap();
        let shortcut_bytes = std::fs::read(fixture.0.join("shortcuts.json")).unwrap();
        let path = fixture.0.join("config.json");
        let mut config: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        config["app"]["theme"] = json!("dark");
        config["tools"]["json"]["indentSize"] = json!(999);
        let damaged = serde_json::to_vec(&config).unwrap();
        std::fs::write(&path, &damaged).unwrap();
        service.initialize().unwrap();
        let repaired = service.read_all(ConfigFile::Settings).unwrap().value;
        assert_eq!(repaired["app"]["theme"], "dark");
        assert_eq!(repaired["tools"]["json"]["indentSize"], 2);
        assert_eq!(
            std::fs::read(fixture.0.join("shortcuts.json")).unwrap(),
            shortcut_bytes
        );
        let backups: Vec<_> = std::fs::read_dir(&fixture.0)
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
        assert_eq!(std::fs::read(&backups[0]).unwrap(), damaged);
    }

    #[test]
    fn malformed_namespace_rebuilds_only_its_file_and_keeps_exact_backup() {
        let fixture = Fixture::new();
        let service = UnifiedConfig::new(&fixture.0).unwrap();
        service.initialize().unwrap();
        let shortcuts = std::fs::read(fixture.0.join("shortcuts.json")).unwrap();
        let path = fixture.0.join("config.json");
        let mut damaged: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        damaged["app"]["theme"] = json!("dark");
        damaged["tools"]["json"] = json!("not an object");
        let bytes = serde_json::to_vec(&damaged).unwrap();
        std::fs::write(&path, &bytes).unwrap();
        service.initialize().unwrap();
        let repaired = service.read_all(ConfigFile::Settings).unwrap().value;
        assert_eq!(repaired["app"]["theme"], "system");
        assert_eq!(repaired["tools"]["json"]["indentSize"], 2);
        assert_eq!(
            std::fs::read(fixture.0.join("shortcuts.json")).unwrap(),
            shortcuts
        );
        let backups: Vec<_> = std::fs::read_dir(&fixture.0)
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
        assert_eq!(std::fs::read(&backups[0]).unwrap(), bytes);
    }

    #[test]
    fn fixed_shortcut_is_restored_from_the_declaration() {
        let fixture = Fixture::new();
        let service = UnifiedConfig::new(&fixture.0).unwrap();
        service.initialize().unwrap();
        let path = fixture.0.join("shortcuts.json");
        let mut shortcuts: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        shortcuts["tools"]["json"]["editorUndo"] = json!("Ctrl+Y");
        std::fs::write(&path, serde_json::to_vec(&shortcuts).unwrap()).unwrap();
        service.initialize().unwrap();
        assert_eq!(
            service.read_tool(ConfigFile::Shortcuts, "json").unwrap().0["editorUndo"],
            "Ctrl+Z"
        );
    }

    #[test]
    fn shortcut_updates_reject_new_conflicts_but_allow_cross_tool_window_keys() {
        let fixture = Fixture::new();
        let service = UnifiedConfig::new(&fixture.0).unwrap();
        service.initialize().unwrap();
        let owner = Owner::Tool("json".into());
        let (_, revision) = service.read_tool(ConfigFile::Shortcuts, "json").unwrap();
        for value in ["Alt+Q", "Ctrl+Z"] {
            assert!(
                service
                    .update(
                        ConfigFile::Shortcuts,
                        &owner,
                        &revision,
                        vec![("Save".into(), json!(value))]
                    )
                    .is_err()
            );
        }
        assert!(
            service
                .update(
                    ConfigFile::Shortcuts,
                    &Owner::App,
                    &revision,
                    vec![("leaderShortcut".into(), json!("Alt+Q"))]
                )
                .is_err()
        );
        // ToTo's Alt+Q is allowed for JSON; the existing JSON FoldAll is
        // moved in the same batch so it no longer overlaps JSON Save.
        let updated = service
            .update(
                ConfigFile::Shortcuts,
                &owner,
                &revision,
                vec![
                    ("FoldAll".into(), json!("Alt+9")),
                    ("Save".into(), json!("Alt+Q")),
                ],
            )
            .unwrap();
        assert_eq!(updated.value["tools"]["json"]["Save"], "Alt+Q");
        assert_eq!(updated.value["tools"]["toto"]["shortcut_history"], "Alt+Q");
    }

    #[test]
    fn launcher_key_rejects_combinations_and_preserves_original_file() {
        let fixture = Fixture::new();
        let service = UnifiedConfig::new(&fixture.0).unwrap();
        service.initialize().unwrap();
        let path = fixture.0.join("shortcuts.json");
        let before = std::fs::read(&path).unwrap();
        let (_, revision) = service.read_tool(ConfigFile::Shortcuts, "json").unwrap();
        assert!(
            service
                .update(
                    ConfigFile::Shortcuts,
                    &Owner::Tool("json".into()),
                    &revision,
                    vec![("launcherKey".into(), json!("Ctrl+J"))]
                )
                .is_err()
        );
        assert_eq!(std::fs::read(path).unwrap(), before);
    }

    #[test]
    fn existing_conflicts_are_not_rewritten_or_block_unrelated_changes() {
        let fixture = Fixture::new();
        let service = UnifiedConfig::new(&fixture.0).unwrap();
        service.initialize().unwrap();
        let path = fixture.0.join("shortcuts.json");
        let mut shortcuts: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        shortcuts["tools"]["json"]["Save"] = json!("Alt+Q");
        std::fs::write(&path, serde_json::to_vec(&shortcuts).unwrap()).unwrap();
        service.initialize().unwrap();
        let (values, revision) = service.read_tool(ConfigFile::Shortcuts, "json").unwrap();
        assert_eq!(values["Save"], "Alt+Q");
        let updated = service
            .update(
                ConfigFile::Shortcuts,
                &Owner::Tool("json".into()),
                &revision,
                vec![("New".into(), json!("Alt+9"))],
            )
            .unwrap();
        assert_eq!(updated.value["tools"]["json"]["Save"], "Alt+Q");
    }

    #[test]
    fn startup_retry_finishes_the_second_file_without_resetting_the_first() {
        let fixture = Fixture::new();
        let shortcuts = fixture.0.join("shortcuts.json");
        std::fs::create_dir(&shortcuts).unwrap();
        let service = UnifiedConfig::new(&fixture.0).unwrap();
        assert!(service.initialize().is_err());
        let (_, revision) = service.read_tool(ConfigFile::Settings, "json").unwrap();
        service
            .update(
                ConfigFile::Settings,
                &Owner::Tool("json".into()),
                &revision,
                vec![("indentSize".into(), json!(4))],
            )
            .unwrap();
        let first = std::fs::read(fixture.0.join("config.json")).unwrap();
        std::fs::remove_dir(shortcuts).unwrap();
        service.initialize().unwrap();
        assert_eq!(std::fs::read(fixture.0.join("config.json")).unwrap(), first);
        assert_eq!(
            service.read_tool(ConfigFile::Shortcuts, "json").unwrap().0["editorUndo"],
            "Ctrl+Z"
        );
    }

    #[test]
    fn concurrent_host_and_tool_updates_cannot_overwrite_the_other_writer() {
        let fixture = Fixture::new();
        let service = UnifiedConfig::new(&fixture.0).unwrap();
        service.initialize().unwrap();
        let revision = service.read_all(ConfigFile::Settings).unwrap().revision;
        let barrier = std::sync::Barrier::new(2);
        let (host, tool) = std::thread::scope(|scope| {
            let host = scope.spawn(|| {
                barrier.wait();
                service.update(
                    ConfigFile::Settings,
                    &Owner::App,
                    &revision,
                    vec![("theme".into(), json!("dark"))],
                )
            });
            let tool = scope.spawn(|| {
                barrier.wait();
                service.update(
                    ConfigFile::Settings,
                    &Owner::Tool("json".into()),
                    &revision,
                    vec![("indentSize".into(), json!(4))],
                )
            });
            (host.join().unwrap(), tool.join().unwrap())
        });
        assert_ne!(host.is_ok(), tool.is_ok());
        let saved = service.read_all(ConfigFile::Settings).unwrap();
        assert_eq!(
            saved.value["app"]["theme"],
            if host.is_ok() { "dark" } else { "system" }
        );
        assert_eq!(
            saved.value["tools"]["json"]["indentSize"],
            if tool.is_ok() { 4 } else { 2 }
        );
    }

    #[test]
    fn disabled_tool_shortcuts_still_block_conflicts_in_both_directions() {
        let fixture = Fixture::new();
        let service = UnifiedConfig::new(&fixture.0).unwrap();
        service.initialize().unwrap();
        let config = service.read_all(ConfigFile::Settings).unwrap();
        service
            .update(
                ConfigFile::Settings,
                &Owner::Tool("toto".into()),
                &config.revision,
                vec![("toolEnabled".into(), json!(false))],
            )
            .unwrap();
        let shortcuts = service.read_all(ConfigFile::Shortcuts).unwrap();
        assert!(
            service
                .update(
                    ConfigFile::Shortcuts,
                    &Owner::App,
                    &shortcuts.revision,
                    vec![("leaderShortcut".into(), json!("Alt+Q"))]
                )
                .is_err()
        );
        assert!(
            service
                .update(
                    ConfigFile::Shortcuts,
                    &Owner::Tool("toto".into()),
                    &shortcuts.revision,
                    vec![("shortcut_history".into(), json!("Ctrl+Alt+Space"))]
                )
                .is_err()
        );
        assert_eq!(
            service.read_all(ConfigFile::Shortcuts).unwrap().revision,
            shortcuts.revision
        );
    }
}
