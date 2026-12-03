use crate::settings::AppSettings;
use chrono::{Local, Utc};
use serde::{Deserialize, Serialize};
use std::collections::hash_map::DefaultHasher;
use crate::file_io as fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use tauri::AppHandle;
use uuid::Uuid;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JsonDocument {
    pub id: String,
    pub file_name: String,
    pub order: usize,
    pub created_at_utc: String,
    pub updated_at_utc: String,
    pub source: JsonDocumentSource,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JsonDocumentSource {
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original_file_name: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JsonDocumentSnapshot {
    pub document: JsonDocument,
    pub content: String,
    pub revision: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Metadata {
    schema_version: u8,
    sequence: Sequence,
    documents: Vec<JsonDocument>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Sequence {
    date: String,
    last: u64,
}

struct CachedMetadata {
    directory: PathBuf,
    metadata: Metadata,
}

static METADATA_CACHE: Mutex<Option<CachedMetadata>> = Mutex::new(None);
static DOCUMENT_TRANSACTION: Mutex<()> = Mutex::new(());

pub fn transaction() -> Result<MutexGuard<'static, ()>, String> {
    DOCUMENT_TRANSACTION.lock().map_err(|_| "JSON 文档缓存不可用。".into())
}

pub fn list(app: &AppHandle) -> Result<Vec<JsonDocument>, String> {
    let (_, metadata) = read_metadata(app)?;
    Ok(metadata.documents)
}

#[cfg(test)]
mod recovery_tests {
    use super::*;

    #[test]
    fn reconstructs_metadata_from_existing_documents_without_modifying_them() {
        let root = std::env::temp_dir().join(format!("juju-docs-{}", Uuid::new_v4()));
        let docs = root.join("tools/json/documents");
        fs::create_dir_all(&docs).unwrap();
        let original = b"{\"example\":true}";
        fs::write(docs.join("算费参数.json"), original).unwrap();
        fs::write(docs.join("metadata.json"), b"not valid json").unwrap();
        for broken in [None, Some("{bad"), Some(r#"{"schemaVersion":1,"sequence":{"date":"","last":0},"documents":[{"id":"x","fileName":"../bad.json","order":0,"createdAtUtc":"","updatedAtUtc":"","source":{"kind":"created"}}]}"#)] {
            let path = root.join("tools/json/metadata.json");
            if let Some(text) = broken { fs::write(&path, text).unwrap(); }
            let (directory, mut metadata) = read_metadata_at(&root).unwrap();
            let list = reconcile_documents(&directory, &mut metadata).unwrap();
            assert_eq!(list.len(), 2);
            assert!(list.iter().any(|doc| doc.file_name == "算费参数.json"));
            assert_eq!(fs::read(docs.join("算费参数.json")).unwrap(), original);
            assert_eq!(fs::read(docs.join("metadata.json")).unwrap(), b"not valid json");
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn cached_metadata_writes_and_refresh_finds_documents() {
        let _transaction = transaction().unwrap();
        let root = std::env::temp_dir().join(format!("juju-docs-cache-{}", Uuid::new_v4()));
        let docs = root.join("tools/json/documents");
        fs::create_dir_all(&docs).unwrap();
        fs::write(docs.join("first.json"), b"{}").unwrap();
        let (directory, mut metadata) = refresh_metadata_at(&root).unwrap();
        assert_eq!(metadata.documents.len(), 1);
        fs::write(docs.join("second.json"), b"{}").unwrap();
        assert_eq!(METADATA_CACHE.lock().unwrap().as_ref().unwrap().metadata.documents.len(), 1);
        let path = root.join("tools/json/metadata.json");
        let external = b"{\"external\":true}";
        fs::write(&path, external).unwrap();
        metadata.sequence.last = 1;
        write_metadata(&directory, &metadata).unwrap();
        assert_ne!(fs::read(&path).unwrap(), external);
        let (_, refreshed) = refresh_metadata_at(&root).unwrap();
        assert_eq!(refreshed.documents.len(), 2);
        assert_eq!(fs::read(docs.join("first.json")).unwrap(), b"{}");
        assert_eq!(fs::read(docs.join("second.json")).unwrap(), b"{}");
        *METADATA_CACHE.lock().unwrap() = None;
        fs::remove_dir_all(root).unwrap();
    }
}

fn reconcile_documents(directory: &Path, metadata: &mut Metadata) -> Result<Vec<JsonDocument>, String> {
    let mut known: Vec<String> = metadata
        .documents
        .iter()
        .map(|item| item.file_name.to_lowercase())
        .collect();
    let mut added = false;
    for entry in fs::read_dir(&directory).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if path
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("json"))
            && fs::is_file(&path)
            && known
                .iter()
                .all(|existing| existing != &name.to_lowercase())
        {
            let now = Utc::now().to_rfc3339();
            metadata.documents.push(JsonDocument {
                id: Uuid::new_v4().to_string(),
                file_name: name.into(),
                order: metadata.documents.len(),
                created_at_utc: now.clone(),
                updated_at_utc: now,
                source: JsonDocumentSource {
                    kind: "recovered".into(),
                    original_file_name: None,
                },
            });
            known.push(name.to_lowercase());
            added = true;
        }
    }
    let document_count = metadata.documents.len();
    metadata
        .documents
        .retain(|item| fs::is_file(directory.join(&item.file_name)));
    let removed = metadata.documents.len() != document_count;
    normalize_orders(&mut metadata.documents);
    if added || removed {
        write_metadata(&directory, &metadata)?;
    }
    metadata.documents.sort_by_key(|item| item.order);
    Ok(metadata.documents.clone())
}

pub fn open(app: &AppHandle, id: &str) -> Result<JsonDocumentSnapshot, String> {
    let (directory, metadata) = read_metadata(app)?;
    let document = find_document(&metadata, id)?.clone();
    let path = directory.join(&document.file_name);
    let content = fs::read_to_string(&path).map_err(|error| error.to_string())?;
    let revision = revision(&path, &content)?;
    Ok(JsonDocumentSnapshot {
        document,
        content,
        revision,
    })
}

pub fn create(app: &AppHandle) -> Result<JsonDocumentSnapshot, String> {
    let (directory, mut metadata) = read_metadata(app)?;
    let today = Local::now().format("%Y%m%d").to_string();
    if metadata.sequence.date != today {
        metadata.sequence = Sequence {
            date: today.clone(),
            last: 0,
        };
    }
    let mut next = metadata.sequence.last + 1;
    let file_name = loop {
        let candidate = format!("{today}-{next}.json");
        next += 1;
        if !fs::exists(directory.join(&candidate)) {
            break candidate;
        }
    };
    metadata.sequence.last = next - 1;
    let now = Utc::now().to_rfc3339();
    let document = JsonDocument {
        id: Uuid::new_v4().to_string(),
        file_name: file_name.clone(),
        order: 0,
        created_at_utc: now.clone(),
        updated_at_utc: now,
        source: JsonDocumentSource {
            kind: "created".into(),
            original_file_name: None,
        },
    };
    write_text_atomic(&directory.join(&file_name), "{}")?;
    metadata.documents.insert(0, document.clone());
    normalize_orders(&mut metadata.documents);
    if let Err(error) = write_metadata(&directory, &metadata) {
        if let Err(rollback) = fs::remove_file(directory.join(file_name)) {
            log::error!("JSON 创建回滚失败 ID={}：{rollback}", document.id);
        }
        return Err(error);
    }
    open(app, &document.id)
}

pub fn save(app: &AppHandle, id: &str, content: &str, expected: &str) -> Result<String, String> {
    let (directory, mut metadata) = read_metadata(app)?;
    let index = metadata
        .documents
        .iter()
        .position(|item| item.id == id)
        .ok_or_else(|| "文档不存在。".to_string())?;
    let path = directory.join(&metadata.documents[index].file_name);
    let current = fs::read_to_string(&path).map_err(|error| error.to_string())?;
    if revision(&path, &current)? != expected {
        return Err("文件已在外部修改；请重新加载或确认覆盖。".into());
    }
    write_text_atomic(&path, content)?;
    metadata.documents[index].updated_at_utc = Utc::now().to_rfc3339();
    write_metadata(&directory, &metadata)?;
    revision(&path, content)
}

pub fn overwrite(app: &AppHandle, id: &str, content: &str) -> Result<String, String> {
    let (directory, mut metadata) = read_metadata(app)?;
    let document = metadata
        .documents
        .iter_mut()
        .find(|item| item.id == id)
        .ok_or_else(|| "文档不存在。".to_string())?;
    let path = directory.join(&document.file_name);
    write_text_atomic(&path, content)?;
    document.updated_at_utc = Utc::now().to_rfc3339();
    write_metadata(&directory, &metadata)?;
    revision(&path, content)
}

pub fn rename(app: &AppHandle, id: &str, name: &str) -> Result<JsonDocument, String> {
    let (directory, mut metadata) = read_metadata(app)?;
    let index = metadata
        .documents
        .iter()
        .position(|item| item.id == id)
        .ok_or_else(|| "文档不存在。".to_string())?;
    let file_name = normalize_name(name)?;
    let previous = metadata.documents[index].file_name.clone();
    if file_name == previous {
        return Ok(metadata.documents[index].clone());
    }
    let target = directory.join(&file_name);
    if metadata
        .documents
        .iter()
        .any(|document| document.id != id && document.file_name.eq_ignore_ascii_case(&file_name))
        || (fs::exists(&target) && !previous.eq_ignore_ascii_case(&file_name))
    {
        return Err("同名文档已存在。".into());
    }
    fs::rename(directory.join(&previous), &target).map_err(|error| error.to_string())?;
    metadata.documents[index].file_name = file_name;
    metadata.documents[index].updated_at_utc = Utc::now().to_rfc3339();
    if let Err(error) = write_metadata(&directory, &metadata) {
        if let Err(rollback) = fs::rename(target, directory.join(previous)) {
            log::error!("JSON 重命名回滚失败 ID={id}：{rollback}");
        }
        return Err(error);
    }
    Ok(metadata.documents[index].clone())
}

pub fn delete(app: &AppHandle, id: &str) -> Result<(), String> {
    let (directory, mut metadata) = read_metadata(app)?;
    let index = metadata
        .documents
        .iter()
        .position(|item| item.id == id)
        .ok_or_else(|| "文档不存在。".to_string())?;
    let document = metadata.documents.remove(index);
    let trash = directory
        .parent()
        .ok_or_else(|| "无法定位 JSON 工具目录。".to_string())?
        .join(".trash");
    fs::create_dir_all(&trash).map_err(|error| error.to_string())?;
    let stamp = Utc::now().format("%Y%m%d-%H%M%S");
    let trash_path = trash.join(format!("{stamp}__{}", document.file_name));
    fs::rename(directory.join(&document.file_name), &trash_path)
        .map_err(|error| error.to_string())?;
    normalize_orders(&mut metadata.documents);
    if let Err(error) = write_metadata(&directory, &metadata) {
        if let Err(rollback) = fs::rename(trash_path, directory.join(document.file_name)) {
            log::error!("JSON 删除回滚失败 ID={id}：{rollback}");
        }
        return Err(error);
    }
    Ok(())
}

pub fn reorder(app: &AppHandle, id: &str, order: usize) -> Result<Vec<JsonDocument>, String> {
    let (directory, mut metadata) = read_metadata(app)?;
    reorder_documents(&mut metadata.documents, id, order)?;
    write_metadata(&directory, &metadata)?;
    Ok(metadata.documents)
}

fn reorder_documents(
    documents: &mut Vec<JsonDocument>,
    id: &str,
    order: usize,
) -> Result<(), String> {
    normalize_orders(documents);
    let current = documents
        .iter()
        .position(|item| item.id == id)
        .ok_or_else(|| "文档不存在。".to_string())?;
    let document = documents.remove(current);
    documents.insert(order.min(documents.len()), document);
    for (index, document) in documents.iter_mut().enumerate() {
        document.order = index;
    }
    Ok(())
}

pub fn import(app: &AppHandle, paths: Vec<String>) -> Result<Vec<JsonDocument>, String> {
    let (directory, mut metadata) = read_metadata(app)?;
    for source in paths {
        let source_path = PathBuf::from(source);
        if !source_path
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("json"))
        {
            continue;
        }
        let original = source_path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| "导入文件名无效。".to_string())?;
        let stem = Path::new(original)
            .file_stem()
            .and_then(|name| name.to_str())
            .unwrap_or("document");
        let mut name = normalize_name(original)?;
        let mut suffix = 2;
        while fs::exists(directory.join(&name)) {
            name = normalize_name(&format!("{stem}-{suffix}.json"))?;
            suffix += 1;
        }
        let content = fs::read_to_string(&source_path).map_err(|error| error.to_string())?;
        write_text_atomic(&directory.join(&name), &content)?;
        let now = Utc::now().to_rfc3339();
        metadata.documents.push(JsonDocument {
            id: Uuid::new_v4().to_string(),
            file_name: name,
            order: metadata.documents.len(),
            created_at_utc: now.clone(),
            updated_at_utc: now,
            source: JsonDocumentSource {
                kind: "imported".into(),
                original_file_name: Some(original.into()),
            },
        });
    }
    normalize_orders(&mut metadata.documents);
    write_metadata(&directory, &metadata)?;
    Ok(metadata.documents)
}

pub fn copy_file_to_clipboard(app: &AppHandle, id: &str) -> Result<String, String> {
    let snapshot = open(app, id)?;
    let root = PathBuf::from(AppSettings::load(app)?.data_root);
    let cache = root
        .join("tools")
        .join("json")
        .join("cache")
        .join("clipboard");
    fs::create_dir_all(&cache).map_err(|error| error.to_string())?;
    clean_expired_clipboard_files(&cache)?;
    let timestamp = Utc::now().format("%Y%m%d-%H%M%S");
    let snapshot_path = cache.join(format!("{timestamp}__{}", snapshot.document.file_name));
    write_text_atomic(&snapshot_path, &snapshot.content)?;
    set_file_drop_clipboard(&snapshot_path)?;
    Ok(snapshot_path.to_string_lossy().into_owned())
}

fn clean_expired_clipboard_files(directory: &Path) -> Result<(), String> {
    let now = std::time::SystemTime::now();
    for entry in fs::read_dir(directory).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let metadata = fs::metadata(entry.path()).map_err(|error| error.to_string())?;
        if metadata
            .modified()
            .ok()
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age > std::time::Duration::from_secs(3 * 24 * 60 * 60))
        {
            let _ = fs::remove_file(entry.path());
        }
    }
    Ok(())
}

#[cfg(windows)]
fn set_file_drop_clipboard(path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::GlobalFree;
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
    };
    use windows_sys::Win32::System::Memory::{
        GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock,
    };

    #[repr(C)]
    struct DropFiles {
        offset: u32,
        x: i32,
        y: i32,
        non_client: i32,
        wide: i32,
    }

    let wide_path: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let header = DropFiles {
        offset: std::mem::size_of::<DropFiles>() as u32,
        x: 0,
        y: 0,
        non_client: 0,
        wide: 1,
    };
    let header_bytes = unsafe {
        std::slice::from_raw_parts(
            (&header as *const DropFiles).cast::<u8>(),
            std::mem::size_of::<DropFiles>(),
        )
    };
    let mut bytes = Vec::with_capacity(header_bytes.len() + wide_path.len() * 2);
    bytes.extend_from_slice(header_bytes);
    for character in wide_path {
        bytes.extend_from_slice(&character.to_le_bytes());
    }
    bytes.extend_from_slice(&[0, 0]);

    unsafe {
        if OpenClipboard(std::ptr::null_mut()) == 0 {
            return Err("无法打开 Windows 剪贴板。".into());
        }
        if EmptyClipboard() == 0 {
            CloseClipboard();
            return Err("无法清空 Windows 剪贴板。".into());
        }
        let memory = GlobalAlloc(GMEM_MOVEABLE, bytes.len());
        if memory.is_null() {
            CloseClipboard();
            return Err("无法分配剪贴板文件数据。".into());
        }
        let destination = GlobalLock(memory).cast::<u8>();
        if destination.is_null() {
            GlobalFree(memory);
            CloseClipboard();
            return Err("无法锁定剪贴板文件数据。".into());
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), destination, bytes.len());
        GlobalUnlock(memory);
        if SetClipboardData(15, memory).is_null() {
            GlobalFree(memory);
            CloseClipboard();
            return Err("无法将 JSON 文件复制到剪贴板。".into());
        }
        CloseClipboard();
    }
    Ok(())
}

#[cfg(not(windows))]
fn set_file_drop_clipboard(_path: &Path) -> Result<(), String> {
    Err("文件剪贴板仅支持 Windows。".into())
}

fn read_metadata(app: &AppHandle) -> Result<(PathBuf, Metadata), String> {
    let root = PathBuf::from(AppSettings::load(app)?.data_root);
    let cache = METADATA_CACHE.lock().map_err(|_| "JSON 元数据缓存不可用。")?;
    if let Some(cached) = cache.as_ref().filter(|cached| cached.directory == root.join("tools/json/documents")) {
        log::debug!("缓存命中 名称=JSON元数据 路径={} 内容={:?}", cached.directory.display(), cached.metadata);
        return Ok((cached.directory.clone(), cached.metadata.clone()));
    }
    drop(cache);
    refresh_metadata_at(&root)
}

pub fn startup_check(app: &AppHandle) -> Result<(), String> {
    let _transaction = transaction()?;
    let root = PathBuf::from(AppSettings::load(app)?.data_root);
    refresh_metadata_at(&root)?;
    Ok(())
}

pub fn refresh(app: &AppHandle) -> Result<Vec<JsonDocument>, String> {
    let _transaction = transaction()?;
    let root = PathBuf::from(AppSettings::load(app)?.data_root);
    let (_, metadata) = refresh_metadata_at(&root)?;
    Ok(metadata.documents)
}

fn refresh_metadata_at(root: &Path) -> Result<(PathBuf, Metadata), String> {
    let previous = METADATA_CACHE.lock().map_err(|_| "JSON 元数据缓存不可用。")?.take();
    log::debug!("缓存失效 名称=JSON元数据 路径={} 曾有缓存={}", root.display(), previous.is_some());
    let result = (|| {
        let (directory, mut metadata) = read_metadata_at(root)?;
        reconcile_documents(&directory, &mut metadata)?;
        Ok((directory, metadata))
    })();
    let mut cache = METADATA_CACHE.lock().map_err(|_| "JSON 元数据缓存不可用。")?;
    match result {
        Ok((directory, metadata)) => {
            log::debug!("缓存更新 名称=JSON元数据 路径={} 内容={metadata:?}", directory.display());
            *cache = Some(CachedMetadata { directory: directory.clone(), metadata: metadata.clone() });
            Ok((directory, metadata))
        }
        Err(error) => { log::error!("JSON 元数据缓存刷新失败：{error}"); *cache = previous; Err(error) }
    }
}

fn read_metadata_at(root: &Path) -> Result<(PathBuf, Metadata), String> {
    let directory = root.join("tools").join("json").join("documents");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let metadata_path = directory
        .parent()
        .ok_or_else(|| "无法定位 JSON 工具目录。".to_string())?
        .join("metadata.json");
    let mut corrupted = false;
    let mut metadata = if fs::exists(&metadata_path) {
        let bytes = fs::read(&metadata_path).map_err(|error| error.to_string())?;
        match serde_json::from_slice::<Metadata>(&bytes) {
            Ok(metadata) => metadata,
            Err(_) => {
                let backup = metadata_path.with_extension(format!(
                    "json.corrupt-{}",
                    Utc::now().format("%Y%m%d%H%M%S%3f")
                ));
                let _ = fs::copy(&metadata_path, backup);
                corrupted = true;
                Metadata::default()
            }
        }
    } else {
        Metadata {
            schema_version: 1,
            sequence: Sequence {
                date: Utc::now().format("%Y%m%d").to_string(),
                last: 0,
            },
            documents: Vec::new(),
        }
    };
    let mut ids = std::collections::HashSet::new();
    let mut names = std::collections::HashSet::new();
    if metadata.schema_version != 1 || metadata.documents.iter().any(|doc| {
        let path = Path::new(&doc.file_name);
        doc.id.is_empty() || !ids.insert(doc.id.clone())
            || !names.insert(doc.file_name.to_lowercase())
            || path.components().count() != 1
            || !matches!(path.components().next(), Some(std::path::Component::Normal(_)))
            || !path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
    }) {
        corrupted = true;
        metadata = Metadata {
            schema_version: 1,
            sequence: Sequence {
                date: Utc::now().format("%Y%m%d").to_string(),
                last: 0,
            },
            documents: Vec::new(),
        };
    }
    if !fs::exists(&metadata_path) || corrupted {
        write_metadata(&directory, &metadata)?;
    }
    Ok((directory, metadata))
}

fn find_document<'a>(metadata: &'a Metadata, id: &str) -> Result<&'a JsonDocument, String> {
    metadata
        .documents
        .iter()
        .find(|item| item.id == id)
        .ok_or_else(|| "文档不存在。".into())
}

fn normalize_orders(documents: &mut [JsonDocument]) {
    documents.sort_by_key(|item| item.order);
    for (order, document) in documents.iter_mut().enumerate() {
        document.order = order;
    }
}

#[cfg(test)]
mod reorder_tests {
    use super::{normalize_orders, reorder_documents, JsonDocument, JsonDocumentSource};

    fn documents() -> Vec<JsonDocument> {
        ["a", "b", "c"]
            .iter()
            .enumerate()
            .map(|(order, id)| JsonDocument {
                id: id.to_string(),
                file_name: format!("{id}.json"),
                order,
                created_at_utc: String::new(),
                updated_at_utc: String::new(),
                source: JsonDocumentSource {
                    kind: "created".into(),
                    original_file_name: None,
                },
            })
            .collect()
    }

    #[test]
    fn reordered_documents_keep_their_new_order_after_reload_normalization() {
        let mut items = documents();
        reorder_documents(&mut items, "a", 2).unwrap();
        normalize_orders(&mut items);
        assert_eq!(
            items.iter().map(|item| item.id.as_str()).collect::<Vec<_>>(),
            ["b", "c", "a"]
        );
        assert_eq!(
            items.iter().map(|item| item.order).collect::<Vec<_>>(),
            [0, 1, 2]
        );
        reorder_documents(&mut items, "a", 0).unwrap();
        normalize_orders(&mut items);
        assert_eq!(
            items.iter().map(|item| item.id.as_str()).collect::<Vec<_>>(),
            ["a", "b", "c"]
        );
        assert!(reorder_documents(&mut items, "missing", 0).is_err());
    }
}

fn normalize_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty()
        || name.contains("..")
        || name.chars().any(|character| {
            matches!(
                character,
                '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'
            ) || character.is_control()
        })
    {
        return Err("文件名包含无效字符。".into());
    }
    let stem = Path::new(name)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("");
    let upper = stem.to_uppercase();
    if [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ]
    .contains(&upper.as_str())
    {
        return Err("文件名不能使用 Windows 保留设备名。".into());
    }
    let file_name = if name.to_lowercase().ends_with(".json") {
        name.to_string()
    } else {
        format!("{name}.json")
    };
    Ok(file_name)
}

fn revision(path: &Path, content: &str) -> Result<String, String> {
    let modified = fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .map_err(|error| error.to_string())?
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_nanos();
    let mut hasher = DefaultHasher::new();
    content.hash(&mut hasher);
    Ok(format!(
        "{}:{modified}:{:016x}",
        content.len(),
        hasher.finish()
    ))
}

fn write_metadata(directory: &Path, metadata: &Metadata) -> Result<(), String> {
    let path = directory
        .parent()
        .ok_or_else(|| "无法定位 JSON 工具目录。".to_string())?
        .join("metadata.json");
    let contents = serde_json::to_string_pretty(metadata).map_err(|error| error.to_string())?;
    let mut cache = METADATA_CACHE.lock().map_err(|_| "JSON 元数据缓存不可用。")?;
    write_text_atomic(&path, &contents)?;
    if let Some(cached) = cache.as_mut().filter(|cached| cached.directory == directory) {
        log::debug!("缓存更新 名称=JSON元数据 路径={} 内容={metadata:?}", directory.display());
        cached.metadata = metadata.clone();
    }
    Ok(())
}

fn write_text_atomic(path: &Path, content: &str) -> Result<(), String> {
    fs::write_atomic(path, content).map_err(|error| error.to_string())
}
