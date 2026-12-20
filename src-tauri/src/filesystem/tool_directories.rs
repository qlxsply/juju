use crate::{filesystem::file_io, filesystem::tool_documents, runtime::data_root::DataRoot};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

const PREVIOUS: &str = ".juju-previous-";
const JOURNAL: &str = ".juju-swap-";
const LIMIT: usize = 16 * 1024 * 1024;

#[derive(Deserialize, Serialize)]
struct PendingSwap {
    marker: String,
    revision: String,
}

#[derive(Deserialize)]
pub struct Document {
    name: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DirectoryOperation {
    Location,
    Reveal {
        #[serde(default)]
        path: Vec<String>,
        file: Option<String>,
    },
    List {
        path: Vec<String>,
    },
    Read {
        path: Vec<String>,
        names: Vec<String>,
    },
    Publish {
        path: Vec<String>,
        files: Vec<Document>,
        marker: String,
        revision: Option<String>,
    },
    Edit {
        path: Vec<String>,
        name: String,
        file: Document,
        revision: String,
    },
    Remove {
        path: Vec<String>,
        marker: String,
        revision: String,
        empty: bool,
    },
}

fn root(local: &Path, selection: &Path) -> Result<PathBuf, String> {
    let saved = file_io::read_regular_limited(selection, 32_768).map_err(|e| e.to_string())?;
    let path = match saved.as_deref() {
        Some(value) => serde_json::from_slice::<PathBuf>(value).map_err(|e| e.to_string())?,
        None => {
            let path = tool_documents::document_path(local, "managed-directory")?;
            fs::create_dir_all(&path).map_err(|e| e.to_string())?;
            path
        }
    };
    let metadata = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
    if !metadata.is_dir() || file_io::redirected(&metadata) {
        return Err("所选位置不是普通目录。".into());
    }
    let canonical = file_io::canonicalize(&path).map_err(|e| e.to_string())?;
    if saved.is_some() && canonical != path {
        return Err("备份目录位置已改变，请重新选择。".into());
    }
    Ok(canonical)
}

fn selection_path(window: &WebviewWindow, tool: &str) -> Result<PathBuf, String> {
    tool_documents::document_path(
        &window.state::<DataRoot>().path,
        &format!("directory-selections/{tool}.json"),
    )
}

fn valid(name: &str) -> bool {
    tool_documents::valid_component(name) && !name.to_lowercase().starts_with(".juju-")
}

fn component(name: &str) -> Result<(), String> {
    if !valid(name) {
        return Err(format!("目录或文件名称无效：{name}"));
    }
    Ok(())
}

fn folder_path(root: &Path, path: &[String]) -> Result<PathBuf, String> {
    if path.len() > 8 {
        return Err("目录层级过深。".into());
    }
    for name in path {
        component(name)?;
    }
    if path.is_empty() {
        Ok(root.to_owned())
    } else {
        tool_documents::document_path(root, &path.join("/"))
    }
}

fn exists(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() && !file_io::redirected(&meta) => Ok(true),
        Ok(_) => Err("目标不是普通目录。".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.to_string()),
    }
}

fn move_folder(from: &Path, to: &Path) -> Result<(), String> {
    #[cfg(windows)]
    let result = file_io::rename_new(from, to);
    #[cfg(not(windows))]
    let result = if to.exists() {
        Err(std::io::Error::from(std::io::ErrorKind::AlreadyExists))
    } else {
        fs::rename(from, to)
    };
    result.map_err(|e| e.to_string())
}

fn discard_folder(folder: &Path, parent: &Path) -> Result<(), String> {
    let trash = parent.join(format!(".juju-trash-{}", uuid::Uuid::new_v4()));
    move_folder(folder, &trash)?;
    let _ = fs::remove_dir_all(trash);
    Ok(())
}

fn recover(parent: &Path) -> Result<(), String> {
    for entry in fs::read_dir(parent).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let Some(name) = name
            .to_str()
            .and_then(|name| name.strip_prefix(JOURNAL))
            .filter(|name| valid(name))
        else {
            continue;
        };
        let journal = entry.path();
        let Some(bytes) =
            file_io::read_regular_limited(&journal, 4096).map_err(|e| e.to_string())?
        else {
            continue;
        };
        let pending: PendingSwap = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
        let from = parent.join(format!("{PREVIOUS}{name}"));
        let to = parent.join(name);
        if exists(&from)? {
            check_revision(&from, &pending.marker, &pending.revision)?;
            if exists(&to)? {
                discard_folder(&from, parent)?;
            } else {
                move_folder(&from, &to)?;
            }
        }
        fs::remove_file(journal).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn check_revision(
    folder: &Path,
    marker: &str,
    expected: &str,
) -> Result<tool_documents::Snapshot, String> {
    component(marker)?;
    let document = tool_documents::read(folder, marker).map_err(|e| e.to_string())?;
    if document.revision.as_deref() != Some(expected) {
        return Err("目录内容已变化，请刷新后重试。".into());
    }
    Ok(document)
}

fn publish(
    parent: &Path,
    name: &str,
    files: Vec<Document>,
    marker: &str,
    revision: Option<&str>,
) -> Result<(), String> {
    component(marker)?;
    component(name)?;
    if format!("{PREVIOUS}{name}").encode_utf16().count() > 255 {
        return Err("目录名称过长。".into());
    }
    recover(parent)?;
    let destination = tool_documents::document_path(parent, name)?;
    let replacing = exists(&destination)?;
    match (replacing, revision) {
        (true, Some(expected)) => {
            check_revision(&destination, marker, expected)?;
        }
        (false, None) => {}
        _ => return Err("目录已存在或已发生变化。".into()),
    }
    if !files.iter().any(|file| file.name == marker) {
        return Err("缺少目录元数据。".into());
    }
    let staged = parent.join(format!(".juju-stage-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&staged).map_err(|e| e.to_string())?;
    let result = (|| {
        for file in files {
            component(&file.name)?;
            tool_documents::write(&staged, &file.name, &file.text, None)
                .map_err(|e| e.to_string())?;
        }
        let previous = parent.join(format!("{PREVIOUS}{name}"));
        let journal = parent.join(format!("{JOURNAL}{name}"));
        if let Some(expected) = revision {
            check_revision(&destination, marker, expected)?;
            if exists(&previous)? {
                return Err("上次的备份暂存目录仍存在。".into());
            }
            let pending = PendingSwap {
                marker: marker.into(),
                revision: expected.into(),
            };
            let text = serde_json::to_vec(&pending).map_err(|e| e.to_string())?;
            file_io::write_atomic_if_unchanged(&journal, None, &text, 4096)
                .map_err(|e| e.to_string())?;
            move_folder(&destination, &previous)?;
        }
        if let Err(error) = move_folder(&staged, &destination) {
            if replacing {
                move_folder(&previous, &destination)
                    .map_err(|restore| format!("{error}；恢复失败：{restore}"))?;
                let _ = fs::remove_file(&journal);
            }
            return Err(error);
        }
        if replacing && discard_folder(&previous, parent).is_ok() {
            let _ = fs::remove_file(journal);
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(staged);
    }
    result
}

fn apply(root: &Path, operation: DirectoryOperation) -> Result<Value, String> {
    let lock = file_io::resource_lock(root).map_err(|e| e.to_string())?;
    let _guard = lock.lock().map_err(|_| "目录服务不可用。")?;
    match operation {
        DirectoryOperation::Location => Ok(json!(root)),
        DirectoryOperation::Reveal { path, file } => {
            let folder = folder_path(root, &path)?;
            if !exists(&folder)? {
                return Err("目录不存在。".into());
            }
            let target = if let Some(name) = &file {
                component(name)?;
                let target = tool_documents::document_path(&folder, name)?;
                if !target.is_file() {
                    return Err("文件不存在。".into());
                }
                target
            } else {
                folder.clone()
            };
            #[cfg(windows)]
            let mut command = std::process::Command::new("explorer.exe");
            #[cfg(target_os = "macos")]
            let mut command = std::process::Command::new("open");
            #[cfg(not(any(windows, target_os = "macos")))]
            let mut command = std::process::Command::new("xdg-open");
            #[cfg(windows)]
            {
                let path = target.to_string_lossy();
                let path = match path.strip_prefix(r"\\?\UNC\") {
                    Some(unc) => format!(r"\\{unc}"),
                    None => path.trim_start_matches(r"\\?\").to_string(),
                };
                if file.is_some() {
                    command.arg("/select,");
                }
                command.arg(path);
            }
            #[cfg(target_os = "macos")]
            {
                if file.is_some() {
                    command.arg("-R");
                }
                command.arg(target);
            }
            #[cfg(not(any(windows, target_os = "macos")))]
            command.arg(if file.is_some() { folder } else { target });
            command.spawn().map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        DirectoryOperation::List { path } => {
            let folder = folder_path(root, &path)?;
            recover(&folder)?;
            let mut directories = Vec::new();
            for entry in fs::read_dir(folder).map_err(|e| e.to_string())? {
                let entry = entry.map_err(|e| e.to_string())?;
                if let Ok(name) = entry.file_name().into_string() {
                    if valid(&name)
                        && entry.file_type().map_err(|e| e.to_string())?.is_dir()
                        && fs::symlink_metadata(entry.path())
                            .is_ok_and(|meta| !file_io::redirected(&meta))
                    {
                        directories.push(name);
                    }
                }
            }
            Ok(json!(directories))
        }
        DirectoryOperation::Read { path, names } => {
            let folder = folder_path(root, &path)?;
            let values = names
                .iter()
                .map(|name| {
                    component(name)?;
                    tool_documents::read(&folder, name).map_err(|e| e.to_string())
                })
                .collect::<Result<Vec<_>, String>>()?;
            Ok(json!(values))
        }
        DirectoryOperation::Publish {
            path,
            files,
            marker,
            revision,
        } => {
            let (name, parent) = path.split_last().ok_or("不能替换根目录。")?;
            publish(
                &folder_path(root, parent)?,
                name,
                files,
                &marker,
                revision.as_deref(),
            )?;
            Ok(Value::Null)
        }
        DirectoryOperation::Edit {
            path,
            name,
            file,
            revision,
        } => {
            component(&name)?;
            if file.text.len() > LIMIT {
                return Err("目录元数据过大。".into());
            }
            let (old, parent) = path.split_last().ok_or("不能重命名根目录。")?;
            let folder = folder_path(root, &path)?;
            let parent = folder_path(root, parent)?;
            let target = tool_documents::document_path(&parent, &name)?;
            let current = check_revision(&folder, &file.name, &revision)?;
            if old != &name {
                move_folder(&folder, &target)?;
            }
            let result = file_io::write_atomic_if_unchanged(
                &target.join(&file.name),
                current.text.as_deref().map(str::as_bytes),
                file.text.as_bytes(),
                LIMIT as u64,
            );
            if let Err(error) = result {
                if old != &name {
                    move_folder(&target, &folder)?;
                }
                return Err(error.to_string());
            }
            Ok(Value::Null)
        }
        DirectoryOperation::Remove {
            path,
            marker,
            revision,
            empty,
        } => {
            let folder = folder_path(root, &path)?;
            let parent = folder
                .parent()
                .filter(|_| !path.is_empty())
                .ok_or("不能删除根目录。")?;
            check_revision(&folder, &marker, &revision)?;
            if empty {
                for entry in fs::read_dir(&folder).map_err(|e| e.to_string())? {
                    if entry.map_err(|e| e.to_string())?.file_name() != marker.as_str() {
                        return Err("目录非空，不能删除。".into());
                    }
                }
            }
            discard_folder(&folder, parent)?;
            Ok(Value::Null)
        }
    }
}

#[tauri::command]
pub async fn choose_tool_directory(window: WebviewWindow, tool: String) -> Result<bool, String> {
    if !tool_documents::owns_window(&window, &tool) {
        return Err("窗口无权选择此工具目录。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = window
            .dialog()
            .file()
            .set_parent(&window)
            .blocking_pick_folder()
        else {
            return Ok(false);
        };
        let path = path.into_path().map_err(|e| e.to_string())?;
        let local = tool_documents::directory(window.app_handle(), &tool)?;
        if !exists(&path)? {
            return Err("所选目录不存在。".into());
        }
        let path = file_io::canonicalize(&path).map_err(|e| e.to_string())?;
        if local.starts_with(&path) {
            return Err("请选择独立于工具数据的备份目录。".into());
        }
        let selection = selection_path(&window, &tool)?;
        fs::create_dir_all(selection.parent().ok_or("目录配置不可用。")?)
            .map_err(|e| e.to_string())?;
        let text = serde_json::to_vec(&path).map_err(|e| e.to_string())?;
        let previous =
            file_io::read_regular_limited(&selection, 32_768).map_err(|e| e.to_string())?;
        file_io::write_atomic_if_unchanged(&selection, previous.as_deref(), &text, 32_768)
            .map_err(|e| e.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn tool_directory_operation(
    window: WebviewWindow,
    diagnostic: Option<crate::logging::Trace>,
    tool: String,
    operation: DirectoryOperation,
) -> Result<Value, String> {
    if !tool_documents::owns_window(&window, &tool) {
        return Err("窗口无权访问此工具目录。".into());
    }
    let trace = crate::logging::Trace::from_ipc(diagnostic, window.label(), "directory.operation");
    tauri::async_runtime::spawn_blocking(move || {
        let _scope = trace.enter();
        let local = tool_documents::directory(window.app_handle(), &tool)?;
        apply(&root(&local, &selection_path(&window, &tool)?)?, operation)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
#[test]
fn publication_preserves_previous_directory_on_conflict_and_recovers_an_interrupted_swap() {
    let root = std::env::temp_dir().join(format!("juju-directory-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&root).unwrap();
    let files = |text: &str| {
        vec![Document {
            name: "meta.json".into(),
            text: text.into(),
        }]
    };
    publish(&root, "库", files("old"), "meta.json", None).unwrap();
    assert!(publish(&root, "库", files("new"), "meta.json", Some("wrong")).is_err());
    let path = root.join("库");
    let previous = root.join(format!("{PREVIOUS}库"));
    let current = tool_documents::read(&path, "meta.json").unwrap();
    let pending = PendingSwap {
        marker: "meta.json".into(),
        revision: current.revision.unwrap(),
    };
    fs::write(
        root.join(format!("{JOURNAL}库")),
        serde_json::to_vec(&pending).unwrap(),
    )
    .unwrap();
    move_folder(&path, &previous).unwrap();
    recover(&root).unwrap();
    let current = tool_documents::read(&path, "meta.json").unwrap();
    assert_eq!(current.text.as_deref(), Some("old"));
    let mut invalid = files("new");
    invalid.push(Document {
        name: "invalid/file.json".into(),
        text: "{}".into(),
    });
    assert!(
        publish(
            &root,
            "库",
            invalid,
            "meta.json",
            current.revision.as_deref()
        )
        .is_err()
    );
    assert_eq!(fs::read_to_string(path.join("meta.json")).unwrap(), "old");
    publish(
        &root,
        "库",
        files("new"),
        "meta.json",
        current.revision.as_deref(),
    )
    .unwrap();
    assert_eq!(fs::read_to_string(path.join("meta.json")).unwrap(), "new");
    fs::remove_dir_all(root).unwrap();
}
