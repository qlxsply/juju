use crate::{
    filesystem::file_io, filesystem::tool_documents, registry::builtin_tools,
    windows::window_operations::WindowOperations,
};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};
use tauri::{Emitter, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
pub struct ToolFileDrops(Mutex<HashMap<String, FileDrop>>);

struct FileDrop {
    instance: String,
    at: Instant,
    paths: Vec<PathBuf>,
}

const DROP_TIMEOUT: Duration = Duration::from_secs(60);

impl ToolFileDrops {
    fn record(&self, label: &str, instance: String, paths: &[PathBuf]) {
        if let Ok(mut drops) = self.0.lock() {
            drops.retain(|_, drop| drop.at.elapsed() < DROP_TIMEOUT);
            drops.insert(
                label.to_string(),
                FileDrop {
                    instance,
                    at: Instant::now(),
                    paths: paths.to_vec(),
                },
            );
        }
    }

    fn take(&self, label: &str, instance: &str) -> Vec<PathBuf> {
        let Ok(mut drops) = self.0.lock() else {
            return Vec::new();
        };
        if !drops
            .get(label)
            .is_some_and(|drop| drop.instance == instance && drop.at.elapsed() < DROP_TIMEOUT)
        {
            return Vec::new();
        }
        drops.remove(label).map_or_else(Vec::new, |drop| drop.paths)
    }
}

pub fn record_drop(window: &tauri::Window, paths: &[PathBuf]) {
    if builtin_tools::window_identity(window.label()).is_none() {
        return;
    }
    let Ok(Some(instance)) = window
        .state::<WindowOperations>()
        .current_instance(window.label())
    else {
        return;
    };
    window
        .state::<ToolFileDrops>()
        .record(window.label(), instance, paths);
    if let Err(error) = window.emit_to(window.label(), "app:tool-files-dropped", ()) {
        log::warn!("无法通知工具窗口接收文件：{error}");
    }
}

#[derive(Serialize)]
pub struct ImportedText {
    name: String,
    text: String,
}

fn validate_extension(extension: &str) -> Result<(), String> {
    if extension.is_empty()
        || extension.len() > 16
        || !extension.bytes().all(|b| b.is_ascii_alphanumeric())
    {
        return Err("导入文件类型无效。".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn export_tool_text(
    window: WebviewWindow,
    tool: String,
    name: String,
    extension: String,
    text: String,
) -> Result<bool, String> {
    if !tool_documents::owns_window(&window, &tool) {
        return Err("窗口无权导出此工具文件。".into());
    }
    validate_extension(&extension)?;
    if !tool_documents::valid_component(&name) || text.len() > 64 * 1024 * 1024 {
        return Err("导出名称无效或文本超过 64 MiB。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_file_name(&name)
            .add_filter(extension.to_uppercase(), &[extension.as_str()])
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = path.into_path().map_err(|error| error.to_string())?;
        if file_io::symlink_metadata(&path)
            .is_ok_and(|meta| !meta.is_file() || file_io::redirected(&meta))
        {
            return Err("导出目标不是普通文件。".into());
        }
        file_io::write_atomic(path, text).map_err(|error| error.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn read_imports(paths: Vec<PathBuf>, extension: &str) -> Result<Vec<ImportedText>, String> {
    const FILE_LIMIT: u64 = 32 * 1024 * 1024;
    const BATCH_LIMIT: u64 = 64 * 1024 * 1024;
    let mut remaining = BATCH_LIMIT;
    paths
        .into_iter()
        .filter(|file| {
            file.extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
        })
        .map(|path| {
            if !path.is_absolute() {
                return Err("导入路径必须指向普通文件。".into());
            }
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or("导入文件名无效。")?
                .to_string();
            let bytes = file_io::read_regular_limited(&path, remaining.min(FILE_LIMIT))
                .map_err(|error| {
                    format!("无法读取 {name}（单文件上限 32 MiB，单次导入上限 64 MiB）：{error}")
                })?
                .ok_or_else(|| format!("导入文件不存在：{name}"))?;
            remaining -= bytes.len() as u64;
            let text =
                String::from_utf8(bytes).map_err(|_| format!("导入文件不是 UTF-8：{name}"))?;
            Ok(ImportedText { name, text })
        })
        .collect()
}

#[tauri::command]
pub async fn choose_tool_import_files(
    window: WebviewWindow,
    tool: String,
    extension: String,
    title: String,
) -> Result<Vec<ImportedText>, String> {
    if !tool_documents::owns_window(&window, &tool) {
        return Err("窗口无权导入此工具文件。".into());
    }
    validate_extension(&extension)?;
    tauri::async_runtime::spawn_blocking(move || {
        let chosen = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title(title)
            .add_filter(extension.to_uppercase(), &[extension.as_str()])
            .blocking_pick_files()
            .unwrap_or_default();
        let paths = chosen
            .into_iter()
            .map(|file| file.into_path().map_err(|error| error.to_string()))
            .collect::<Result<_, _>>()?;
        read_imports(paths, &extension)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn read_tool_file_drop(
    window: WebviewWindow,
    tool: String,
    extension: String,
) -> Result<Vec<ImportedText>, String> {
    if !tool_documents::owns_window(&window, &tool) {
        return Err("窗口无权导入此工具文件。".into());
    }
    validate_extension(&extension)?;
    let instance = window
        .state::<WindowOperations>()
        .current_instance(window.label())?
        .ok_or("工具窗口实例已关闭。")?;
    let paths = window
        .state::<ToolFileDrops>()
        .take(window.label(), &instance);
    tauri::async_runtime::spawn_blocking(move || read_imports(paths, &extension))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn copy_tool_file(
    window: WebviewWindow,
    tool: String,
    name: String,
) -> Result<(), String> {
    if !tool_documents::owns_window(&window, &tool) {
        return Err("窗口无权复制此工具文件。".into());
    }
    #[cfg(windows)]
    {
        let app = window.app_handle().clone();
        let copy = tauri::async_runtime::spawn_blocking(move || prepare_copy(&app, &tool, &name))
            .await
            .map_err(|e| e.to_string())??;
        let (reply, mut result) = tauri::async_runtime::channel(1);
        let owner = window.clone();
        window
            .run_on_main_thread(move || {
                let status = owner
                    .hwnd()
                    .map_err(|e| e.to_string())
                    .and_then(|hwnd| set_file_drop_clipboard(&copy, hwnd.0));
                let _ = reply.try_send(status);
            })
            .map_err(|error| error.to_string())?;
        result.recv().await.ok_or("文件剪贴板未返回结果。")?
    }
    #[cfg(not(windows))]
    {
        let _ = name;
        Err("文件剪贴板仅支持 Windows。".into())
    }
}

#[cfg(windows)]
fn prepare_copy(app: &tauri::AppHandle, tool: &str, name: &str) -> Result<PathBuf, String> {
    let root = tool_documents::directory(app, tool)?;
    let source = tool_documents::document_path(&root, name)?;
    if !file_io::symlink_metadata(&source)
        .is_ok_and(|metadata| metadata.is_file() && !tool_documents::redirected(&metadata))
    {
        return Err("要复制的工具文档不存在或不是普通文件。".into());
    }
    let cache = tool_documents::document_path(&root, "cache/clipboard")?;
    file_io::create_dir_all(&cache).map_err(|error| error.to_string())?;
    let now = SystemTime::now();
    for entry in file_io::read_dir(&cache)
        .map_err(|error| error.to_string())?
        .flatten()
    {
        let generated = entry
            .file_name()
            .to_str()
            .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok());
        let directory = entry.path();
        if generated
            && file_io::symlink_metadata(&directory).is_ok_and(|metadata| {
                metadata.is_dir()
                    && !tool_documents::redirected(&metadata)
                    && metadata
                        .modified()
                        .ok()
                        .and_then(|modified| now.duration_since(modified).ok())
                        .is_some_and(|age| age > Duration::from_secs(3 * 24 * 60 * 60))
            })
        {
            if let Ok(entries) = file_io::read_dir(&directory) {
                for file in entries.flatten() {
                    if file_io::symlink_metadata(file.path()).is_ok_and(|metadata| {
                        metadata.is_file() && !tool_documents::redirected(&metadata)
                    }) {
                        let _ = file_io::remove_file(file.path());
                    }
                }
            }
            let _ = std::fs::remove_dir(&directory);
        }
    }
    let name = source
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("文件名无效。")?;
    // A directory keeps the original name in Explorer, including long valid filenames.
    let temporary =
        tool_documents::document_path(&root, &format!("cache/clipboard/{}", uuid::Uuid::new_v4()))?;
    file_io::create_dir_all(&temporary).map_err(|error| error.to_string())?;
    let destination = temporary.join(name);
    file_io::copy(source, &destination).map_err(|error| error.to_string())?;
    Ok(destination)
}

#[cfg(windows)]
fn set_file_drop_clipboard(
    path: &Path,
    owner: windows_sys::Win32::Foundation::HWND,
) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::GlobalFree;
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
    };
    use windows_sys::Win32::System::Memory::{
        GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock,
    };

    let text = path.to_string_lossy();
    let path = if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{unc}"))
    } else {
        PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(&text))
    };
    // DROPFILES with a Unicode, double-NUL-terminated path list.
    let mut bytes = Vec::new();
    for field in [20_u32, 0, 0, 0, 1] {
        bytes.extend(field.to_le_bytes());
    }
    for character in path.as_os_str().encode_wide().chain([0, 0]) {
        bytes.extend(character.to_le_bytes());
    }
    unsafe {
        if OpenClipboard(owner) == 0 {
            return Err("无法打开 Windows 剪贴板。".into());
        }
        let write = || {
            let memory = GlobalAlloc(GMEM_MOVEABLE, bytes.len());
            if memory.is_null() {
                return Err("无法分配剪贴板文件数据。".into());
            }
            let destination = GlobalLock(memory).cast::<u8>();
            if destination.is_null() {
                GlobalFree(memory);
                return Err("无法锁定剪贴板文件数据。".into());
            }
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), destination, bytes.len());
            GlobalUnlock(memory);
            if EmptyClipboard() == 0 || SetClipboardData(15, memory).is_null() {
                GlobalFree(memory);
                return Err("无法将文件复制到剪贴板。".into());
            }
            Ok(())
        };
        let result = write();
        CloseClipboard();
        result
    }
}
