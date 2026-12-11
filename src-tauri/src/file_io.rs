//! Process-wide coordination for application-managed filesystem operations.
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

static FILE_OPERATION: Mutex<()> = Mutex::new(());

fn operation<T>(op: impl FnOnce() -> io::Result<T>) -> io::Result<T> {
    let _guard = FILE_OPERATION.lock().map_err(|_| io::Error::other("文件访问锁不可用"))?;
    op()
}

fn report<T>(action: &str, path: &Path, result: io::Result<T>, bytes: Option<usize>) -> io::Result<T> {
    let absolute = if path.is_absolute() { path.to_path_buf() } else {
        std::env::current_dir().unwrap_or_default().join(path)
    };
    match &result {
        Ok(_) => log::debug!("文件操作 类型={action} 路径={} 名称={:?} 字节数={bytes:?} 结果=成功", absolute.display(), path.file_name()),
        Err(error) => {
            log::debug!("文件操作 类型={action} 路径={} 名称={:?} 字节数={bytes:?} 结果=失败 错误={error}", absolute.display(), path.file_name());
            if error.kind() != io::ErrorKind::NotFound {
                log::error!("文件操作失败 类型={action} 路径={} 错误={error}", absolute.display());
            }
        }
    }
    result
}

pub fn read(path: impl AsRef<Path>) -> io::Result<Vec<u8>> {
    let path = path.as_ref();
    let result = operation(|| fs::read(path));
    let size = result.as_ref().ok().map(Vec::len);
    report("读取", path, result, size)
}

pub fn read_to_string(path: impl AsRef<Path>) -> io::Result<String> {
    let path = path.as_ref();
    let result = operation(|| fs::read_to_string(path));
    let size = result.as_ref().ok().map(String::len);
    report("读取文本", path, result, size)
}

pub fn metadata(path: impl AsRef<Path>) -> io::Result<fs::Metadata> {
    let path = path.as_ref();
    report("查询元数据", path, operation(|| fs::metadata(path)), None)
}

pub fn symlink_metadata(path: impl AsRef<Path>) -> io::Result<fs::Metadata> {
    let path = path.as_ref();
    report("查询链接元数据", path, operation(|| fs::symlink_metadata(path)), None)
}

pub fn read_dir(path: impl AsRef<Path>) -> io::Result<std::vec::IntoIter<io::Result<fs::DirEntry>>> {
    let path = path.as_ref();
    report("读取目录", path, operation(|| Ok(fs::read_dir(path)?.collect::<Vec<_>>().into_iter())), None)
}

pub fn exists(path: impl AsRef<Path>) -> bool {
    let path = path.as_ref();
    let result = operation(|| Ok(path.exists()));
    log::debug!("文件查询 类型=存在 路径={} 结果={result:?}", path.display());
    result.unwrap_or(false)
}

pub fn is_dir(path: impl AsRef<Path>) -> bool {
    let path = path.as_ref();
    let result = operation(|| Ok(path.is_dir()));
    log::debug!("文件查询 类型=目录 路径={} 结果={result:?}", path.display());
    result.unwrap_or(false)
}

pub fn canonicalize(path: impl AsRef<Path>) -> io::Result<PathBuf> {
    let path = path.as_ref();
    report("解析路径", path, operation(|| fs::canonicalize(path)), None)
}

pub fn write_atomic(path: impl AsRef<Path>, contents: impl AsRef<[u8]>) -> io::Result<()> {
    write_atomic_at(path.as_ref(), contents.as_ref(), true)
}

pub fn write_atomic_new(path: &Path, contents: &[u8]) -> io::Result<()> {
    write_atomic_at(path, contents, false)
}

fn write_atomic_at(path: &Path, contents: &[u8], replace: bool) -> io::Result<()> {
    let parent = path.parent().ok_or_else(|| io::Error::other("无效文件路径"))?;
    let temporary = parent.join(format!(".juju-{}.tmp", uuid::Uuid::new_v4()));
    let size = contents.len();
    let result = operation(|| {
        let result = (|| {
            fs::write(&temporary, contents)?;
            if replace { fs::rename(&temporary, path) } else { move_new(&temporary, path) }
        })();
        if result.is_err() {
            if let Err(error) = fs::remove_file(&temporary) {
                if error.kind() != io::ErrorKind::NotFound {
                    log::error!("清理临时文件失败 路径={}：{error}", temporary.display());
                }
            }
        }
        result
    });
    report("原子写入", path, result, Some(size))
}

pub fn rename_new(from: &Path, to: &Path) -> io::Result<()> {
    let result = operation(|| move_new(from, to));
    log::debug!("文件重命名 来源={} 目标={} 成功={}", from.display(), to.display(), result.is_ok());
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
    let result = operation(|| fs::copy(from, to));
    let size = result.as_ref().ok().and_then(|size| usize::try_from(*size).ok());
    log::debug!("文件复制 来源={} 目标={} 成功={}", from.display(), to.display(), result.is_ok());
    report("复制", from, result, size)
}

pub fn remove_file(path: impl AsRef<Path>) -> io::Result<()> {
    let path = path.as_ref();
    report("删除", path, operation(|| fs::remove_file(path)), None)
}

pub fn create_dir_all(path: impl AsRef<Path>) -> io::Result<()> {
    let path = path.as_ref();
    report("创建目录", path, operation(|| fs::create_dir_all(path)), None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::thread;
    use std::time::Duration;

    #[test]
    fn operations_on_different_files_are_serialized() {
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
            thread::spawn(move || operation(|| {
                fs::read(&first)?;
                entered_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                Ok(())
            }).unwrap())
        };
        entered_rx.recv().unwrap();
        let (started_tx, started_rx) = mpsc::channel();
        let (finished_tx, finished_rx) = mpsc::channel();
        let second_thread = {
            let first = first.clone();
            thread::spawn(move || {
                started_tx.send(()).unwrap();
                operation(|| { fs::read(&first)?; finished_tx.send(()).unwrap(); Ok(()) }).unwrap()
            })
        };
        started_rx.recv().unwrap();
        assert!(finished_rx.recv_timeout(Duration::from_millis(100)).is_err());
        let (other_tx, other_rx) = mpsc::channel();
        let other_thread = thread::spawn(move || operation(|| {
            fs::read(&second)?;
            other_tx.send(()).unwrap();
            Ok(())
        }).unwrap());
        assert!(other_rx.recv_timeout(Duration::from_millis(100)).is_err());
        release_tx.send(()).unwrap();
        finished_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        other_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        first_thread.join().unwrap();
        second_thread.join().unwrap();
        other_thread.join().unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn writes_block_all_reads_and_writes() {
        let root = std::env::temp_dir().join(format!("juju-io-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let first = root.join("first");
        let second = root.join("second");
        fs::write(&first, b"first").unwrap();
        fs::write(&second, b"second").unwrap();
        let (entered_tx, entered_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let writer = {
            let first = first.clone();
            thread::spawn(move || operation(|| {
                fs::write(&first, b"written")?;
                entered_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                Ok(())
            }).unwrap())
        };
        entered_rx.recv().unwrap();
        let (read_tx, read_rx) = mpsc::channel();
        let reader = thread::spawn(move || operation(|| {
            fs::read(&first)?;
            read_tx.send(()).unwrap();
            Ok(())
        }).unwrap());
        let (other_read_tx, other_read_rx) = mpsc::channel();
        let other_reader = {
            let second = second.clone();
            thread::spawn(move || operation(|| {
                fs::read(&second)?;
                other_read_tx.send(()).unwrap();
                Ok(())
            }).unwrap())
        };
        let (write_tx, write_rx) = mpsc::channel();
        let other_writer = thread::spawn(move || operation(|| {
            fs::write(&second, b"written")?;
            write_tx.send(()).unwrap();
            Ok(())
        }).unwrap());
        assert!(read_rx.recv_timeout(Duration::from_millis(100)).is_err());
        assert!(other_read_rx.recv_timeout(Duration::from_millis(100)).is_err());
        assert!(write_rx.recv_timeout(Duration::from_millis(100)).is_err());
        release_tx.send(()).unwrap();
        read_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        other_read_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        write_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        writer.join().unwrap();
        reader.join().unwrap();
        other_reader.join().unwrap();
        other_writer.join().unwrap();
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

    #[test]
    fn hard_links_share_the_same_file_lock() {
        let root = std::env::temp_dir().join(format!("juju-hardlink-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let first = root.join("first");
        let alias = root.join("alias");
        fs::write(&first, b"data").unwrap();
        fs::hard_link(&first, &alias).unwrap();
        let (entered_tx, entered_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let reader = thread::spawn(move || operation(|| {
            fs::read(&first)?;
            entered_tx.send(()).unwrap();
            release_rx.recv().unwrap();
            Ok(())
        }).unwrap());
        entered_rx.recv().unwrap();
        let (started_tx, started_rx) = mpsc::channel();
        let (finished_tx, finished_rx) = mpsc::channel();
        let other_reader = thread::spawn(move || {
            started_tx.send(()).unwrap();
            operation(|| { fs::read(&alias)?; finished_tx.send(()).unwrap(); Ok(()) }).unwrap();
        });
        started_rx.recv().unwrap();
        assert!(finished_rx.recv_timeout(Duration::from_millis(100)).is_err());
        release_tx.send(()).unwrap();
        finished_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        reader.join().unwrap();
        other_reader.join().unwrap();
        fs::remove_dir_all(root).unwrap();
    }
}
