use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

const WATCH_LIMIT: usize = 32;
const EVENT_LIMIT: usize = 128;
const MAX_BYTES: u64 = 16 * 1024 * 1024;
const COALESCE: Duration = Duration::from_millis(50);

#[derive(Default)]
struct Changes {
    paths: HashSet<PathBuf>,
    rescan: bool,
    ready_at: Option<Instant>,
}

struct Registration {
    path: PathBuf,
    signature: Option<(SystemTime, u64)>,
}

#[derive(Default)]
pub struct ExternalFiles {
    registered: HashMap<String, Registration>,
    changes: Arc<Mutex<Changes>>,
    watcher: Option<RecommendedWatcher>,
    directories: HashSet<PathBuf>,
}

impl ExternalFiles {
    pub fn watch(
        &mut self,
        id: &str,
        path: &Path,
        wake: impl Fn() + Send + 'static,
    ) -> Result<(), String> {
        if id.is_empty()
            || id.len() > 100
            || (!self.registered.contains_key(id) && self.registered.len() >= WATCH_LIMIT)
        {
            return Err("文件监听标识无效或订阅过多。".into());
        }
        if !path.is_absolute()
            || path
                .components()
                .any(|part| matches!(part, std::path::Component::ParentDir))
        {
            return Err("请选择外部文件的绝对路径。".into());
        }
        let parent = std::fs::canonicalize(path.parent().ok_or("文件缺少父目录。")?)
            .map_err(|e| e.to_string())?;
        let path = parent.join(path.file_name().ok_or("无效文件名。")?);
        if path.exists() && !path.is_file() {
            return Err("外部监听目标必须是文件。".into());
        }
        self.registered.insert(
            id.into(),
            Registration {
                signature: signature(&path),
                path,
            },
        );
        if self.watcher.is_none() {
            let changes = self.changes.clone();
            self.watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
                if let Ok(mut changes) = changes.lock() {
                    match event {
                        Ok(event) if event.need_rescan() => changes.rescan = true,
                        Ok(event) if !matches!(event.kind, EventKind::Access(_)) => {
                            if changes.paths.len() + event.paths.len() > EVENT_LIMIT {
                                changes.rescan = true;
                                changes.paths.clear();
                            } else {
                                changes.paths.extend(event.paths);
                            }
                        }
                        Err(_) => changes.rescan = true,
                        _ => {}
                    }
                    if changes.ready_at.is_none() && (changes.rescan || !changes.paths.is_empty()) {
                        changes.ready_at = Some(Instant::now() + COALESCE);
                        wake();
                    }
                }
            })
            .map_err(|e| log::warn!("文件监听不可用，使用定期检查：{e}"))
            .ok();
        }
        self.sync_directories();
        if let Ok(mut changes) = self.changes.lock() {
            if let Some(file) = self.registered.get(id) {
                changes.paths.insert(file.path.clone());
            }
        }
        Ok(())
    }

    pub fn unwatch(&mut self, id: &str) {
        self.registered.remove(id);
        self.sync_directories();
        if self.registered.is_empty() {
            self.watcher = None;
        }
    }

    fn sync_directories(&mut self) {
        let Some(watcher) = self.watcher.as_mut() else {
            return;
        };
        let wanted: HashSet<_> = self
            .registered
            .values()
            .filter_map(|entry| entry.path.parent())
            .map(Path::to_path_buf)
            .collect();
        self.directories.retain(|path| {
            if wanted.contains(path) && path.is_dir() {
                return true;
            }
            let _ = watcher.unwatch(path);
            false
        });
        for path in wanted {
            if !self.directories.contains(&path)
                && watcher.watch(&path, RecursiveMode::NonRecursive).is_ok()
            {
                self.directories.insert(path);
            }
        }
    }

    pub fn take_events(&mut self, scan: bool, resumed: bool, wait: &mut Duration) -> Vec<Value> {
        let Ok(mut changes) = self.changes.lock() else {
            return Vec::new();
        };
        if !scan
            && !resumed
            && let Some(at) = changes.ready_at
            && let Some(remaining) = at.checked_duration_since(Instant::now())
        {
            *wait = (*wait).min(remaining);
            return Vec::new();
        }
        let Changes { paths, rescan, .. } = std::mem::take(&mut *changes);
        drop(changes);
        if rescan || resumed {
            if let Some(watcher) = self.watcher.as_mut() {
                for watched in self.directories.drain() {
                    let _ = watcher.unwatch(&watched);
                }
            }
        }
        if scan || rescan || resumed {
            self.sync_directories();
        }
        self.registered
            .iter_mut()
            .filter_map(|(id, file)| {
                let changed = paths.contains(&file.path)
                    || paths.iter().any(|path| same_path(path, &file.path));
                if !changed && !scan && !rescan && !resumed {
                    return None;
                }
                let current = signature(&file.path);
                let publish = changed || rescan || resumed || current != file.signature;
                file.signature = current;
                publish
                    .then(|| json!({"type": "fileChanged", "id": id, "rescan": rescan || resumed}))
            })
            .collect()
    }

    pub fn path(&self, id: &str) -> Result<PathBuf, String> {
        self.registered
            .get(id)
            .map(|entry| entry.path.clone())
            .ok_or_else(|| "文件监听不存在。".into())
    }
}

fn signature(path: &Path) -> Option<(SystemTime, u64)> {
    let metadata = std::fs::metadata(path).ok()?;
    Some((metadata.modified().ok()?, metadata.len()))
}

fn same_path(left: &Path, right: &Path) -> bool {
    #[cfg(windows)]
    {
        left.to_string_lossy()
            .trim_start_matches(r"\\?\")
            .eq_ignore_ascii_case(right.to_string_lossy().trim_start_matches(r"\\?\"))
    }
    #[cfg(not(windows))]
    {
        left == right
    }
}

pub async fn read(path: PathBuf) -> Result<Value, String> {
    use tokio::io::AsyncReadExt;
    let operation = async {
        let metadata = match tokio::fs::symlink_metadata(&path).await {
            Ok(value) => value,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Value::Null),
            Err(error) => return Err(error.to_string()),
        };
        if !metadata.is_file()
            || crate::filesystem::tool_documents::redirected(&metadata)
            || metadata.len() > MAX_BYTES
        {
            return Err("外部文件不是普通文件或超过 16 MiB。".into());
        }
        let mut bytes = Vec::new();
        tokio::fs::File::open(&path)
            .await
            .map_err(|e| e.to_string())?
            .take(MAX_BYTES + 1)
            .read_to_end(&mut bytes)
            .await
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > MAX_BYTES {
            return Err("外部文件超过 16 MiB。".into());
        }
        String::from_utf8(bytes)
            .map(Value::String)
            .map_err(|_| "外部文件不是 UTF-8。".into())
    };
    tokio::time::timeout(std::time::Duration::from_secs(5), operation)
        .await
        .map_err(|_| "读取外部文件超时。")?
}

#[tauri::command]
pub async fn choose_external_file(
    window: WebviewWindow,
    tool: String,
) -> Result<Option<String>, String> {
    if !crate::filesystem::tool_documents::owns_window(&window, &tool) {
        return Err("窗口无权选择此工具的外部文件。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        window
            .app_handle()
            .dialog()
            .file()
            .set_parent(&window)
            .blocking_pick_file()
            .map(|path| {
                path.into_path()
                    .map(|path| path.to_string_lossy().into_owned())
                    .map_err(|e| e.to_string())
            })
            .transpose()
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn notices_atomic_replacement_and_ignores_updates_after_unwatch() {
        let root = std::env::temp_dir().join(format!("juju-watch-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let path = root.join("watched.json");
        fs::write(&path, "old").unwrap();
        let (wake, notifications) = std::sync::mpsc::channel();
        let mut files = ExternalFiles::default();
        files
            .watch("source", &path, move || {
                let _ = wake.send(());
            })
            .unwrap();
        let mut wait = Duration::MAX;
        files.take_events(true, false, &mut wait);
        crate::filesystem::file_io::write_atomic(&path, "new data").unwrap();
        notifications
            .recv_timeout(std::time::Duration::from_secs(2))
            .unwrap();
        let events = files.take_events(true, false, &mut wait);
        assert_eq!(
            events,
            vec![json!({"type": "fileChanged", "id": "source", "rescan": false})]
        );
        assert_eq!(
            tauri::async_runtime::block_on(read(files.path("source").unwrap())).unwrap(),
            json!("new data")
        );
        fs::remove_file(&path).unwrap();
        assert_eq!(
            files.take_events(true, true, &mut wait),
            vec![json!({"type": "fileChanged", "id": "source", "rescan": true})]
        );
        assert_eq!(
            tauri::async_runtime::block_on(read(files.path("source").unwrap())).unwrap(),
            Value::Null
        );
        files.unwatch("source");
        assert!(files.take_events(true, true, &mut wait).is_empty());
        fs::remove_dir_all(root).unwrap();
    }
}
