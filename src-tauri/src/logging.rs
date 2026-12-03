use chrono::{Days, Local, NaiveDate};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::AppHandle;
use tauri_plugin_log::{Target, TargetKind};

fn log_directory(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::settings::app_data_directory(app)?.join("logs"))
}

#[tauri::command]
pub fn log_directory_path(app: AppHandle) -> Result<String, String> {
    Ok(log_directory(&app)?.to_string_lossy().into_owned())
}

struct DailyLog {
    directory: PathBuf,
    last_cleaned: Option<NaiveDate>,
}

impl DailyLog {
    fn append(&mut self, today: NaiveDate, line: &[u8]) -> io::Result<()> {
        let path = self.directory.join(format!("juju-{today}.log"));
        match fs::symlink_metadata(&path) {
            Ok(metadata) if !metadata.file_type().is_file() => {
                return Err(io::Error::other("日志文件不是普通文件"));
            }
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        OpenOptions::new().create(true).append(true).open(path)?.write_all(line)?;
        if self.last_cleaned != Some(today) {
            remove_expired_logs(&self.directory, today)?;
            self.last_cleaned = Some(today);
        }
        Ok(())
    }
}

fn remove_expired_logs(directory: &Path, today: NaiveDate) -> io::Result<()> {
    let cutoff = today.checked_sub_days(Days::new(6))
        .ok_or_else(|| io::Error::other("日志保留日期超出范围"))?;
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Some(date) = name.strip_prefix("juju-").and_then(|name| name.strip_suffix(".log")) else { continue };
        let Ok(parsed) = NaiveDate::parse_from_str(date, "%Y-%m-%d") else { continue };
        if parsed.format("%Y-%m-%d").to_string() != date || parsed >= cutoff {
            continue;
        }
        if entry.file_type()?.is_file() {
            fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

fn file_dispatch(directory: PathBuf) -> fern::Dispatch {
    let writer = Mutex::new(DailyLog { directory, last_cleaned: None });
    fern::Dispatch::new().chain(fern::Output::call(move |record| {
        let line = if record.level() <= log::Level::Warn {
            format!("{}\n调用栈（记录位置）：\n{}\n", record.args(), std::backtrace::Backtrace::force_capture())
        } else {
            format!("{}\n", record.args())
        };
        let result = writer.lock()
            .map_err(|_| io::Error::other("日志锁不可用"))
            .and_then(|mut writer| writer.append(Local::now().date_naive(), line.as_bytes()));
        if let Err(error) = result {
            eprintln!("写入日志失败：{error}");
        }
    }))
}

pub fn initialize(app: &AppHandle) {
    let mut targets = vec![Target::new(TargetKind::Stderr)];
    match log_directory(app).and_then(|path| {
        fs::create_dir_all(&path)
            .map(|()| path)
            .map_err(|error| format!("无法创建日志目录：{error}"))
    }) {
        Ok(path) => {
            targets.push(Target::new(TargetKind::Dispatch(file_dispatch(path))));
        }
        Err(error) => eprintln!("{error}；日志仅输出到标准错误。"),
    }

    let plugin = tauri_plugin_log::Builder::default()
        .targets(targets)
        .level(log::LevelFilter::Debug)
        .build();
    match app.plugin(plugin) {
        Ok(()) => {
            set_debug(false);
            log::info!("juju {} started", app.package_info().version);
            let previous = std::panic::take_hook();
            std::panic::set_hook(Box::new(move |info| {
                log::error!("Rust panic: {info}");
                previous(info);
            }));
        }
        Err(error) => eprintln!("日志初始化失败：{error}"),
    }
}

pub fn set_debug(enabled: bool) {
    log::set_max_level(if enabled { log::LevelFilter::Debug } else { log::LevelFilter::Info });
}

pub fn settings_changes(prefix: &str, before: &serde_json::Value, after: &serde_json::Value) {
    if before == after { return; }
    if let (Some(before), Some(after)) = (before.as_object(), after.as_object()) {
        let keys: std::collections::BTreeSet<_> = before.keys().chain(after.keys()).collect();
        for key in keys {
            let path = if prefix.is_empty() { key.to_string() } else { format!("{prefix}.{key}") };
            settings_changes(&path, before.get(key).unwrap_or(&serde_json::Value::Null),
                after.get(key).unwrap_or(&serde_json::Value::Null));
        }
    } else {
        log::info!("设置变更 项={prefix} 原值={before} 新值={after}");
    }
}

#[tauri::command]
pub fn log_frontend_error(message: String, stack: String) {
    log::error!("前端异常: {message}\n前端堆栈:\n{stack}");
}

#[tauri::command]
pub fn log_frontend_debug(message: String) {
    log::debug!("前端 {message}");
}

#[cfg(test)]
mod tests {
    use super::{DailyLog, file_dispatch};
    use chrono::{Days, Local, NaiveDate};
    use std::fs;

    #[test]
    fn dispatch_appends_to_today_log() {
        let root = std::env::temp_dir().join(format!("juju-log-dispatch-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join(format!("juju-{}.log", Local::now().date_naive()));
        let (_, logger) = file_dispatch(root.clone()).into_log();
        logger.log(&log::Record::builder().args(format_args!("test record")).level(log::Level::Info).build());
        logger.log(&log::Record::builder().args(format_args!("second")).level(log::Level::Info).build());
        assert_eq!(fs::read_to_string(&path).unwrap(), "test record\nsecond\n");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn errors_include_a_captured_backtrace() {
        let root = std::env::temp_dir().join(format!("juju-log-error-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let (_, logger) = file_dispatch(root.clone()).into_log();
        logger.log(&log::Record::builder().args(format_args!("failure")).level(log::Level::Error).build());
        let contents = fs::read_to_string(root.join(format!("juju-{}.log", Local::now().date_naive()))).unwrap();
        assert!(contents.contains("failure"));
        assert!(contents.contains("调用栈（记录位置）"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn daily_rotation_keeps_seven_days_and_preserves_unrelated_files() {
        let root = std::env::temp_dir().join(format!("juju-log-days-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let today = NaiveDate::from_ymd_opt(2026, 12, 3).unwrap();
        for days in 1..=8 {
            let date = today.checked_sub_days(Days::new(days)).unwrap();
            fs::write(root.join(format!("juju-{date}.log")), b"history").unwrap();
        }
        fs::write(root.join("unrelated.log"), b"keep").unwrap();
        fs::write(root.join("juju.log"), b"legacy").unwrap();
        fs::write(root.join("juju-2026-02-30.log"), b"invalid").unwrap();
        let mut logger = DailyLog { directory: root.clone(), last_cleaned: None };
        logger.append(today, b"first\n").unwrap();
        logger.append(today, b"second\n").unwrap();
        assert_eq!(fs::read(root.join(format!("juju-{today}.log"))).unwrap(), b"first\nsecond\n");
        for days in 1..=8 {
            let date = today.checked_sub_days(Days::new(days)).unwrap();
            assert_eq!(root.join(format!("juju-{date}.log")).exists(), days <= 6);
        }
        assert_eq!(fs::read(root.join("unrelated.log")).unwrap(), b"keep");
        assert_eq!(fs::read(root.join("juju.log")).unwrap(), b"legacy");
        assert_eq!(fs::read(root.join("juju-2026-02-30.log")).unwrap(), b"invalid");
        let tomorrow = today.succ_opt().unwrap();
        logger.append(tomorrow, b"tomorrow\n").unwrap();
        assert!(!root.join(format!("juju-{}.log", today.checked_sub_days(Days::new(6)).unwrap())).exists());
        fs::remove_dir_all(root).unwrap();
    }
}

#[tauri::command]
pub fn open_log_directory(app: AppHandle) -> Result<(), String> {
    let path = log_directory(&app)?;
    fs::create_dir_all(&path).map_err(|error| format!("无法创建日志目录：{error}"))?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer.exe")
            .arg(path)
            .spawn()
            .map_err(|error| format!("无法打开日志目录：{error}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Err("当前系统不支持打开日志目录。".into())
    }
}
