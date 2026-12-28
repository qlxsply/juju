use crate::service_error::{ErrorCode, ServiceError};
use crate::{filesystem::file_io, registry::builtin_tools, runtime::data_root::DataRoot};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, WebviewWindow};

const MAX_DOCUMENT_SIZE: usize = 16 * 1024 * 1024;

#[derive(Serialize)]
pub struct Snapshot {
    pub text: Option<String>,
    pub revision: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    name: String,
    modified_at_utc: Option<String>,
}

pub fn directory(app: &AppHandle, tool: &str) -> Result<PathBuf, String> {
    if crate::protected::reserved(tool) {
        return Err("此目录仅允许受保护文档接口访问。".into());
    }
    scoped_directory(app, tool)
}

pub(crate) fn scoped_directory(app: &AppHandle, tool: &str) -> Result<PathBuf, String> {
    builtin_tools::get(tool).ok_or("未知工具。")?;
    let root = file_io::canonicalize(&app.state::<DataRoot>().path).map_err(|e| e.to_string())?;
    let tools = checked_child(&root, "tools")?;
    file_io::create_dir_all(&tools).map_err(|e| e.to_string())?;
    let tools = file_io::canonicalize(&tools).map_err(|e| e.to_string())?;
    let directory = checked_child(&tools, tool)?;
    file_io::create_dir_all(&directory).map_err(|e| e.to_string())?;
    let directory = file_io::canonicalize(&directory).map_err(|e| e.to_string())?;
    if tools.parent() != Some(root.as_path()) || directory.parent() != Some(tools.as_path()) {
        return Err("工具目录不能重定向到其他位置。".into());
    }
    Ok(directory)
}

fn checked_child(parent: &Path, name: &str) -> Result<PathBuf, String> {
    let path = parent.join(name);
    match file_io::symlink_metadata(&path) {
        Ok(metadata) if redirected(&metadata) => {
            return Err("工具文档路径不能使用链接或重解析点。".into());
        }
        Ok(_) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(error.to_string()),
    }
    Ok(path)
}

pub fn redirected(metadata: &std::fs::Metadata) -> bool {
    file_io::redirected(metadata)
}

pub(crate) fn valid_component(name: &str) -> bool {
    let device = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    let numbered_device = device
        .strip_prefix("COM")
        .or_else(|| device.strip_prefix("LPT"))
        .is_some_and(|suffix| {
            matches!(
                suffix,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        });
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.ends_with(['.', ' '])
        && name.encode_utf16().count() <= 255
        && !numbered_device
        && !matches!(
            device.as_str(),
            "CON" | "NUL" | "PRN" | "AUX" | "CONIN$" | "CONOUT$"
        )
        && !name.chars().any(|c| {
            c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '\\' | '/' | '|' | '?' | '*')
        })
}

pub fn document_path(directory: &Path, name: &str) -> Result<PathBuf, String> {
    if name.len() > 2048 {
        return Err("工具文档路径过长。".into());
    }
    let mut path = directory.to_path_buf();
    for part in name.split('/') {
        if !valid_component(part) {
            return Err("工具文档路径无效。".into());
        }
        path = checked_child(&path, part)?;
    }
    Ok(path)
}

fn snapshot(path: &Path, limit: Option<usize>) -> Result<Snapshot, ServiceError> {
    let Some(bytes) =
        file_io::read_regular_limited(path, limit.map_or(u64::MAX, |limit| limit as u64))
            .map_err(|e| e.to_string())?
    else {
        return Ok(Snapshot {
            text: None,
            revision: None,
        });
    };
    let revision = format!("{:x}", Sha256::digest(&bytes));
    let text = String::from_utf8(bytes).map_err(|_| "工具文档不是 UTF-8。")?;
    Ok(Snapshot {
        text: Some(text),
        revision: Some(revision),
    })
}

pub fn read(directory: &Path, name: &str) -> Result<Snapshot, ServiceError> {
    snapshot(&document_path(directory, name)?, Some(MAX_DOCUMENT_SIZE))
}

pub fn write(
    directory: &Path,
    name: &str,
    text: &str,
    expected: Option<&str>,
) -> Result<String, ServiceError> {
    write_text(directory, name, text, expected, Some(MAX_DOCUMENT_SIZE))
}

pub(crate) fn write_text(
    directory: &Path,
    name: &str,
    text: &str,
    expected: Option<&str>,
    limit: Option<usize>,
) -> Result<String, ServiceError> {
    if limit.is_some_and(|limit| text.len() > limit) {
        return Err(ServiceError::new(
            ErrorCode::InvalidInput,
            "工具文档超出大小限制。",
        ));
    }
    let lock = file_io::resource_lock(directory).map_err(|e| e.to_string())?;
    let _transaction = lock.lock().map_err(|_| "工具文档服务不可用。")?;
    write_locked(directory, name, text, expected, limit)
}

pub(crate) fn write_locked(
    directory: &Path,
    name: &str,
    text: &str,
    expected: Option<&str>,
    limit: Option<usize>,
) -> Result<String, ServiceError> {
    let path = document_path(directory, name)?;
    let current = snapshot(&path, limit)?;
    if current.revision.as_deref() != expected {
        return Err(ServiceError::new(
            ErrorCode::Conflict,
            "工具文档已变更，请重新读取后再保存。",
        ));
    }
    if let Some(parent) = path.parent() {
        file_io::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    file_io::write_atomic_if_unchanged(
        &path,
        current.text.as_deref().map(str::as_bytes),
        text.as_bytes(),
        limit.map_or(u64::MAX, |limit| limit as u64),
    )
    .map_err(|error| {
        if error.kind() == ErrorKind::AlreadyExists {
            ServiceError::new(ErrorCode::Conflict, error.to_string())
        } else {
            error.to_string().into()
        }
    })?;
    Ok(format!("{:x}", Sha256::digest(text)))
}

fn list(directory: &Path, name: &str) -> Result<Vec<FileEntry>, String> {
    let path = document_path(directory, name)?;
    list_directory(&path)
}

pub(crate) fn list_directory(path: &Path) -> Result<Vec<FileEntry>, String> {
    let entries = match file_io::read_dir(path) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.to_string()),
    };
    let mut files = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let Some(name) = entry
            .file_name()
            .into_string()
            .ok()
            .filter(|name| valid_component(name))
        else {
            continue;
        };
        let metadata = match file_io::symlink_metadata(entry.path()) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => return Err(error.to_string()),
        };
        if metadata.is_file() && !redirected(&metadata) {
            files.push(FileEntry {
                name,
                modified_at_utc: metadata.modified().ok().map(|modified| {
                    chrono::DateTime::<chrono::Utc>::from(modified)
                        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
                }),
            });
        }
    }
    Ok(files)
}

pub(crate) fn runtime_directory(app: &AppHandle, tool: &str) -> Result<PathBuf, String> {
    let root = app.state::<DataRoot>();
    app.state::<crate::runtime::app_paths::AppPaths>()
        .tool_runtime_dir(tool, &root)
}

fn move_file(directory: &Path, from: &str, to: &str) -> Result<(), String> {
    let lock = file_io::resource_lock(directory).map_err(|e| e.to_string())?;
    let _transaction = lock.lock().map_err(|_| "工具文档服务不可用。")?;
    let from = document_path(directory, from)?;
    let to = document_path(directory, to)?;
    if !file_io::symlink_metadata(&from)
        .map_err(|e| e.to_string())?
        .is_file()
    {
        return Err("只能移动工具目录中的文件。".into());
    }
    if let Some(parent) = to.parent() {
        file_io::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    file_io::rename_new(&from, &to).map_err(|e| e.to_string())
}

pub fn owns_window(window: &WebviewWindow, tool: &str) -> bool {
    builtin_tools::window_identity(window.label()).is_some_and(|(owner, _)| owner == tool)
}

#[tauri::command]
pub async fn delete_tool_document(
    window: WebviewWindow,
    tool: String,
    name: String,
    revision: String,
) -> Result<(), ServiceError> {
    if !owns_window(&window, &tool) {
        return Err(ServiceError::new(
            ErrorCode::InvalidInput,
            "窗口无权删除此工具文档。",
        ));
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let directory = directory(&app, &tool)?;
        let lock = file_io::resource_lock(&directory).map_err(|error| error.to_string())?;
        let _guard = lock.lock().map_err(|_| "工具文档服务不可用。")?;
        let path = document_path(&directory, &name)?;
        if snapshot(&path, None)?.revision.as_deref() != Some(&revision) {
            return Err(ServiceError::new(
                ErrorCode::Conflict,
                "文档已变化，未删除。",
            ));
        }
        file_io::remove_file(path).map_err(|error| error.to_string().into())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn read_tool_document(
    window: WebviewWindow,
    diagnostic: Option<crate::logging::Trace>,
    tool: String,
    name: String,
) -> Result<Snapshot, ServiceError> {
    if !owns_window(&window, &tool) {
        return Err("窗口无权读取此工具文档。".into());
    }
    let trace = crate::logging::Trace::from_ipc(diagnostic, window.label(), "document.read");
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _scope = trace.enter();
        let directory = directory(&app, &tool)?;
        snapshot(&document_path(&directory, &name)?, None)
    })
    .await
    .map_err(|e| ServiceError::from(e.to_string()))?
}

#[tauri::command]
pub async fn write_tool_document(
    window: WebviewWindow,
    diagnostic: Option<crate::logging::Trace>,
    tool: String,
    name: String,
    text: String,
    revision: Option<String>,
) -> Result<String, ServiceError> {
    if !owns_window(&window, &tool) {
        return Err("窗口无权写入此工具文档。".into());
    }
    let trace = crate::logging::Trace::from_ipc(diagnostic, window.label(), "document.save");
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        trace.step(
            "files",
            "document.save",
            300,
            serde_json::json!({
                "resource":crate::logging::resource(Path::new(&name)),"bytes":text.len()
            }),
            || {
                write_text(
                    &directory(&app, &tool)?,
                    &name,
                    &text,
                    revision.as_deref(),
                    None,
                )
            },
        )
    })
    .await
    .map_err(|e| ServiceError::from(e.to_string()))?
}

#[tauri::command]
pub async fn list_tool_files(
    window: WebviewWindow,
    tool: String,
    folder: String,
) -> Result<Vec<FileEntry>, String> {
    if !owns_window(&window, &tool) {
        return Err("窗口无权列举此工具文件。".into());
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || list(&directory(&app, &tool)?, &folder))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn move_tool_file(
    window: WebviewWindow,
    tool: String,
    from: String,
    to: String,
) -> Result<(), String> {
    if !owns_window(&window, &tool) {
        return Err("窗口无权移动此工具文件。".into());
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || move_file(&directory(&app, &tool)?, &from, &to))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(serde::Deserialize)]
pub struct DocumentChange {
    name: String,
    text: Option<String>,
    revision: Option<String>,
}

fn apply_change(root: &Path, change: &DocumentChange) -> Result<Option<String>, ServiceError> {
    let expected = change.revision.as_deref();
    if let Some(text) = &change.text {
        return write_locked(root, &change.name, text, expected, None).map(Some);
    }
    let path = document_path(root, &change.name)?;
    if snapshot(&path, None)?.revision != change.revision {
        return Err(ServiceError::new(
            ErrorCode::Conflict,
            "文档已变化，未删除。",
        ));
    }
    if expected.is_some() {
        file_io::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(None)
}

fn commit_primary_last(
    root: &Path,
    primary: DocumentChange,
    related: Vec<DocumentChange>,
) -> Result<String, ServiceError> {
    let lock = file_io::resource_lock(root).map_err(|e| e.to_string())?;
    let _guard = lock.lock().map_err(|_| "工具文档服务不可用。")?;
    let mut undo = Vec::new();
    let result = (|| {
        let text = primary.text.as_deref().ok_or("缺少主文档内容。")?;
        for change in related {
            let old = snapshot(&document_path(root, &change.name)?, None)?;
            if old.revision != change.revision {
                return Err(ServiceError::new(
                    ErrorCode::Conflict,
                    "关联文档已变化，请重新读取。",
                ));
            }
            if old.text != change.text {
                let revision = apply_change(root, &change)?;
                undo.push(DocumentChange {
                    name: change.name,
                    text: old.text,
                    revision,
                });
            }
        }
        write_locked(root, &primary.name, text, primary.revision.as_deref(), None)
    })();
    if result.is_err() {
        let mut failed = false;
        for change in undo.into_iter().rev() {
            failed |= apply_change(root, &change).is_err();
        }
        if failed {
            return Err("保存失败，部分关联文档无法恢复，请检查工具目录。".into());
        }
    }
    result
}

#[tauri::command]
pub async fn commit_tool_documents(
    window: WebviewWindow,
    tool: String,
    primary: DocumentChange,
    related: Vec<DocumentChange>,
    diagnostic: Option<crate::logging::Trace>,
) -> Result<String, ServiceError> {
    if !owns_window(&window, &tool) {
        return Err("未知工具窗口。".into());
    }
    let app = window.app_handle().clone();
    let trace = crate::logging::Trace::from_ipc(diagnostic, window.label(), "document.commit");
    tauri::async_runtime::spawn_blocking(move || {
        let _scope = trace.enter();
        let checks = app.state::<crate::windows::tool_close::ToolCloseChecks>();
        let _operation = checks.begin_creation()?;
        commit_primary_last(&directory(&app, &tool)?, primary, related)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn primary_conflict_restores_related_documents() {
        let root = std::env::temp_dir().join(format!("juju-commit-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let change = |name: &str, text: &str, revision| DocumentChange {
            name: name.into(),
            text: Some(text.into()),
            revision,
        };
        let rev = write(&root, "related/item", "old", None).unwrap();
        write(&root, "index", "external", None).unwrap();
        let error = commit_primary_last(
            &root,
            change("index", "new", None),
            vec![
                change("related/item", "new", Some(rev)),
                change("related/other", "created", None),
            ],
        )
        .unwrap_err();
        assert!(matches!(error.code, ErrorCode::Conflict));
        assert_eq!(
            read(&root, "related/item").unwrap().text.as_deref(),
            Some("old")
        );
        assert_eq!(read(&root, "related/other").unwrap().text, None);
        assert_eq!(
            read(&root, "index").unwrap().text.as_deref(),
            Some("external")
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn conditional_commit_never_overwrites_changed_or_out_of_scope_documents() {
        let root = std::env::temp_dir().join(format!("juju-doc-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let name = "state.json";
        assert!(read(&root, name).unwrap().revision.is_none());
        let revision = write(&root, name, "first", None).unwrap();
        std::fs::write(root.join(name), "external").unwrap();
        assert!(write(&root, name, "stale", Some(&revision)).is_err());
        assert_eq!(read(&root, name).unwrap().text.as_deref(), Some("external"));
        assert!(write(&root, "../state.json", "invalid", None).is_err());
        assert!(write(&root, "con.json", "invalid", None).is_err());
        let current = read(&root, name).unwrap();
        write(&root, name, "committed", current.revision.as_deref()).unwrap();
        assert_eq!(
            read(&root, name).unwrap().text.as_deref(),
            Some("committed")
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn nested_files_can_be_moved_case_only_and_existing_targets_are_not_replaced() {
        let root = std::env::temp_dir().join(format!("juju-doc-move-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        write_text(&root, "documents/算费 Example.json", "first", None, None).unwrap();
        write_text(&root, "documents/occupied.json", "second", None, None).unwrap();
        assert!(
            move_file(
                &root,
                "documents/算费 Example.json",
                "documents/occupied.json"
            )
            .is_err()
        );
        move_file(
            &root,
            "documents/算费 Example.json",
            "documents/算费 example.JSON",
        )
        .unwrap();
        assert!(
            list(&root, "documents")
                .unwrap()
                .iter()
                .any(|file| file.name == "算费 example.JSON")
        );
        assert!(write_text(&root, "documents/occupied.json", "new", None, None).is_err());
        assert_eq!(
            read(&root, "documents/occupied.json")
                .unwrap()
                .text
                .as_deref(),
            Some("second")
        );
        assert!(document_path(&root, "documents/COn.test.json").is_err());
        assert!(document_path(&root, ".trash/../outside.json").is_err());
        assert!(document_path(&root, "documents/abc.json:other").is_err());
        move_file(
            &root,
            "documents/算费 example.JSON",
            ".trash/算费 example.JSON",
        )
        .unwrap();
        assert_eq!(
            read(&root, ".trash/算费 example.JSON")
                .unwrap()
                .text
                .as_deref(),
            Some("first")
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
