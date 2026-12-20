use crate::filesystem::file_io::redirected;
use crate::runtime::app_paths::{AppPaths, DATA_ROOT_POINTER, PENDING_DATA_ROOT_POINTER};
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

pub fn clear_local_data_on_uninstall() -> io::Result<()> {
    if !crate::runtime::app_environment::ENV.production() {
        return Err(io::Error::other("开发版不能清理正式版数据"));
    }
    let executable = fs::canonicalize(std::env::current_exe()?)?;
    let install = executable
        .parent()
        .ok_or_else(|| io::Error::other("找不到应用安装目录"))?;
    clear(&AppPaths::installed()?, install)
}

const POINTERS: [&str; 2] = [DATA_ROOT_POINTER, PENDING_DATA_ROOT_POINTER];

fn clear(paths: &AppPaths, install: &Path) -> io::Result<()> {
    let root = paths.app_root();
    let default_data = paths.default_data_root();
    let mut protected = Vec::new();
    if let Some(metadata) = metadata(root)? {
        if !metadata.is_dir() || redirected(&metadata) {
            return Err(io::Error::other("本机目录不是普通目录"));
        }
        for name in POINTERS {
            let path = root.join(name);
            let Some(metadata) = self::metadata(&path)? else {
                continue;
            };
            if !metadata.is_file() || redirected(&metadata) || metadata.len() > 65536 {
                return Err(io::Error::other("无效的数据目录指针"));
            }
            let pointer: serde_json::Value = serde_json::from_slice(&fs::read(&path)?)?;
            let selected = pointer["dataRoot"]
                .as_str()
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .ok_or_else(|| io::Error::other("无效的数据目录指针"))?;
            match fs::canonicalize(&selected) {
                Ok(selected) => {
                    if fs::canonicalize(&default_data).ok().as_ref() != Some(&selected)
                        || self::metadata(&default_data)?.is_some_and(|entry| redirected(&entry))
                    {
                        protected.push(selected);
                    }
                }
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
    }
    let mut candidates = Vec::new();
    for path in [
        default_data,
        paths.logs_dir(),
        paths.runtime_dir(),
        paths.cache_dir(),
        paths.webview_dir(),
    ] {
        let Some(metadata) = metadata(&path)? else {
            continue;
        };
        if !metadata.is_dir() || redirected(&metadata) {
            continue;
        }
        let resolved = fs::canonicalize(&path)?;
        if !overlaps(&resolved, &protected) && !is_within(install, &resolved) {
            candidates.push(path);
        }
    }
    for path in candidates {
        // On Windows remove_dir_all does not follow directory symlinks or junctions.
        fs::remove_dir_all(path)?;
    }
    if let Ok(resolved) = fs::canonicalize(root)
        && !protected.iter().any(|path| is_within(&resolved, path))
    {
        for name in POINTERS {
            let path = root.join(name);
            if metadata(&path)?.is_some_and(|entry| entry.is_file() && !redirected(&entry)) {
                fs::remove_file(path)?;
            }
        }
        match fs::remove_dir(root) {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::DirectoryNotEmpty => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

fn metadata(path: &Path) -> io::Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn is_within(path: &Path, root: &Path) -> bool {
    let mut parts = path.components();
    root.components().all(|component| {
        parts
            .next()
            .is_some_and(|part| part.as_os_str().eq_ignore_ascii_case(component.as_os_str()))
    })
}

fn overlaps(path: &Path, protected: &[PathBuf]) -> bool {
    protected
        .iter()
        .any(|selected| is_within(path, selected) || is_within(selected, path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleanup_preserves_an_overlapping_install_and_both_selected_data_locations() {
        let base = std::env::temp_dir().join(format!("juju-uninstall-{}", uuid::Uuid::new_v4()));
        let root = base.join("juju");
        let custom = root.join("logs").join("business");
        let pending = root.join("runtime").join("pending");
        for path in [&custom, &pending, &root.join("data")] {
            fs::create_dir_all(path).unwrap();
            fs::write(path.join("juju.json"), b"fixture").unwrap();
        }
        fs::write(root.join("uninstall.exe"), b"install fixture").unwrap();
        fs::write(
            root.join(POINTERS[0]),
            serde_json::json!({ "dataRoot": custom }).to_string(),
        )
        .unwrap();
        fs::write(
            root.join(POINTERS[1]),
            serde_json::json!({ "dataRoot": pending }).to_string(),
        )
        .unwrap();
        clear(
            &AppPaths::production(&base),
            &fs::canonicalize(&root).unwrap(),
        )
        .unwrap();
        assert!(!root.join("data").exists());
        assert!(!root.join(POINTERS[0]).exists());
        assert!(root.join("uninstall.exe").is_file());
        assert!(custom.join("juju.json").is_file());
        assert!(pending.join("juju.json").is_file());
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn cleanup_skips_a_managed_directory_that_contains_the_installer() {
        let base = std::env::temp_dir().join(format!("juju-uninstall-{}", uuid::Uuid::new_v4()));
        let root = base.join("juju");
        let install = root.join("data");
        fs::create_dir_all(&install).unwrap();
        fs::create_dir(root.join("logs")).unwrap();
        fs::write(install.join("unrelated.txt"), b"keep").unwrap();
        clear(
            &AppPaths::production(&base),
            &fs::canonicalize(&install).unwrap(),
        )
        .unwrap();
        assert!(install.join("unrelated.txt").is_file());
        assert!(!root.join("logs").exists());
        fs::remove_dir_all(base).unwrap();
    }
}
