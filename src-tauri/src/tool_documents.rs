use crate::{builtin_tools, file_io, settings::AppSettings};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

const MAX_DOCUMENT_SIZE: usize = 16 * 1024 * 1024;
static TRANSACTION: Mutex<()> = Mutex::new(());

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
    builtin_tools::get(tool).ok_or("未知工具。")?;
    let root =
        file_io::canonicalize(AppSettings::load(app)?.data_root).map_err(|e| e.to_string())?;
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
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_type().is_symlink() || metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    metadata.file_type().is_symlink()
}

fn valid_component(name: &str) -> bool {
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

fn snapshot(path: &Path, limit: Option<usize>) -> Result<Snapshot, String> {
    match file_io::metadata(path) {
        Ok(metadata)
            if !metadata.is_file() || limit.is_some_and(|limit| metadata.len() > limit as u64) =>
        {
            return Err("工具文档类型无效或超出大小限制。".into());
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {
            return Ok(Snapshot {
                text: None,
                revision: None,
            });
        }
        Err(error) => return Err(error.to_string()),
        _ => {}
    }
    use std::io::Read;
    let mut bytes = Vec::new();
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    if let Some(limit) = limit {
        file.take(limit as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
    } else {
        (&file).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    }
    if limit.is_some_and(|limit| bytes.len() > limit) {
        return Err("工具文档超出大小限制。".into());
    }
    let revision = format!("{:x}", Sha256::digest(&bytes));
    let text = String::from_utf8(bytes).map_err(|_| "工具文档不是 UTF-8。")?;
    Ok(Snapshot {
        text: Some(text),
        revision: Some(revision),
    })
}

pub fn read(directory: &Path, name: &str) -> Result<Snapshot, String> {
    let _transaction = TRANSACTION.lock().map_err(|_| "工具文档服务不可用。")?;
    snapshot(&document_path(directory, name)?, Some(MAX_DOCUMENT_SIZE))
}

pub fn write(
    directory: &Path,
    name: &str,
    text: &str,
    expected: Option<&str>,
) -> Result<String, String> {
    write_text(directory, name, text, expected, Some(MAX_DOCUMENT_SIZE))
}

fn write_text(
    directory: &Path,
    name: &str,
    text: &str,
    expected: Option<&str>,
    limit: Option<usize>,
) -> Result<String, String> {
    if limit.is_some_and(|limit| text.len() > limit) {
        return Err("工具文档超出大小限制。".into());
    }
    let _transaction = TRANSACTION.lock().map_err(|_| "工具文档服务不可用。")?;
    let path = document_path(directory, name)?;
    if snapshot(&path, limit)?.revision.as_deref() != expected {
        return Err("工具文档已变更，请重新读取后再保存。".into());
    }
    if let Some(parent) = path.parent() {
        file_io::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if expected.is_some() {
        file_io::write_atomic(path, text).map_err(|e| e.to_string())?;
    } else {
        file_io::write_atomic_new(&path, text.as_bytes()).map_err(|e| e.to_string())?;
    }
    Ok(format!("{:x}", Sha256::digest(text)))
}

fn list(directory: &Path, name: &str) -> Result<Vec<FileEntry>, String> {
    let _transaction = TRANSACTION.lock().map_err(|_| "工具文档服务不可用。")?;
    let path = document_path(directory, name)?;
    let entries = match file_io::read_dir(&path) {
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

fn move_file(directory: &Path, from: &str, to: &str) -> Result<(), String> {
    let _transaction = TRANSACTION.lock().map_err(|_| "工具文档服务不可用。")?;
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

fn can_access(window: &WebviewWindow, tool: &str, name: &str) -> bool {
    owns_window(window, tool)
        || (window.label() == "settings"
            && name == "settings.json"
            && builtin_tools::get(tool).is_some_and(|tool| tool.settings))
}

#[tauri::command]
pub async fn read_tool_document(
    window: WebviewWindow,
    tool: String,
    name: String,
) -> Result<Snapshot, String> {
    if !can_access(&window, &tool, &name) {
        return Err("窗口无权读取此工具文档。".into());
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let directory = directory(&app, &tool)?;
        let _transaction = TRANSACTION.lock().map_err(|_| "工具文档服务不可用。")?;
        snapshot(&document_path(&directory, &name)?, None)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn write_tool_document(
    window: WebviewWindow,
    tool: String,
    name: String,
    text: String,
    revision: Option<String>,
) -> Result<String, String> {
    if !can_access(&window, &tool, &name) {
        return Err("窗口无权写入此工具文档。".into());
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = write_text(
            &directory(&app, &tool)?,
            &name,
            &text,
            revision.as_deref(),
            None,
        )?;
        if name == "settings.json"
            && let Err(error) = app.emit(&format!("{tool}:settings-file-changed"), ())
        {
            log::warn!("无法发送工具设置更新通知：{error}");
        }
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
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

#[cfg(test)]
mod tests {
    use super::*;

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
