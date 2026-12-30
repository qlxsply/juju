mod clipboard;
mod crypto;
mod files;
mod lifecycle;
#[cfg(test)]
mod tests;

use crate::{filesystem::tool_documents, window_operations::WindowOperations};
pub use lifecycle::{install, invalidate, start};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    path::PathBuf,
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use uuid::Uuid;
use zeroize::Zeroizing;

const LIMIT: u64 = 16 * 1024 * 1024;
// 授权名单仅限定调用窗口和工具目录。文件格式由调用方管理。
const TOOL: &str = "vault";
const OWNER: &str = "builtin:vault:main";
pub fn reserved(tool: &str) -> bool {
    tool == TOOL
}
pub fn owner(label: &str) -> bool {
    label == OWNER
}
type Result<T> = std::result::Result<T, Error>;
#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Error {
    Input,
    Denied,
    Invalid,
    Conflict,
    Stopped,
    Busy,
    ClipboardUnavailable,
    Random,
    Protection,
    Io,
    Unknown,
}
impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            Self::Conflict
        } else {
            Self::Io
        }
    }
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Policy {
    lock_on_blur: bool,
    lock_on_minimize: bool,
}
impl Policy {
    fn stored(app: &AppHandle) -> Result<(Self, u64)> {
        use crate::config::{config_store::ConfigFile, unified_config::UnifiedConfig};
        let (values, _) = app
            .state::<UnifiedConfig>()
            .read_tool(ConfigFile::Settings, TOOL)
            .map_err(|_| Error::Io)?;
        Self::parse_settings(values)
    }
    fn parse_settings(values: Value) -> Result<(Self, u64)> {
        if values["toolEnabled"] != true {
            return Err(Error::Denied);
        }
        let ttl = values["ttl"]
            .as_u64()
            .filter(|n| matches!(n, 5 | 10 | 15 | 20))
            .ok_or(Error::Input)?;
        Ok((
            serde_json::from_value(values).map_err(|_| Error::Input)?,
            ttl,
        ))
    }
}
struct Open {
    epoch: u64,
    instance: String,
    handle: Uuid,
    path: PathBuf,
    revision: Option<String>,
    keys: crypto::Keyring,
    policy: Policy,
}
#[derive(Default)]
struct Library {
    document: Option<Open>,
    // 只缓存调用方已加密的临时数据，按完整路径和文件摘要隔离。
    pending: std::collections::HashMap<PathBuf, (String, String)>,
}
#[derive(Default)]
pub struct Documents {
    library: Mutex<Library>,
    epoch: AtomicU64,
    clip: Mutex<clipboard::Clipboard>,
    watcher: OnceLock<std::thread::Thread>,
}
#[derive(Deserialize)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    List,
    Read {
        name: String,
    },
    Begin {
        name: String,
        policy: Policy,
    },
    Policy {
        policy: Policy,
    },
    Check,
    Crypto {
        operation: crypto::Operation,
    },
    Cache {
        sealed: Option<String>,
    },
    LoadCache,
    Write {
        text: Zeroizing<String>,
    },
    Remove,
    Close,
    Copy {
        parts: Vec<crypto::Source>,
        ttl: u64,
    },
    CopyText {
        text: Zeroizing<String>,
        ttl: u64,
    },
    Clear {
        operation: Option<Uuid>,
    },
}
impl Documents {
    fn clear(&self, app: &AppHandle, operation: Option<Uuid>) -> Result<Value> {
        Ok(self
            .clip
            .lock()
            .map_err(|_| Error::Stopped)?
            .tick(app, true, operation)
            .into())
    }
    fn close_inner(&self, app: &AppHandle, lib: &mut Library, reason: &str) {
        if let Some(open) = lib.document.take() {
            let _ = app.emit_to(
                OWNER,
                "protected:closed",
                json!({"documentHandle":open.handle,"reason":reason}),
            );
            log::info!("protected close {reason}");
        }
    }
    fn execute(
        &self,
        window: &WebviewWindow,
        instance: String,
        handle: Option<Uuid>,
        disk: Option<String>,
        request: Request,
        epoch: u64,
    ) -> Result<Value> {
        let app = window.app_handle();
        let valid = || self.epoch.load(Ordering::Acquire) == epoch;
        let publish = |text: &str, ttl: u64| {
            if ttl > Policy::stored(app)?.1 {
                return Err(Error::Input);
            }
            let hwnd = window.hwnd().map_err(|_| Error::Stopped)?.0;
            self.clip.lock().map_err(|_| Error::Stopped)?.write(
                hwnd,
                window.label(),
                text,
                ttl,
                valid,
            )
        };
        if !valid() {
            return Err(Error::Stopped);
        }
        match &request {
            Request::Clear { operation } => return self.clear(app, *operation),
            Request::CopyText { text, ttl } => return publish(text, *ttl),
            Request::Begin { policy, .. } | Request::Policy { policy }
                if *policy != Policy::stored(app)?.0 =>
            {
                return Err(Error::Conflict);
            }
            _ => {}
        }
        // 即使目录被移除或重定向，仍须允许释放已打开的密钥。
        if matches!(request, Request::Close) {
            let mut lib = self.library.lock().map_err(|_| Error::Stopped)?;
            if !lib.document.as_ref().is_some_and(|d| {
                Some(d.handle) == handle && d.instance == instance && d.epoch == epoch
            }) {
                return Err(Error::Stopped);
            }
            self.close_inner(app, &mut lib, "manual");
            self.clear(app, None)?;
            return Ok(Value::Null);
        }
        let dir = tool_documents::scoped_directory(app, TOOL).map_err(|_| Error::Io)?;
        match &request {
            Request::List => return files::list(&dir),
            Request::Read { name } => return files::read(&files::path(&dir, name)?),
            _ => {}
        }
        let mut guard = self.library.lock().map_err(|_| Error::Stopped)?;
        let lib = &mut *guard;
        if !valid() {
            return Err(Error::Stopped);
        }
        if let Request::Begin { name, policy } = request {
            if lib.document.is_some() {
                return Err(Error::Busy);
            }
            let path = files::path(&dir, &name)?;
            files::check(&path, disk.as_deref())?;
            let id = Uuid::new_v4();
            lib.document = Some(Open {
                epoch,
                instance,
                handle: id,
                path,
                revision: disk,
                keys: Default::default(),
                policy,
            });
            return Ok(json!(id));
        }
        let doc = lib
            .document
            .as_mut()
            .filter(|d| Some(d.handle) == handle && d.instance == instance && d.epoch == epoch)
            .ok_or(Error::Stopped)?;
        if doc.revision != disk || doc.path.parent() != Some(dir.as_path()) {
            return Err(Error::Conflict);
        }
        let expected = disk.as_deref();
        match request {
            Request::Policy { policy } => doc.policy = policy,
            Request::Check => {
                files::check(&doc.path, expected)?;
            }
            Request::Crypto { operation } => return doc.keys.run(operation),
            Request::Copy { parts, ttl } => {
                let text = doc.keys.join(parts)?;
                files::check(&doc.path, expected)?;
                return publish(&text, ttl);
            }
            Request::Cache { sealed } => {
                if let Some(text) = sealed {
                    files::check(&doc.path, expected)?;
                    if text.len() > LIMIT as usize * 2 {
                        return Err(Error::Input);
                    }
                    lib.pending
                        .insert(doc.path.clone(), (disk.ok_or(Error::Conflict)?, text));
                } else {
                    lib.pending.remove(&doc.path);
                }
            }
            Request::LoadCache => {
                files::check(&doc.path, expected)?;
                return Ok(json!(
                    lib.pending
                        .get(&doc.path)
                        .filter(|(v, _)| Some(v.as_str()) == expected)
                        .map(|(_, text)| text)
                ));
            }
            Request::Write { text } => {
                let revision = files::commit(&doc.path, expected, text.as_bytes(), valid)?;
                doc.revision = Some(revision.clone());
                lib.pending.remove(&doc.path);
                return Ok(json!(revision));
            }
            Request::Remove => {
                files::remove(&doc.path, expected, valid)?;
                lib.pending.remove(&doc.path);
                self.close_inner(app, lib, "manual");
                self.clear(app, None)?;
            }
            _ => return Err(Error::Input),
        }
        Ok(Value::Null)
    }
}

#[tauri::command]
pub async fn protected_document(
    window: WebviewWindow,
    instance: String,
    document_handle: Option<Uuid>,
    disk_revision: Option<String>,
    request: Value,
) -> Result<Value> {
    if !owner(window.label())
        || !window
            .state::<WindowOperations>()
            .is_current(window.label(), &instance)
            .unwrap_or(false)
    {
        return Err(Error::Denied);
    }
    let state = window.state::<Documents>();
    lifecycle::watch(window.app_handle());
    let epoch = state.epoch.load(Ordering::Acquire);
    let request: Request = serde_json::from_value(request).map_err(|_| Error::Input)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<Documents>();
        let result = state.execute(
            &window,
            instance,
            document_handle,
            disk_revision,
            request,
            epoch,
        );
        if let Some(thread) = state.watcher.get() {
            thread.unpark()
        }
        if state.epoch.load(Ordering::Acquire) != epoch {
            return Err(Error::Stopped);
        }
        result
    })
    .await
    .map_err(|_| Error::Stopped)?
}
