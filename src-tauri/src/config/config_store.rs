//! Persistence protocol for the declared configuration files.
//!
//! The I/O adapter is responsible for path validation, durable backups and
//! conditionally replacing a file only if its bytes still match `expected`.
//! Keeping this protocol independent of a concrete filesystem allows failure
//! and race behavior to be verified without touching application data.
use crate::config::config_reconcile::{Declaration, Owner, reconcile};
use crate::service_error::{ErrorCode, ServiceError};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

const MAX_CONFIG_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConfigFile {
    Settings,
    Shortcuts,
}

impl ConfigFile {
    pub fn name(self) -> &'static str {
        match self {
            Self::Settings => "config.json",
            Self::Shortcuts => "shortcuts.json",
        }
    }
}

pub trait ConfigStoreIo {
    fn read(&mut self, file: ConfigFile) -> Result<Option<Vec<u8>>, String>;

    /// Save the exact source bytes to a new backup without overwriting one.
    fn backup(&mut self, file: ConfigFile, contents: &[u8]) -> Result<(), String>;

    /// Replace after verifying the current contents equal `expected`.
    /// `None` means that the file must not exist. An adapter must document its
    /// guarantees for writers outside the process.
    fn replace_if_unchanged(
        &mut self,
        file: ConfigFile,
        expected: Option<&[u8]>,
        contents: &[u8],
    ) -> Result<(), ServiceError>;
}

/// Filesystem adapter for the two fixed application-owned configuration files.
///
/// Conditional replacement is serialized against other JuJu file operations.
/// It detects external changes observed before the final rename, but is not an
/// operating-system lock against arbitrary external writers.
pub struct FilesystemConfigStore {
    root: PathBuf,
}

impl FilesystemConfigStore {
    pub fn new(root: &Path) -> Result<Self, String> {
        let metadata = crate::filesystem::file_io::symlink_metadata(root)
            .map_err(|error| format!("无法读取配置目录：{error}"))?;
        if crate::filesystem::file_io::redirected(&metadata) {
            return Err("配置根目录不能重定向。".into());
        }
        let root = crate::filesystem::file_io::canonicalize(root)
            .map_err(|error| format!("无法解析配置目录：{error}"))?;
        if !crate::filesystem::file_io::is_dir(&root) {
            return Err("配置根目录不是目录。".into());
        }
        Ok(Self { root })
    }

    fn path(&self, file: ConfigFile) -> PathBuf {
        self.root.join(file.name())
    }
}

impl ConfigStoreIo for FilesystemConfigStore {
    fn read(&mut self, file: ConfigFile) -> Result<Option<Vec<u8>>, String> {
        crate::filesystem::file_io::read_regular_limited(&self.path(file), MAX_CONFIG_BYTES)
            .map_err(|error| format!("无法读取 {}：{error}", file.name()))
    }

    fn backup(&mut self, file: ConfigFile, contents: &[u8]) -> Result<(), String> {
        let name = format!("{}.backup-{}", file.name(), uuid::Uuid::new_v4());
        crate::filesystem::file_io::write_atomic_if_unchanged(
            &self.root.join(name),
            None,
            contents,
            MAX_CONFIG_BYTES,
        )
        .map_err(|error| format!("无法备份 {}：{error}", file.name()))
    }

    fn replace_if_unchanged(
        &mut self,
        file: ConfigFile,
        expected: Option<&[u8]>,
        contents: &[u8],
    ) -> Result<(), ServiceError> {
        if contents.len() as u64 > MAX_CONFIG_BYTES {
            return Err("配置文件超出大小限制。".into());
        }
        crate::filesystem::file_io::write_atomic_if_unchanged(
            &self.path(file),
            expected,
            contents,
            MAX_CONFIG_BYTES,
        )
        .map_err(|error| {
            let message = format!("无法提交 {}：{error}", file.name());
            if error.kind() == std::io::ErrorKind::AlreadyExists {
                ServiceError::new(ErrorCode::Conflict, message)
            } else {
                message.into()
            }
        })
    }
}

#[derive(serde::Serialize)]
pub struct LoadedConfig {
    pub value: Value,
    pub changed: bool,
    pub revision: String,
}

fn revision(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// Read without repairing or modifying a file. Initialization and recovery
/// must be explicit so a stale reader cannot silently rewrite configuration.
pub fn read_current(
    io: &mut impl ConfigStoreIo,
    file: ConfigFile,
    declarations: &[Declaration],
) -> Result<LoadedConfig, String> {
    let source = io.read(file)?.ok_or("配置文件尚未初始化。")?;
    let result = reconcile(Some(&source), declarations)?;
    if result.changed {
        return Err("配置需要先完成初始化或恢复。".into());
    }
    Ok(LoadedConfig {
        value: result.document,
        changed: false,
        revision: revision(&source),
    })
}

pub fn initialize(
    io: &mut impl ConfigStoreIo,
    file: ConfigFile,
    declarations: &[Declaration],
) -> Result<LoadedConfig, String> {
    let source = io.read(file)?;
    let result = reconcile(source.as_deref(), declarations)?;
    let saved_revision = if result.changed {
        let contents =
            serde_json::to_vec_pretty(&result.document).map_err(|error| error.to_string())?;
        if result.backup_required {
            let previous = source.as_deref().ok_or("配置备份源不存在。")?;
            io.backup(file, previous)?;
        }
        io.replace_if_unchanged(file, source.as_deref(), &contents)
            .map_err(|error| error.to_string())?;
        revision(&contents)
    } else {
        revision(source.as_deref().ok_or("配置源不存在。")?)
    };
    Ok(LoadedConfig {
        value: result.document,
        changed: result.changed,
        revision: saved_revision,
    })
}

/// Update a single declared editable value after the caller has read a
/// revision. Recovery and declaration upgrades must go through `initialize`;
/// this path never silently resets or removes unrelated fields.
#[cfg(test)]
pub fn update_item(
    io: &mut impl ConfigStoreIo,
    file: ConfigFile,
    declarations: &[Declaration],
    expected_revision: &str,
    owner: &Owner,
    id: &str,
    value: Value,
) -> Result<LoadedConfig, ServiceError> {
    update_items(
        io,
        file,
        declarations,
        expected_revision,
        &[ConfigChange {
            owner: owner.clone(),
            id: id.to_string(),
            value,
        }],
    )
}

#[derive(Clone, Debug)]
pub struct ConfigChange {
    pub owner: Owner,
    pub id: String,
    pub value: Value,
}

/// Commit a set of changes to one file under one revision check. A caller
/// cannot use this operation to claim atomicity across the two files.
pub fn update_items(
    io: &mut impl ConfigStoreIo,
    file: ConfigFile,
    declarations: &[Declaration],
    expected_revision: &str,
    changes: &[ConfigChange],
) -> Result<LoadedConfig, ServiceError> {
    let source = io.read(file)?.ok_or("配置文件尚未初始化。")?;
    if revision(&source) != expected_revision {
        return Err(ServiceError::new(
            ErrorCode::Conflict,
            "配置文件已变更，请重新读取。",
        ));
    }
    let current = reconcile(Some(&source), declarations)?;
    if current.changed {
        return Err("配置需要先完成初始化或恢复。".into());
    }
    let mut document = current.document;
    let changed = apply_changes(&mut document, declarations, changes)
        .map_err(|error| ServiceError::new(ErrorCode::InvalidInput, error))?;
    if !changed {
        return Ok(LoadedConfig {
            value: document,
            changed: false,
            revision: expected_revision.to_owned(),
        });
    }
    let contents = serde_json::to_vec_pretty(&document).map_err(|error| error.to_string())?;
    io.replace_if_unchanged(file, Some(&source), &contents)?;
    Ok(LoadedConfig {
        value: document,
        changed: true,
        revision: revision(&contents),
    })
}

pub(crate) fn apply_changes(
    document: &mut Value,
    declarations: &[Declaration],
    changes: &[ConfigChange],
) -> Result<bool, String> {
    let mut identities = BTreeSet::new();
    for change in changes {
        if !identities.insert((&change.owner, &change.id)) {
            return Err("提交包含重复配置项。".into());
        }
        let declaration = declarations
            .iter()
            .find(|entry| entry.owner == change.owner && entry.id == change.id)
            .ok_or("配置项未声明。")?;
        if !declaration.editable {
            return Err("此配置项不可编辑。".into());
        }
        if !declaration.rule.accepts(&change.value) {
            return Err("配置值无效。".into());
        }
    }
    let mut changed = false;
    for change in changes {
        let target = match &change.owner {
            Owner::App => document.get_mut("app").and_then(Value::as_object_mut),
            Owner::Tool(tool) => document
                .get_mut("tools")
                .and_then(Value::as_object_mut)
                .and_then(|tools| tools.get_mut(tool))
                .and_then(Value::as_object_mut),
        }
        .ok_or("配置命名空间无效。")?;
        let previous = target.get_mut(&change.id).ok_or("配置项不存在。")?;
        if *previous != change.value {
            *previous = change.value.clone();
            changed = true;
        }
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::config_reconcile::{Owner, ValueRule};
    use serde_json::json;

    #[derive(Default)]
    struct MemoryIo {
        current: Option<Vec<u8>>,
        backups: Vec<Vec<u8>>,
        fail_backup: bool,
        change_before_commit: Option<Vec<u8>>,
        fail_replace: bool,
        replacements: usize,
    }

    impl ConfigStoreIo for MemoryIo {
        fn read(&mut self, _: ConfigFile) -> Result<Option<Vec<u8>>, String> {
            Ok(self.current.clone())
        }

        fn backup(&mut self, _: ConfigFile, contents: &[u8]) -> Result<(), String> {
            if self.fail_backup {
                return Err("模拟备份失败".into());
            }
            self.backups.push(contents.to_vec());
            Ok(())
        }

        fn replace_if_unchanged(
            &mut self,
            _: ConfigFile,
            expected: Option<&[u8]>,
            contents: &[u8],
        ) -> Result<(), ServiceError> {
            if let Some(external) = self.change_before_commit.take() {
                self.current = Some(external);
            }
            if self.current.as_deref() != expected {
                return Err("配置文件已变更".into());
            }
            if self.fail_replace {
                return Err("模拟替换失败".into());
            }
            self.current = Some(contents.to_vec());
            self.replacements += 1;
            Ok(())
        }
    }

    fn declarations() -> Vec<Declaration> {
        vec![Declaration {
            owner: Owner::Tool("example".into()),
            id: "enabled".into(),
            editable: true,
            default: json!(true),
            rule: ValueRule::Boolean,
        }]
    }

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let base = std::env::var_os("LOCALAPPDATA")
                .map(PathBuf::from)
                .map(|path| path.join("Temp").join("opencode"))
                .filter(|path| path.is_dir())
                .unwrap_or_else(std::env::temp_dir);
            let root = base.join(format!("juju-config-test-{}", uuid::Uuid::new_v4()));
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
    fn first_run_creates_defaults_without_a_backup() {
        let mut io = MemoryIo::default();
        let result = initialize(&mut io, ConfigFile::Settings, &declarations()).unwrap();
        assert!(result.changed);
        assert_eq!(result.value["tools"]["example"]["enabled"], true);
        assert_eq!(io.replacements, 1);
        assert!(io.backups.is_empty());
    }

    #[test]
    fn damaged_binary_data_is_backed_up_before_replacement() {
        let damaged = vec![0xff, 0xfe, 0x00];
        let mut io = MemoryIo {
            current: Some(damaged.clone()),
            ..Default::default()
        };
        initialize(&mut io, ConfigFile::Shortcuts, &declarations()).unwrap();
        assert_eq!(io.backups, vec![damaged]);
        assert_eq!(io.replacements, 1);
    }

    #[test]
    fn failed_backup_leaves_original_untouched() {
        let original = b"{invalid".to_vec();
        let mut io = MemoryIo {
            current: Some(original.clone()),
            fail_backup: true,
            ..Default::default()
        };
        assert!(initialize(&mut io, ConfigFile::Settings, &declarations()).is_err());
        assert_eq!(io.current, Some(original));
        assert_eq!(io.replacements, 0);
    }

    #[test]
    fn concurrent_external_change_is_not_overwritten() {
        let original = b"{invalid".to_vec();
        let external = b"changed elsewhere".to_vec();
        let mut io = MemoryIo {
            current: Some(original.clone()),
            change_before_commit: Some(external.clone()),
            ..Default::default()
        };
        assert!(initialize(&mut io, ConfigFile::Settings, &declarations()).is_err());
        assert_eq!(io.current, Some(external));
        assert_eq!(io.backups, vec![original]);
        assert_eq!(io.replacements, 0);
    }

    #[test]
    fn newer_version_is_not_backed_up_or_replaced() {
        let original = br#"{"version":2,"app":{},"tools":{}}"#.to_vec();
        let mut io = MemoryIo {
            current: Some(original.clone()),
            ..Default::default()
        };
        assert!(initialize(&mut io, ConfigFile::Settings, &declarations()).is_err());
        assert_eq!(io.current, Some(original));
        assert!(io.backups.is_empty());
        assert_eq!(io.replacements, 0);
    }

    #[test]
    fn failed_replace_preserves_source_and_backup() {
        let original = b"{invalid".to_vec();
        let mut io = MemoryIo {
            current: Some(original.clone()),
            fail_replace: true,
            ..Default::default()
        };
        assert!(initialize(&mut io, ConfigFile::Settings, &declarations()).is_err());
        assert_eq!(io.current, Some(original.clone()));
        assert_eq!(io.backups, vec![original]);
        assert_eq!(io.replacements, 0);
    }

    #[test]
    fn unchanged_valid_configuration_is_not_rewritten() {
        let mut io = MemoryIo::default();
        initialize(&mut io, ConfigFile::Settings, &declarations()).unwrap();
        let result = initialize(&mut io, ConfigFile::Settings, &declarations()).unwrap();
        assert!(!result.changed);
        assert!(io.backups.is_empty());
        assert_eq!(io.replacements, 1);
    }

    #[test]
    fn item_update_preserves_other_values_and_produces_a_new_revision() {
        let mut entries = declarations();
        entries.push(Declaration {
            owner: Owner::Tool("another".into()),
            id: "enabled".into(),
            editable: true,
            default: json!(true),
            rule: ValueRule::Boolean,
        });
        let mut io = MemoryIo::default();
        let initial = initialize(&mut io, ConfigFile::Settings, &entries).unwrap();
        let saved = update_item(
            &mut io,
            ConfigFile::Settings,
            &entries,
            &initial.revision,
            &Owner::Tool("example".into()),
            "enabled",
            json!(false),
        )
        .unwrap();
        assert!(saved.changed);
        assert_ne!(saved.revision, initial.revision);
        assert_eq!(saved.value["tools"]["example"]["enabled"], false);
        assert_eq!(saved.value["tools"]["another"]["enabled"], true);
        let no_change = update_item(
            &mut io,
            ConfigFile::Settings,
            &entries,
            &saved.revision,
            &Owner::Tool("example".into()),
            "enabled",
            json!(false),
        )
        .unwrap();
        assert!(!no_change.changed);
        assert_eq!(no_change.revision, saved.revision);
        assert_eq!(io.replacements, 2);
    }

    #[test]
    fn item_update_rejects_stale_values_and_uneditable_or_invalid_entries() {
        let mut entries = declarations();
        entries.push(Declaration {
            owner: Owner::App,
            id: "fixed".into(),
            editable: false,
            default: json!("F5"),
            rule: ValueRule::String,
        });
        let mut io = MemoryIo::default();
        let initial = initialize(&mut io, ConfigFile::Settings, &entries).unwrap();
        let saved = update_item(
            &mut io,
            ConfigFile::Settings,
            &entries,
            &initial.revision,
            &Owner::Tool("example".into()),
            "enabled",
            json!(false),
        )
        .unwrap();
        assert!(
            update_item(
                &mut io,
                ConfigFile::Settings,
                &entries,
                &initial.revision,
                &Owner::Tool("example".into()),
                "enabled",
                json!(true)
            )
            .is_err()
        );
        assert!(
            update_item(
                &mut io,
                ConfigFile::Settings,
                &entries,
                &saved.revision,
                &Owner::Tool("example".into()),
                "enabled",
                json!("false")
            )
            .is_err()
        );
        assert!(
            update_item(
                &mut io,
                ConfigFile::Settings,
                &entries,
                &saved.revision,
                &Owner::App,
                "fixed",
                json!("F6")
            )
            .is_err()
        );
        assert!(
            update_item(
                &mut io,
                ConfigFile::Settings,
                &entries,
                &saved.revision,
                &Owner::Tool("missing".into()),
                "enabled",
                json!(true)
            )
            .is_err()
        );
        assert_eq!(io.replacements, 2);
    }

    #[test]
    fn item_update_does_not_implicitly_recover_a_corrupt_file() {
        let original = b"{invalid".to_vec();
        let mut io = MemoryIo {
            current: Some(original.clone()),
            ..Default::default()
        };
        let token = revision(&original);
        assert!(
            update_item(
                &mut io,
                ConfigFile::Settings,
                &declarations(),
                &token,
                &Owner::Tool("example".into()),
                "enabled",
                json!(false)
            )
            .is_err()
        );
        assert_eq!(io.current, Some(original));
        assert!(io.backups.is_empty());
        assert_eq!(io.replacements, 0);
    }

    #[test]
    fn item_update_detects_change_between_read_and_commit() {
        let mut io = MemoryIo::default();
        let initial = initialize(&mut io, ConfigFile::Settings, &declarations()).unwrap();
        let external = b"external change".to_vec();
        io.change_before_commit = Some(external.clone());
        assert!(
            update_item(
                &mut io,
                ConfigFile::Settings,
                &declarations(),
                &initial.revision,
                &Owner::Tool("example".into()),
                "enabled",
                json!(false)
            )
            .is_err()
        );
        assert_eq!(io.current, Some(external));
    }

    #[test]
    fn batch_update_commits_one_file_once_and_keeps_other_owners() {
        let mut entries = declarations();
        entries.push(Declaration {
            owner: Owner::Tool("example".into()),
            id: "level".into(),
            editable: true,
            default: json!(2),
            rule: ValueRule::Integer { min: 1, max: 8 },
        });
        entries.push(Declaration {
            owner: Owner::Tool("another".into()),
            id: "enabled".into(),
            editable: true,
            default: json!(true),
            rule: ValueRule::Boolean,
        });
        let mut io = MemoryIo::default();
        let initial = initialize(&mut io, ConfigFile::Settings, &entries).unwrap();
        let changes = [
            ConfigChange {
                owner: Owner::Tool("example".into()),
                id: "enabled".into(),
                value: json!(false),
            },
            ConfigChange {
                owner: Owner::Tool("example".into()),
                id: "level".into(),
                value: json!(4),
            },
        ];
        let updated = update_items(
            &mut io,
            ConfigFile::Settings,
            &entries,
            &initial.revision,
            &changes,
        )
        .unwrap();
        assert_eq!(updated.value["tools"]["example"]["enabled"], false);
        assert_eq!(updated.value["tools"]["example"]["level"], 4);
        assert_eq!(updated.value["tools"]["another"]["enabled"], true);
        assert_eq!(io.replacements, 2);
    }

    #[test]
    fn batch_update_rejects_all_changes_when_one_is_invalid_or_repeated() {
        let mut entries = declarations();
        entries.push(Declaration {
            owner: Owner::Tool("example".into()),
            id: "level".into(),
            editable: true,
            default: json!(2),
            rule: ValueRule::Integer { min: 1, max: 8 },
        });
        let mut io = MemoryIo::default();
        let initial = initialize(&mut io, ConfigFile::Settings, &entries).unwrap();
        let before = io.current.clone();
        let changes = [
            ConfigChange {
                owner: Owner::Tool("example".into()),
                id: "enabled".into(),
                value: json!(false),
            },
            ConfigChange {
                owner: Owner::Tool("example".into()),
                id: "level".into(),
                value: json!(999),
            },
        ];
        assert!(
            update_items(
                &mut io,
                ConfigFile::Settings,
                &entries,
                &initial.revision,
                &changes
            )
            .is_err()
        );
        assert_eq!(io.current, before);
        let duplicates = [changes[0].clone(), changes[0].clone()];
        assert!(
            update_items(
                &mut io,
                ConfigFile::Settings,
                &entries,
                &initial.revision,
                &duplicates
            )
            .is_err()
        );
        assert_eq!(io.current, before);
        assert_eq!(io.replacements, 1);
    }

    #[test]
    fn filesystem_recovery_preserves_exact_backup_and_other_file() {
        let fixture = Fixture::new();
        let broken = [0xff, 0x00, 0xfe];
        let other = b"untouched shortcuts";
        std::fs::write(fixture.0.join("config.json"), broken).unwrap();
        std::fs::write(fixture.0.join("shortcuts.json"), other).unwrap();
        let mut io = FilesystemConfigStore::new(&fixture.0).unwrap();
        let result = initialize(&mut io, ConfigFile::Settings, &declarations()).unwrap();
        assert!(result.changed);
        assert_eq!(
            std::fs::read(fixture.0.join("shortcuts.json")).unwrap(),
            other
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
        assert_eq!(std::fs::read(&backups[0]).unwrap(), broken);
        let actual: Value =
            serde_json::from_slice(&std::fs::read(fixture.0.join("config.json")).unwrap()).unwrap();
        assert_eq!(actual["tools"]["example"]["enabled"], true);
    }

    #[test]
    fn filesystem_conditional_write_rejects_stale_contents() {
        let fixture = Fixture::new();
        let path = fixture.0.join("config.json");
        std::fs::write(&path, b"original").unwrap();
        let mut io = FilesystemConfigStore::new(&fixture.0).unwrap();
        let original = io.read(ConfigFile::Settings).unwrap().unwrap();
        std::fs::write(&path, b"external").unwrap();
        assert!(
            io.replace_if_unchanged(ConfigFile::Settings, Some(&original), b"replacement")
                .is_err()
        );
        assert_eq!(std::fs::read(path).unwrap(), b"external");
    }

    #[test]
    fn filesystem_new_file_does_not_replace_existing_file() {
        let fixture = Fixture::new();
        let path = fixture.0.join("config.json");
        std::fs::write(&path, b"existing").unwrap();
        let mut io = FilesystemConfigStore::new(&fixture.0).unwrap();
        assert!(
            io.replace_if_unchanged(ConfigFile::Settings, None, b"new")
                .is_err()
        );
        assert_eq!(std::fs::read(path).unwrap(), b"existing");
    }

    #[test]
    fn filesystem_item_update_does_not_touch_the_other_configuration_file() {
        let fixture = Fixture::new();
        let mut io = FilesystemConfigStore::new(&fixture.0).unwrap();
        let settings = initialize(&mut io, ConfigFile::Settings, &declarations()).unwrap();
        let shortcuts = br#"{"version":1,"app":{},"tools":{}}"#;
        std::fs::write(fixture.0.join("shortcuts.json"), shortcuts).unwrap();
        let updated = update_item(
            &mut io,
            ConfigFile::Settings,
            &declarations(),
            &settings.revision,
            &Owner::Tool("example".into()),
            "enabled",
            json!(false),
        )
        .unwrap();
        assert_eq!(updated.value["tools"]["example"]["enabled"], false);
        assert_eq!(
            std::fs::read(fixture.0.join("shortcuts.json")).unwrap(),
            shortcuts
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_occupied_config_preserves_original_after_backup_and_can_retry() {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
        let fixture = Fixture::new();
        let path = fixture.0.join("config.json");
        let original = b"{incorrect";
        std::fs::write(&path, original).unwrap();
        let held = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&path)
            .unwrap();
        let mut io = FilesystemConfigStore::new(&fixture.0).unwrap();
        assert!(initialize(&mut io, ConfigFile::Settings, &declarations()).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), original);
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
        assert_eq!(std::fs::read(&backups[0]).unwrap(), original);
        drop(held);
        initialize(&mut io, ConfigFile::Settings, &declarations()).unwrap();
        assert_eq!(std::fs::read(&backups[0]).unwrap(), original);
        assert_eq!(
            read_current(&mut io, ConfigFile::Settings, &declarations())
                .unwrap()
                .value["tools"]["example"]["enabled"],
            true
        );
    }

    #[cfg(unix)]
    #[test]
    fn filesystem_rejects_redirected_config() {
        let fixture = Fixture::new();
        let target = fixture.0.join("target");
        std::fs::write(&target, b"do not change").unwrap();
        std::os::unix::fs::symlink(&target, fixture.0.join("config.json")).unwrap();
        let mut io = FilesystemConfigStore::new(&fixture.0).unwrap();
        assert!(initialize(&mut io, ConfigFile::Settings, &declarations()).is_err());
        assert_eq!(std::fs::read(target).unwrap(), b"do not change");
    }
}
