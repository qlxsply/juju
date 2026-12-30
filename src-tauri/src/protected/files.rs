use super::{Error, LIMIT, Result};
use crate::filesystem::{file_io, tool_documents};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

pub fn path(dir: &Path, name: &str) -> Result<PathBuf> {
    if !tool_documents::valid_component(name) {
        return Err(Error::Denied);
    }
    tool_documents::document_path(dir, name).map_err(|_| Error::Denied)
}
pub fn list(dir: &Path) -> Result<Value> {
    let mut names = Vec::new();
    for item in std::fs::read_dir(dir)? {
        let entry = item?;
        if entry.file_type()?.is_file()
            && let Ok(name) = entry.file_name().into_string()
        {
            names.push(name);
        }
    }
    Ok(json!(names))
}
pub fn read(path: &Path) -> Result<Value> {
    let raw = file_io::read_regular_limited(path, LIMIT)?;
    let text = raw
        .as_deref()
        .map(std::str::from_utf8)
        .transpose()
        .map_err(|_| Error::Invalid)?;
    Ok(json!({"text":text,"revision":raw.as_deref().map(revision)}))
}
fn revision(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
pub fn check(path: &Path, expected: Option<&str>) -> Result<Option<Vec<u8>>> {
    let raw = file_io::read_regular_limited(path, LIMIT)?;
    if raw.as_deref().map(revision).as_deref() != expected {
        return Err(Error::Conflict);
    }
    Ok(raw)
}
pub fn commit(
    path: &Path,
    expected: Option<&str>,
    candidate: &[u8],
    valid: impl Fn() -> bool,
) -> Result<String> {
    if candidate.len() > LIMIT as usize {
        return Err(Error::Input);
    }
    let original = check(path, expected)?;
    let result = file_io::verified_replace(path, original.as_deref(), candidate, LIMIT, |temp| {
        if file_io::read_regular_limited(temp, LIMIT)?.as_deref() != Some(candidate) || !valid() {
            return Err(std::io::Error::other("verification"));
        }
        Ok(())
    });
    if let Err(e) = result {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            return Err(Error::Conflict);
        }
        match file_io::read_regular_limited(path, LIMIT) {
            Ok(raw) if raw.as_deref() == Some(candidate) => {}
            Ok(raw) if raw == original => return Err(Error::Io),
            _ => return Err(Error::Unknown),
        }
    }
    Ok(revision(candidate))
}
pub fn remove(path: &Path, expected: Option<&str>, valid: impl Fn() -> bool) -> Result<()> {
    let lock = file_io::resource_lock(path)?;
    let _guard = lock.lock().map_err(|_| Error::Busy)?;
    check(path, expected)?.ok_or(Error::Conflict)?;
    if !valid() {
        return Err(Error::Stopped);
    }
    std::fs::remove_file(path)?;
    Ok(())
}
