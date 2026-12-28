use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, Weak};

type FileLocks = HashMap<PathBuf, Weak<Mutex<()>>>;
static FILE_LOCKS: LazyLock<Mutex<FileLocks>> = LazyLock::new(|| Mutex::new(HashMap::new()));

pub(crate) fn resource_lock(path: &Path) -> io::Result<Arc<Mutex<()>>> {
    let path = std::path::absolute(path)?;
    #[cfg(windows)]
    let path = {
        let path = path.to_string_lossy().replace('/', "\\");
        let path = if let Some(unc) = path.strip_prefix(r"\\?\UNC\") {
            format!(r"\\{unc}")
        } else {
            path.trim_start_matches(r"\\?\").to_owned()
        };
        PathBuf::from(path.to_lowercase())
    };
    let mut locks = FILE_LOCKS
        .lock()
        .map_err(|_| io::Error::other("文件访问锁不可用"))?;
    locks.retain(|_, lock| lock.strong_count() != 0);
    if let Some(lock) = locks.get(&path).and_then(Weak::upgrade) {
        return Ok(lock);
    }
    let lock = Arc::new(Mutex::new(()));
    locks.insert(path, Arc::downgrade(&lock));
    Ok(lock)
}

fn operation<T>(path: &Path, op: impl FnOnce() -> io::Result<T>) -> io::Result<T> {
    let lock = resource_lock(path)?;
    let _guard = lock
        .lock()
        .map_err(|_| io::Error::other("文件访问锁不可用"))?;
    op()
}

fn report<T>(
    action: &str,
    path: &Path,
    result: io::Result<T>,
    bytes: Option<usize>,
) -> io::Result<T> {
    let error = result
        .as_ref()
        .err()
        .filter(|e| e.kind() != io::ErrorKind::NotFound);
    if error.is_some() || log::log_enabled!(log::Level::Trace) {
        use crate::logging::Trace;
        let context = Trace::current().unwrap_or_else(|| Trace::root("files", "file.io", "system"));
        context.child().event(if error.is_some(){log::Level::Error}else{log::Level::Trace},
            "files","io",action,serde_json::json!({"bytes":bytes,
                "resource":crate::logging::resource(path),"errorCode":error.map(|e|format!("{:?}",e.kind()))}));
    }
    result
}

pub fn read(path: impl AsRef<Path>) -> io::Result<Vec<u8>> {
    let path = path.as_ref();
    let result = fs::read(path);
    let size = result.as_ref().ok().map(Vec::len);
    report("读取", path, result, size)
}

pub fn read_to_string(path: impl AsRef<Path>) -> io::Result<String> {
    let path = path.as_ref();
    let result = fs::read_to_string(path);
    let size = result.as_ref().ok().map(String::len);
    report("读取文本", path, result, size)
}

pub fn symlink_metadata(path: impl AsRef<Path>) -> io::Result<fs::Metadata> {
    let path = path.as_ref();
    report("查询链接元数据", path, fs::symlink_metadata(path), None)
}

pub fn read_dir(
    path: impl AsRef<Path>,
) -> io::Result<std::vec::IntoIter<io::Result<fs::DirEntry>>> {
    let path = path.as_ref();
    report(
        "读取目录",
        path,
        fs::read_dir(path).map(|entries| entries.collect::<Vec<_>>().into_iter()),
        None,
    )
}

pub fn exists(path: impl AsRef<Path>) -> bool {
    let path = path.as_ref();
    path.exists()
}

pub fn is_dir(path: impl AsRef<Path>) -> bool {
    let path = path.as_ref();
    path.is_dir()
}

pub fn canonicalize(path: impl AsRef<Path>) -> io::Result<PathBuf> {
    let path = path.as_ref();
    report("解析路径", path, fs::canonicalize(path), None)
}

// External writers can still race the final check and rename.
pub(crate) fn write_atomic_if_unchanged(
    path: &Path,
    expected: Option<&[u8]>,
    contents: &[u8],
    limit: u64,
) -> io::Result<()> {
    let result = verified_replace(path, expected, contents, limit, |_| Ok(()));
    report("条件替换文件", path, result, Some(contents.len()))
}

pub(crate) fn verified_replace(
    path: &Path,
    expected: Option<&[u8]>,
    contents: &[u8],
    limit: u64,
    verify: impl FnOnce(&Path) -> io::Result<()>,
) -> io::Result<()> {
    use std::io::Write;
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::other("无效文件路径"))?;
    let temporary = parent.join(format!(".juju-{}.tmp", uuid::Uuid::new_v4()));
    let result = operation(path, || {
        let current = read_regular_limited(path, limit)?;
        if current.as_deref() != expected {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "文件已变更，请重新读取。",
            ));
        }
        let mut created = false;
        let result = (|| {
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temporary)?;
            created = true;
            file.write_all(contents)?;
            file.sync_all()?;
            drop(file);
            verify(&temporary)?;
            if read_regular_limited(path, limit)?.as_deref() != expected {
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "文件已变更，请重新读取。",
                ));
            }
            commit_temporary_file(&temporary, path, expected.is_some())
        })();
        if result.is_err() && created {
            if let Err(error) = fs::remove_file(&temporary) {
                if error.kind() != io::ErrorKind::NotFound {
                    log::error!("清理临时文件失败：{:?}", error.kind());
                }
            }
        }
        result
    });
    result
}

pub(crate) fn read_regular_limited(path: &Path, limit: u64) -> io::Result<Option<Vec<u8>>> {
    use std::io::Read;
    let Some(file) = open_regular_file(path, limit)? else {
        return Ok(None);
    };
    let mut result = Vec::new();
    file.take(limit.saturating_add(1))
        .read_to_end(&mut result)?;
    if result.len() as u64 > limit {
        return Err(io::Error::other("文件超出大小限制。"));
    }
    Ok(Some(result))
}

fn open_regular_file(path: &Path, limit: u64) -> io::Result<Option<fs::File>> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    if redirected(&metadata) || !metadata.is_file() || metadata.len() > limit {
        return Err(io::Error::other("文件类型无效、路径重定向或文件过大。"));
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE, FILE_SHARE_READ,
        };
        options
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE);
    }
    let file = match options.open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let metadata = file.metadata()?;
    if redirected(&metadata) || !metadata.is_file() || metadata.len() > limit {
        return Err(io::Error::other("文件类型无效、路径重定向或文件过大。"));
    }
    Ok(Some(file))
}

#[cfg(windows)]
fn commit_temporary_file(from: &Path, to: &Path, replace: bool) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
    };
    let from: Vec<_> = from.as_os_str().encode_wide().chain([0]).collect();
    let to: Vec<_> = to.as_os_str().encode_wide().chain([0]).collect();
    let flags = MOVEFILE_WRITE_THROUGH
        | if replace {
            MOVEFILE_REPLACE_EXISTING
        } else {
            0
        };
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), flags) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(windows))]
fn commit_temporary_file(from: &Path, to: &Path, replace: bool) -> io::Result<()> {
    if replace {
        fs::rename(from, to)
    } else {
        move_new(from, to)
    }
}

pub fn redirected(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_type().is_symlink() || metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    metadata.file_type().is_symlink()
}

pub fn write_atomic(path: impl AsRef<Path>, contents: impl AsRef<[u8]>) -> io::Result<()> {
    use std::io::Write;
    let (path, contents) = (path.as_ref(), contents.as_ref());
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::other("无效文件路径"))?;
    let temporary = parent.join(format!(".juju-{}.tmp", uuid::Uuid::new_v4()));
    let size = contents.len();
    let result = operation(path, || {
        let mut created = false;
        let result = (|| {
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temporary)?;
            created = true;
            file.write_all(contents)?;
            file.sync_all()?;
            drop(file);
            fs::rename(&temporary, path)
        })();
        if result.is_err() && created {
            if let Err(error) = fs::remove_file(&temporary) {
                if error.kind() != io::ErrorKind::NotFound {
                    log::error!("清理临时文件失败：{error}");
                }
            }
        }
        result
    });
    report("原子写入", path, result, Some(size))
}

pub fn rename_new(from: &Path, to: &Path) -> io::Result<()> {
    let result = operation(to, || move_new(from, to));
    log::trace!("文件重命名 成功={}", result.is_ok());
    report("重命名", from, result, None)
}

#[cfg(windows)]
fn move_new(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;
    let from: Vec<_> = from.as_os_str().encode_wide().chain([0]).collect();
    let to: Vec<_> = to.as_os_str().encode_wide().chain([0]).collect();
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(windows))]
fn move_new(from: &Path, to: &Path) -> io::Result<()> {
    fs::hard_link(from, to)?;
    if let Err(error) = fs::remove_file(from) {
        let _ = fs::remove_file(to);
        return Err(error);
    }
    Ok(())
}

pub fn copy(from: impl AsRef<Path>, to: impl AsRef<Path>) -> io::Result<u64> {
    let (from, to) = (from.as_ref(), to.as_ref());
    let result = operation(to, || fs::copy(from, to));
    let size = result
        .as_ref()
        .ok()
        .and_then(|size| usize::try_from(*size).ok());
    log::trace!("文件复制 成功={}", result.is_ok());
    report("复制", from, result, size)
}

pub fn remove_file(path: impl AsRef<Path>) -> io::Result<()> {
    let path = path.as_ref();
    report(
        "删除",
        path,
        operation(path, || fs::remove_file(path)),
        None,
    )
}

pub fn create_dir_all(path: impl AsRef<Path>) -> io::Result<()> {
    let path = path.as_ref();
    report("创建目录", path, fs::create_dir_all(path), None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::thread;
    use std::time::Duration;

    #[test]
    fn only_operations_on_the_same_path_are_serialized() {
        let root = std::env::temp_dir().join(format!("juju-io-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let first = root.join("first");
        let second = root.join("second");
        fs::write(&first, b"first").unwrap();
        fs::write(&second, b"second").unwrap();
        let (entered_tx, entered_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let first_thread = {
            let first = first.clone();
            thread::spawn(move || {
                operation(&first, || {
                    fs::read(&first)?;
                    entered_tx.send(()).unwrap();
                    release_rx.recv().unwrap();
                    Ok(())
                })
                .unwrap()
            })
        };
        entered_rx.recv().unwrap();
        let (started_tx, started_rx) = mpsc::channel();
        let (finished_tx, finished_rx) = mpsc::channel();
        let second_thread = {
            let first = first.clone();
            thread::spawn(move || {
                started_tx.send(()).unwrap();
                operation(&first, || {
                    fs::read(&first)?;
                    finished_tx.send(()).unwrap();
                    Ok(())
                })
                .unwrap()
            })
        };
        started_rx.recv().unwrap();
        assert!(
            finished_rx
                .recv_timeout(Duration::from_millis(100))
                .is_err()
        );
        let (other_tx, other_rx) = mpsc::channel();
        let other_thread = thread::spawn(move || {
            operation(&second, || {
                fs::read(&second)?;
                other_tx.send(()).unwrap();
                Ok(())
            })
            .unwrap()
        });
        other_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        release_tx.send(()).unwrap();
        finished_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        first_thread.join().unwrap();
        second_thread.join().unwrap();
        other_thread.join().unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn atomic_write_replaces_content() {
        let root = std::env::temp_dir().join(format!("juju-io-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("config.json");
        let alias = root.join(".").join("config.json");
        write_atomic(&path, b"one").unwrap();
        write_atomic(&alias, b"two").unwrap();
        assert_eq!(read(&path).unwrap(), b"two");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }
}
