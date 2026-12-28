mod clipboard;
mod crypto;
mod lifecycle;
mod model;
#[cfg(test)]
mod tests;

use crate::{
    filesystem::{file_io, tool_documents},
    window_operations::WindowOperations,
};
use crypto::{File, Header, Hint, Keys};
use model::{Content, Selection};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    sync::{
        LazyLock, Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;
use zeroize::Zeroizing;

pub use lifecycle::{install, invalidate, start};
const LIMIT: u64 = 16 * 1024 * 1024;
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Profile {
    tool: String,
    view: String,
    format: String,
    suffix: String,
    verification: String,
    tree: [String; 3],
    labels: [String; 3],
    optional_root: bool,
    reauth_multiple: bool,
    high_risk: Vec<String>,
    secret: Vec<String>,
    partial: Vec<String>,
    warnings: Vec<String>,
}
fn profile() -> &'static Profile {
    static PROFILE: LazyLock<Profile> = LazyLock::new(|| {
        serde_json::from_str(include_str!(
            "../../../src/tools/vault/protected-document.json"
        ))
        .expect("validated document profile")
    });
    &PROFILE
}
pub fn reserved(tool: &str) -> bool {
    tool == profile().tool
}
pub fn owner(label: &str) -> bool {
    label == format!("builtin:{}:{}", profile().tool, profile().view)
}
type Result<T> = std::result::Result<T, Error>;

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Error {
    Input,
    Denied,
    Password,
    Invalid,
    Conflict,
    Stopped,
    Busy,
    Random,
    Protection,
    Io,
    Unknown,
    Cancelled,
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
struct Open {
    epoch: u64,
    instance: String,
    handle: Uuid,
    path: PathBuf,
    raw: Vec<u8>,
    file: File,
    keys: Keys,
    plan: Option<(Uuid, Selection)>,
    policy: Policy,
}
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    lock_on_blur: bool,
    lock_on_minimize: bool,
}
impl Policy {
    fn stored(app: &AppHandle) -> Result<(Self, u64)> {
        use crate::config::{config_store::ConfigFile, unified_config::UnifiedConfig};
        let (values, _) = app
            .state::<UnifiedConfig>()
            .read_tool(ConfigFile::Settings, &profile().tool)
            .map_err(|_| Error::Io)?;
        Self::parse_settings(values)
    }
    fn parse_settings(mut values: Value) -> Result<(Self, u64)> {
        if values
            .as_object_mut()
            .and_then(|map| map.remove("toolEnabled"))
            != Some(Value::Bool(true))
        {
            return Err(Error::Denied);
        }
        let ttl = values
            .as_object_mut()
            .and_then(|map| map.remove("ttl"))
            .and_then(|v| v.as_u64())
            .ok_or(Error::Input)?;
        let policy: Self = serde_json::from_value(values).map_err(|_| Error::Input)?;
        if !matches!(ttl, 5 | 10 | 15 | 20) {
            return Err(Error::Input);
        }
        Ok((policy, ttl))
    }
}
struct Draft {
    editing: Option<Uuid>,
    version: String,
    sequence: u64,
    key: Zeroizing<[u8; 32]>,
    sealed: String,
}
struct Transfer {
    id: Uuid,
    source: PathBuf,
    raw: Vec<u8>,
    target: PathBuf,
    expected: Option<Vec<u8>>,
}
#[derive(Default)]
struct Library {
    document: Option<Open>,
    drafts: std::collections::HashMap<Uuid, Draft>,
    source: Option<(Uuid, PathBuf, String)>,
    transfer: Option<Transfer>,
    failures: Option<(Uuid, String, u32)>,
}
#[derive(Default)]
pub struct Documents {
    library: Mutex<Library>,
    epoch: AtomicU64,
    clip: Mutex<clipboard::Clipboard>,
    watcher: OnceLock<std::thread::Thread>,
    current: Mutex<Option<Uuid>>,
}
fn revision(raw: &[u8]) -> String {
    format!("{:x}", Sha256::digest(raw))
}
fn read(path: &Path) -> Result<Vec<u8>> {
    file_io::read_regular_limited(path, LIMIT)?.ok_or(Error::Conflict)
}
fn path(dir: &Path, id: Uuid) -> PathBuf {
    dir.join(format!("{id}{}", profile().suffix))
}
fn load(dir: &Path, id: Uuid, expected: &str) -> Result<(File, Vec<u8>)> {
    let raw = read(&path(dir, id))?;
    if revision(&raw) != expected {
        return Err(Error::Conflict);
    }
    let file = File::parse(&raw)?;
    if file.id != id {
        return Err(Error::Invalid);
    }
    Ok((file, raw))
}
fn list(dir: &Path) -> Result<Value> {
    let mut entries = Vec::new();
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(id) = name
            .to_str()
            .and_then(|n| n.strip_suffix(&profile().suffix))
            .and_then(|n| n.parse::<Uuid>().ok())
        else {
            continue;
        };
        let raw = read(&entry.path()).ok();
        let file = raw
            .as_deref()
            .and_then(|v| File::parse(v).ok())
            .filter(|f| f.id == id);
        entries.push(json!({"id":id,"diskRevision":raw.as_deref().map(revision),"header":file.as_ref().map(File::header),"revision":file.map(|f|f.revision)}))
    }
    Ok(entries.into())
}
fn commit(
    target: &Path,
    expected: Option<&[u8]>,
    candidate: &[u8],
    verify: impl FnOnce(&File) -> Result<()>,
    valid: impl Fn() -> bool,
) -> Result<()> {
    if candidate.len() > LIMIT as usize {
        return Err(Error::Input);
    }
    let result = file_io::verified_replace(target, expected, candidate, LIMIT, |temp| {
        let raw = file_io::read_regular_limited(temp, LIMIT)?
            .ok_or_else(|| std::io::Error::other("readback"))?;
        if raw != candidate || File::parse(&raw).and_then(|file| verify(&file)).is_err() || !valid()
        {
            return Err(std::io::Error::other("verification"));
        }
        Ok(())
    });
    if let Err(e) = result {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            return Err(Error::Conflict);
        }
        match file_io::read_regular_limited(target, LIMIT) {
            Ok(raw) if raw.as_deref() == Some(candidate) => {}
            Ok(raw) if raw.as_deref() == expected => return Err(Error::Io),
            _ => return Err(Error::Unknown),
        }
    }
    Ok(())
}
impl Open {
    fn check(&self) -> Result<()> {
        if read(&self.path)? != self.raw {
            return Err(Error::Conflict);
        }
        Ok(())
    }
    fn snapshot(&self, draft: Option<&Draft>) -> Result<Value> {
        let version = revision(&self.raw);
        Ok(
            json!({"documentHandle":self.handle,"diskRevision":version,"revision":self.file.revision,"id":self.file.id,
            "header":self.file.header(),"data":self.file.read(&self.keys)?.projection()?,
            "hintDamaged":self.file.hint.as_ref().is_some_and(|h|h.read(self.file.id).is_err()),
            "draftAvailable":draft.is_some_and(|d|d.version==version)}),
        )
    }
    fn persist(
        &mut self,
        mut file: File,
        content: &Content,
        new_password: Option<&str>,
        valid: impl Fn() -> bool,
    ) -> Result<()> {
        let next = new_password.map(|pw| file.reset(pw)).transpose()?;
        let raw = file.write(next.as_ref().unwrap_or(&self.keys), content)?;
        let expected = (!self.raw.is_empty()).then_some(self.raw.as_slice());
        commit(
            &self.path,
            expected,
            &raw,
            |saved| {
                let reopened = new_password.map(|pw| saved.unlock(pw)).transpose()?;
                if saved.read(reopened.as_ref().unwrap_or(&self.keys))? != *content {
                    return Err(Error::Invalid);
                }
                Ok(())
            },
            valid,
        )?;
        if let Some(keys) = next {
            self.keys = keys
        }
        self.file = file;
        self.raw = raw;
        self.plan = None;
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Request {
    List,
    Duplicate {
        name: String,
        current: Zeroizing<String>,
        password: Zeroizing<String>,
        repeat: Zeroizing<String>,
    },
    Create {
        header: Header,
        password: Zeroizing<String>,
        repeat: Zeroizing<String>,
        hint: String,
        description: String,
        policy: Policy,
    },
    Open {
        id: Uuid,
        disk_revision: String,
        password: Zeroizing<String>,
        policy: Policy,
    },
    ResetFailures,
    ChooseSource,
    Inspect {
        source: Uuid,
        password: Zeroizing<String>,
    },
    Restore {
        plan: Uuid,
        current: Option<Zeroizing<String>>,
        separate: bool,
    },
    Clear {
        operation: Uuid,
    },
    Close,
    Policy {
        policy: Policy,
    },
    Search {
        text: Zeroizing<String>,
    },
    Reveal {
        field: Uuid,
        password: Option<Zeroizing<String>>,
    },
    Prepare {
        selection: Selection,
    },
    Cancel,
    Publish {
        plan: Uuid,
        confirmed: bool,
        password: Option<Zeroizing<String>>,
        ttl: u64,
    },
    Stage {
        data: Content,
        sequence: u64,
        editing: Option<Uuid>,
    },
    ResumeDraft,
    DiscardDraft,
    Save {
        sequence: u64,
    },
    UpdateHeader {
        header: Header,
        description: String,
    },
    ChangeHint {
        password: Zeroizing<String>,
        hint: String,
    },
    Verify,
    Backup,
    Rekey {
        hint: Option<String>,
        current: Zeroizing<String>,
        password: Zeroizing<String>,
        repeat: Zeroizing<String>,
    },
    Remove {
        password: Zeroizing<String>,
        confirmed: bool,
    },
}

fn password_pair(first: &str, second: &str) -> Result<()> {
    if first != second || first.is_empty() || first.len() > 4096 {
        return Err(Error::Input);
    }
    Ok(())
}
fn dialog(window: &WebviewWindow, save: bool) -> Result<PathBuf> {
    let builder = window
        .dialog()
        .file()
        .set_parent(window)
        .add_filter("加密文档", &["json"]);
    let selected = if save {
        builder.blocking_save_file()
    } else {
        builder.blocking_pick_file()
    };
    let p = selected
        .ok_or(Error::Cancelled)?
        .into_path()
        .map_err(|_| Error::Input)?;
    if save && p.exists() {
        return Err(Error::Conflict);
    }
    Ok(p)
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
        lib.source = None;
        lib.transfer = None;
        lib.failures = None;
        if let Some(open) = lib.document.take() {
            if let Ok(mut current) = self.current.lock() {
                *current = None
            }
            let _ = app.emit_to(
                format!("builtin:{}:{}", profile().tool, profile().view),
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
            let (_, configured) = Policy::stored(app)?;
            if ttl > configured {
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
            Request::Clear { operation } => return self.clear(app, Some(*operation)),
            Request::Create { policy, .. }
            | Request::Open { policy, .. }
            | Request::Policy { policy } => {
                let (stored, _) = Policy::stored(app)?;
                if stored.lock_on_blur != policy.lock_on_blur
                    || stored.lock_on_minimize != policy.lock_on_minimize
                {
                    return Err(Error::Conflict);
                }
            }
            Request::Close => {
                if handle.is_none() || *self.current.lock().map_err(|_| Error::Stopped)? != handle {
                    return Err(Error::Stopped);
                }
                invalidate(app, "manual");
                return Ok(Value::Null);
            }
            _ => {}
        }
        let dir = tool_documents::scoped_directory(app, &profile().tool).map_err(|_| Error::Io)?;
        if matches!(request, Request::List) {
            return list(&dir);
        }
        let mut guard = self.library.try_lock().map_err(|_| Error::Busy)?;
        let lib = &mut *guard;
        if !valid() {
            return Err(Error::Stopped);
        }
        let now = chrono::Utc::now().to_rfc3339();
        let create_file = |header: Header, hint: &str, password: &str, data: &Content| {
            let id = Uuid::new_v4();
            let mut file = File::new(id, header, hint)?;
            let keys = file.reset(password)?;
            let raw = file.write(&keys, data)?;
            let target = path(&dir, id);
            commit(
                &target,
                None,
                &raw,
                |saved| {
                    if saved.read(&saved.unlock(password)?)? != *data {
                        return Err(Error::Invalid);
                    }
                    Ok(())
                },
                valid,
            )?;
            Ok::<_, Error>((file, keys, raw, target))
        };
        match request {
            Request::ResetFailures => {
                lib.source = None;
                lib.failures = None;
                lib.transfer = None;
                return Ok(Value::Null);
            }
            Request::Create {
                header,
                password,
                repeat,
                hint,
                description,
                policy,
            } => {
                if lib.document.is_some() {
                    return Err(Error::Busy);
                }
                password_pair(&password, &repeat)?;
                let data = Content {
                    nodes: vec![],
                    created: now.clone(),
                    updated: now,
                    description,
                };
                let (file, keys, raw, target) = create_file(header, &hint, &password, &data)?;
                lib.document = Some(Open {
                    epoch,
                    instance,
                    handle: Uuid::new_v4(),
                    file,
                    keys,
                    raw,
                    path: target,
                    policy,
                    plan: None,
                });
            }
            Request::Open {
                id,
                disk_revision,
                password,
                policy,
            } => {
                if lib.document.is_some() {
                    return Err(Error::Busy);
                }
                let (file, raw) = load(&dir, id, &disk_revision)?;
                let keys = match file.unlock(&password) {
                    Err(Error::Password) => {
                        let count = lib
                            .failures
                            .as_ref()
                            .filter(|(prev, d, _)| *prev == id && d == &disk_revision)
                            .map_or(1, |(_, _, c)| c.saturating_add(1));
                        lib.failures = Some((id, disk_revision, count));
                        let hint = if count >= 3 {
                            file.hint
                                .as_ref()
                                .map(|h| h.read(id).unwrap_or_else(|_| "提示已损坏".into()))
                        } else {
                            None
                        };
                        log::info!("protected open verificationFailed");
                        return Ok(json!({"failed":true,"hint":hint}));
                    }
                    result => result?,
                };
                file.read(&keys)?;
                if !valid() {
                    return Err(Error::Stopped);
                }
                lib.document = Some(Open {
                    epoch,
                    instance,
                    handle: Uuid::new_v4(),
                    file,
                    keys,
                    raw,
                    path: path(&dir, id),
                    policy,
                    plan: None,
                });
            }
            Request::ChooseSource => {
                if lib.document.is_some() {
                    return Err(Error::Busy);
                }
                lib.source = None;
                lib.transfer = None;
                let source = dialog(window, false)?;
                let raw = read(&source)?;
                let file = File::parse(&raw)?;
                let ticket = Uuid::new_v4();
                lib.source = Some((ticket, source, revision(&raw)));
                return Ok(
                    json!({"ticket":ticket,"name":file.header().name,"revision":file.revision}),
                );
            }
            Request::Inspect {
                source: ticket,
                password,
            } => {
                if lib.document.is_some() {
                    return Err(Error::Busy);
                }
                lib.transfer = None;
                let (_, source, expected_source) = lib
                    .source
                    .as_ref()
                    .filter(|(id, _, _)| *id == ticket)
                    .ok_or(Error::Stopped)?;
                let raw = read(&source)?;
                if revision(&raw) != *expected_source {
                    return Err(Error::Conflict);
                }
                let file = File::parse(&raw)?;
                file.read(&file.unlock(&password)?)?;
                let target = path(&dir, file.id);
                let expected = file_io::read_regular_limited(&target, LIMIT)?;
                let plan = Uuid::new_v4();
                let result = json!({"plan":plan,"name":file.header().name,"revision":file.revision,"exists":expected.is_some(),"source":source.file_name().and_then(|f|f.to_str())});
                lib.transfer = Some(Transfer {
                    id: plan,
                    source: source.clone(),
                    raw,
                    target,
                    expected,
                });
                lib.source = None;
                return Ok(result);
            }
            Request::Restore {
                plan,
                current,
                separate,
            } => {
                if lib.document.is_some() {
                    return Err(Error::Busy);
                }
                let transfer = lib
                    .transfer
                    .as_ref()
                    .filter(|t| t.id == plan)
                    .ok_or(Error::Stopped)?;
                if read(&transfer.source)? != transfer.raw {
                    return Err(Error::Conflict);
                }
                let mut target = transfer.target.clone();
                let mut expected = transfer.expected.as_deref();
                if separate {
                    target = dialog(window, true)?;
                    expected = None
                }
                if let Some(raw) = expected {
                    let old = File::parse(raw)?;
                    old.read(&old.unlock(current.as_deref().ok_or(Error::Denied)?)?)?;
                }
                commit(&target, expected, &transfer.raw, |_| Ok(()), valid)?;
                lib.transfer = None;
                return Ok(Value::Null);
            }
            _ => {
                let doc = lib
                    .document
                    .as_mut()
                    .filter(|d| {
                        Some(d.handle) == handle && d.instance == instance && d.epoch == epoch
                    })
                    .ok_or(Error::Stopped)?;
                let version = revision(&doc.raw);
                if disk.as_deref() != Some(&version) {
                    return Err(Error::Conflict);
                }
                if let Request::Policy { policy } = request {
                    doc.policy = policy;
                    return Ok(Value::Null);
                }
                if doc.path != path(&dir, doc.file.id) {
                    return Err(Error::Conflict);
                }
                doc.check()?;
                let mut data = doc.file.read(&doc.keys)?;
                let mut file = doc.file.clone();
                let verify = |password: &str| doc.file.unlock(password).map(|_| ());
                match request {
                    Request::Duplicate {
                        name,
                        current,
                        password,
                        repeat,
                    } => {
                        verify(&current)?;
                        password_pair(&password, &repeat)?;
                        doc.check()?;
                        let mut header = file.header();
                        header.name = name;
                        data.created = now.clone();
                        data.updated = now;
                        create_file(header, "", &password, &data)?;
                        return Ok(Value::Null);
                    }
                    Request::Search { text } => return Ok(json!(data.search(&text)?)),
                    Request::Reveal { field, password } => {
                        if let Some(password) = &password {
                            verify(password)?
                        }
                        return Ok(json!(data.reveal(field, password.is_some())?));
                    }
                    Request::Prepare { selection } => {
                        doc.plan = None;
                        let summary = data.copy(&selection, None)?;
                        let plan = Uuid::new_v4();
                        doc.plan = Some((plan, selection));
                        return Ok(json!({"plan":plan,"summary":summary}));
                    }
                    Request::Cancel => {
                        doc.plan = None;
                        return Ok(Value::Null);
                    }
                    Request::Publish {
                        plan,
                        confirmed,
                        password,
                        ttl,
                    } => {
                        let (_, selection) = doc
                            .plan
                            .take()
                            .filter(|(id, _)| *id == plan)
                            .ok_or(Error::Stopped)?;
                        let summary = data.copy(&selection, None)?;
                        if summary.confirm && !confirmed {
                            return Err(Error::Denied);
                        }
                        if summary.reauth {
                            verify(password.as_deref().ok_or(Error::Denied)?)?
                        }
                        let mut text = Zeroizing::new(String::new());
                        data.copy(&selection, Some(&mut text))?;
                        doc.check()?;
                        return publish(&text, ttl);
                    }
                    Request::Stage {
                        data: mut next,
                        sequence,
                        editing,
                    } => {
                        if lib
                            .drafts
                            .get(&file.id)
                            .is_some_and(|d| d.version == version && d.sequence >= sequence)
                        {
                            return Err(Error::Conflict);
                        }
                        if let Some(draft) =
                            lib.drafts.get(&file.id).filter(|d| d.version == version)
                        {
                            let prior: Content = crypto::decode(&crypto::unseal(
                                &draft.key,
                                file.id.as_bytes(),
                                &draft.sealed,
                            )?)?;
                            next.merge(&prior, &data)?;
                        } else {
                            next.merge(&data, &data)?;
                        }
                        let key = Zeroizing::new(crypto::random()?);
                        let sealed =
                            crypto::seal(&key, file.id.as_bytes(), &crypto::encode(&next)?)?;
                        lib.drafts.insert(
                            file.id,
                            Draft {
                                editing,
                                version,
                                sequence,
                                key,
                                sealed,
                            },
                        );
                        return Ok(Value::Null);
                    }
                    Request::DiscardDraft => {
                        lib.drafts.remove(&file.id);
                        return Ok(Value::Null);
                    }
                    Request::ResumeDraft | Request::Save { .. } => {
                        let draft = lib
                            .drafts
                            .get(&file.id)
                            .filter(|d| d.version == version)
                            .ok_or(Error::Conflict)?;
                        data = crypto::decode(&crypto::unseal(
                            &draft.key,
                            file.id.as_bytes(),
                            &draft.sealed,
                        )?)?;
                        if let Request::Save { sequence } = request {
                            if draft.sequence != sequence {
                                return Err(Error::Conflict);
                            }
                        } else {
                            return Ok(
                                json!({"data":data.projection()?,"sequence":draft.sequence,"editing":draft.editing}),
                            );
                        }
                    }
                    Request::Verify => return Ok(Value::Null),
                    Request::Backup => {
                        let target = dialog(window, true)?;
                        doc.check()?;
                        commit(
                            &target,
                            None,
                            &doc.raw,
                            |copy| copy.verify(&doc.keys),
                            valid,
                        )?;
                        return Ok(Value::Null);
                    }
                    Request::UpdateHeader {
                        header,
                        description,
                    } => {
                        file.set_header(header)?;
                        data.description = description
                    }
                    Request::ChangeHint { password, hint } => {
                        verify(&password)?;
                        file.hint = Hint::new(file.id, &hint)?
                    }
                    Request::Rekey {
                        hint,
                        current,
                        password,
                        repeat,
                    } => {
                        verify(&current)?;
                        password_pair(&password, &repeat)?;
                        if password == current {
                            return Err(Error::Input);
                        }
                        if let Some(text) = hint {
                            file.hint = Hint::new(file.id, &text)?;
                        }
                        self.clear(app, None)?;
                        doc.persist(file, &data, Some(&password), valid)?;
                        lib.drafts.remove(&doc.file.id);
                        self.close_inner(app, lib, "rekey");
                        return Ok(Value::Null);
                    }
                    Request::Remove {
                        password,
                        confirmed,
                    } => {
                        if !confirmed {
                            return Err(Error::Denied);
                        }
                        verify(&password)?;
                        let lock = file_io::resource_lock(&doc.path)?;
                        let _guard = lock.lock().map_err(|_| Error::Busy)?;
                        doc.check()?;
                        if !valid() {
                            return Err(Error::Stopped);
                        }
                        std::fs::remove_file(&doc.path)?;
                        lib.drafts.remove(&doc.file.id);
                        self.close_inner(app, lib, "remove");
                        self.clear(app, None)?;
                        return Ok(Value::Null);
                    }
                    _ => return Err(Error::Input),
                }
                data.updated = now;
                doc.persist(file, &data, None, valid)?;
                lib.drafts.remove(&doc.file.id);
            }
        }
        lib.failures = None;
        lib.source = None;
        lib.transfer = None;
        *self.current.lock().map_err(|_| Error::Stopped)? =
            lib.document.as_ref().map(|doc| doc.handle);
        let doc = lib.document.as_ref().ok_or(Error::Stopped)?;
        doc.snapshot(lib.drafts.get(&doc.file.id))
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
    let operation = match request {
        Request::Open { .. } => "open",
        Request::Create { .. } => "create",
        Request::Duplicate { .. } => "duplicate",
        Request::Publish { .. } => "copy",
        Request::Save { .. } => "save",
        Request::Close => "close",
        Request::Rekey { .. } => "rekey",
        _ => "document",
    };
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<Documents>();
        let start = Instant::now();
        let result = state.execute(
            &window,
            instance,
            document_handle,
            disk_revision,
            request,
            epoch,
        );
        if operation != "document" || result.is_err() {
            let code = match &result {
                Ok(value) if value.get("failed") == Some(&Value::Bool(true)) => {
                    json!("verificationFailed")
                }
                Ok(_) => json!("ok"),
                Err(error) => json!(error),
            };
            crate::logging::Trace::root(&profile().tool, "document", "user").event(
                log::Level::Info,
                "protected",
                operation,
                "受保护文档操作",
                json!({"result":code,"durationMs":start.elapsed().as_millis()}),
            );
        }
        if let Some(thread) = state.watcher.get() {
            thread.unpark()
        }
        if operation != "close" && state.epoch.load(Ordering::Acquire) != epoch {
            return Err(Error::Stopped);
        }
        result
    })
    .await
    .map_err(|_| Error::Stopped)?
}
