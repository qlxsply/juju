use chrono::{Days, Local, NaiveDate};
use log::Level;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, VecDeque},
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{
        OnceLock,
        atomic::{AtomicUsize, Ordering},
        mpsc::{self, SyncSender},
    },
    time::{Duration, Instant},
};

const FILE_LIMIT: u64 = 10 * 1024 * 1024;
const TOTAL_LIMIT: u64 = 100 * 1024 * 1024;
static CHANNEL: OnceLock<SyncSender<Job>> = OnceLock::new();
static DROPPED: AtomicUsize = AtomicUsize::new(0);

enum Job {
    Record(Value, bool, Level),
    Manage(String, Option<PathBuf>, mpsc::Sender<Result<Value, String>>),
}

pub(super) fn start(directory: PathBuf) {
    let (tx, rx) = mpsc::sync_channel(2048);
    if CHANNEL.set(tx).is_err() {
        return;
    }
    std::thread::Builder::new()
        .name("diagnostic-writer".into())
        .spawn(move || {
            let mut writer = Writer::new(directory);
            while let Ok(job) = rx.recv() {
                let mut next = Some(job);
                for i in 0..128 {
                    match next.take() {
                        Some(Job::Record(row, visible, level)) => {
                            writer.record(row, visible, level)
                        }
                        Some(Job::Manage(action, path, reply)) => {
                            let result = writer.save().and_then(|_| writer.manage(&action, path));
                            let _ = reply.send(result.map_err(|e| e.to_string()));
                        }
                        None => break,
                    }
                    if writer.batch.len() >= 256 * 1024 {
                        break;
                    }
                    if i == 127 {
                        break;
                    }
                    next = rx.recv_timeout(Duration::from_millis(5)).ok();
                }
                if let Err(e) = writer.save() {
                    eprintln!("日志写入失败：{e}");
                }
            }
        })
        .expect("创建日志线程");
}

pub(super) fn submit(row: Value, visible: bool, level: Level) {
    let Some(tx) = CHANNEL.get() else { return };
    let job = Job::Record(row, visible, level);
    if let Err(mpsc::TrySendError::Full(job)) = tx.try_send(job) {
        if level <= Level::Warn {
            if let Job::Record(row, ..) = job {
                eprintln!("{row}");
            }
        }
        DROPPED.fetch_add(1, Ordering::Relaxed);
    }
}

pub(super) fn manage(action: &str, path: Option<PathBuf>) -> Result<Value, String> {
    let (reply, rx) = mpsc::channel();
    CHANNEL
        .get()
        .ok_or("日志未初始化")?
        .send(Job::Manage(action.into(), path, reply))
        .map_err(|_| "日志线程已停止")?;
    rx.recv_timeout(Duration::from_secs(10))
        .map_err(|_| "日志操作超时")?
}

pub(super) fn flush() {
    if std::thread::current().name() != Some("diagnostic-writer") {
        let _ = manage("flush", None);
    }
}

fn managed(name: &str) -> Option<(NaiveDate, u32, bool)> {
    let suffix = name.strip_prefix("juju-")?;
    let legacy = suffix.ends_with(".log");
    let stem = suffix.strip_suffix(if legacy { ".log" } else { ".jsonl" })?;
    let (date, part) = match stem.split_once('.') {
        None => (stem, 0),
        Some((date, n)) if !legacy && n.len() == 3 && n.bytes().all(|b| b.is_ascii_digit()) => {
            (date, n.parse().ok()?)
        }
        _ => return None,
    };
    let parsed = NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()?;
    (parsed.to_string() == date).then_some((parsed, part, legacy))
}

struct File {
    path: PathBuf,
    date: NaiveDate,
    part: u32,
    legacy: bool,
    size: u64,
}

fn files(dir: &Path) -> io::Result<Vec<File>> {
    let mut result = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let Some((date, part, legacy)) = managed(&entry.file_name().to_string_lossy()) else {
            continue;
        };
        let meta = fs::symlink_metadata(entry.path())?;
        if meta.is_file() && !crate::filesystem::file_io::redirected(&meta) {
            result.push(File {
                path: entry.path(),
                date,
                part,
                legacy,
                size: meta.len(),
            });
        }
    }
    result.sort_by_key(|f| (f.date, f.part));
    Ok(result)
}

struct Writer {
    dir: PathBuf,
    batch: Vec<u8>,
    ring: VecDeque<Value>,
    recent: VecDeque<Value>,
    repeats: HashMap<(String, String), (Instant, u64)>,
}

impl Writer {
    fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            batch: Vec::new(),
            ring: VecDeque::new(),
            recent: VecDeque::new(),
            repeats: HashMap::new(),
        }
    }

    fn record(&mut self, mut row: Value, visible: bool, level: Level) {
        let mut visible = visible;
        if let Some(at) = row["data"]["occurredAt"]
            .as_i64()
            .and_then(chrono::DateTime::from_timestamp_millis)
        {
            row["time"] = at
                .with_timezone(&Local)
                .to_rfc3339_opts(chrono::SecondsFormat::Millis, false)
                .into();
            row["data"].as_object_mut().unwrap().remove("occurredAt");
        }
        if matches!(
            row["source"].as_str(),
            Some("scheduler" | "retry" | "watcher" | "system")
        ) {
            let key = format!(
                "{}:{}:{}:{}:{}:{}:{}:{}",
                row["tool"],
                row["window"],
                row["source"],
                row["operation"],
                row["event"],
                row["message"],
                row["data"]["resource"],
                row["data"]["line"]
            );
            let key = if row["event"] == "dispatch" {
                format!(
                    "{}:{}:{}:dispatch",
                    row["tool"], row["source"], row["operation"]
                )
            } else {
                key
            };
            if level <= Level::Warn {
                if self.repeats.len() >= 256 {
                    self.repeats
                        .retain(|_, (at, _)| at.elapsed().as_secs() < 60);
                }
                let kind = format!(
                    "{}:{}:{}",
                    row["level"], row["data"]["errorCode"], row["data"]["category"]
                );
                let entry = (key, kind);
                if let Some((at, count)) = self.repeats.get_mut(&entry) {
                    *count += 1;
                    if at.elapsed() < Duration::from_secs(60) {
                        return;
                    }
                    row["repeated"] = (*count).into();
                    *at = Instant::now();
                    *count = 0;
                } else if self.repeats.len() < 256 {
                    self.repeats.insert(entry, (Instant::now(), 0));
                }
            } else {
                let mut failures = 0;
                self.repeats.retain(|(name, _), (_, count)| {
                    if *name != key {
                        return true;
                    }
                    failures += *count + 1;
                    false
                });
                if failures > 0 {
                    row["recoveredAfter"] = failures.into();
                    row["level"] = "INFO".into();
                    visible = true;
                } else if row["data"]["recoveryOnly"] == true {
                    return;
                }
            }
        }
        let max = if level == Level::Error { 32768 } else { 4096 };
        if row.to_string().len() >= max {
            row["data"] = json!({"truncated":true});
        }
        if !visible {
            if self.ring.len() == 200 {
                self.ring.pop_front();
            }
            self.ring.push_back(row);
            return;
        }
        if level <= Level::Warn {
            let mut kept = VecDeque::new();
            while let Some(mut context) = self.ring.pop_front() {
                if context["traceId"] == row["traceId"] {
                    context["context"] = true.into();
                    self.push(context);
                } else {
                    kept.push_back(context);
                }
            }
            self.ring = kept;
        }
        let lost = DROPPED.swap(0, Ordering::Relaxed);
        if lost > 0 {
            row["queueDropped"] = lost.into();
        }
        self.push(row);
    }

    fn push(&mut self, row: Value) {
        if !crate::runtime::app_environment::ENV.production() {
            let field = |key: &str| row[key].as_str().unwrap_or("-");
            eprintln!(
                "{} {} [{}] [{}:{}] {} {} {}",
                field("time"),
                field("level"),
                field("tool"),
                field("traceId"),
                field("spanId"),
                field("operation"),
                field("event"),
                field("message")
            );
        }
        serde_json::to_writer(&mut self.batch, &row).expect("JSON value");
        self.batch.push(b'\n');
        if self.recent.len() == 200 {
            self.recent.pop_front();
        }
        self.recent.push_back(row);
    }

    fn save(&mut self) -> io::Result<()> {
        if self.batch.is_empty() {
            return Ok(());
        }
        let data = std::mem::take(&mut self.batch);
        append(&self.dir, Local::now().date_naive(), &data).inspect_err(|_| {
            let _ = io::stderr().write_all(&data);
        })
    }

    fn manage(&mut self, action: &str, path: Option<PathBuf>) -> io::Result<Value> {
        if action == "flush" {
            return Ok(Value::Null);
        }
        let logs = files(&self.dir)?;
        match action {
            "status" => Ok(
                json!({"bytes":logs.iter().map(|f|f.size).sum::<u64>(), "sessionId":&*super::SESSION}),
            ),
            "recent" => Ok(json!(self.recent)),
            "clear" => {
                for file in logs {
                    fs::remove_file(file.path)?;
                }
                self.recent.clear();
                self.ring.clear();
                self.repeats.clear();
                Ok(true.into())
            }
            "export" => {
                let path = path.ok_or_else(|| io::Error::other("缺少导出目标"))?;
                let mut out = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&path)?;
                // Legacy text logs can contain raw payloads. Never bundle them.
                let result = logs
                    .into_iter()
                    .filter(|f| !f.legacy)
                    .try_for_each(|f| io::copy(&mut fs::File::open(f.path)?, &mut out).map(|_| ()))
                    .and_then(|_| out.flush());
                drop(out);
                if let Err(e) = result {
                    let _ = fs::remove_file(path);
                    return Err(e);
                }
                Ok(true.into())
            }
            _ => Err(io::Error::other("未知日志操作")),
        }
    }
}

fn append(dir: &Path, today: NaiveDate, data: &[u8]) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let logs = files(dir)?;
    let mut total = logs.iter().map(|f| f.size).sum::<u64>() + data.len() as u64;
    let cutoff = today
        .checked_sub_days(Days::new(6))
        .unwrap_or(NaiveDate::MIN);
    let mut part = 0;
    for file in logs {
        if file.date < cutoff || total > TOTAL_LIMIT {
            fs::remove_file(file.path)?;
            total -= file.size;
        } else if file.date == today && !file.legacy {
            part = file.part + u32::from(file.size + data.len() as u64 > FILE_LIMIT);
        }
    }
    let suffix = if part == 0 {
        String::new()
    } else {
        format!(".{part:03}")
    };
    let path = dir.join(format!("juju-{today}{suffix}.jsonl"));
    match fs::symlink_metadata(&path) {
        Ok(m) if !m.is_file() || crate::filesystem::file_io::redirected(&m) => {
            return Err(io::Error::other("日志文件不是普通文件"));
        }
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?
        .write_all(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn failure_only_replays_its_own_context_once() {
        let mut w = Writer::new(PathBuf::new());
        for trace in ["abc01234", "def56789"] {
            w.record(
                json!({"traceId":trace,"event":"start"}),
                false,
                Level::Debug,
            );
        }
        for _ in 0..2 {
            w.record(json!({"traceId":"def56789","event":"failed","data":{"stack":"at file:1\nat file:2"}}),true,Level::Error);
        }
        assert_eq!(w.ring.len(), 1);
        assert_eq!(w.ring[0]["traceId"], "abc01234");
        let rows: Vec<Value> = std::str::from_utf8(&w.batch)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(rows.len(), 3);
        assert!(rows.iter().all(|r| r["traceId"] == "def56789"));
        assert_eq!(rows[0]["context"], true);
    }
    #[test]
    fn idle_dispatch_is_silent_and_recovery_counts_distinct_errors() {
        let mut w = Writer::new(PathBuf::new());
        let idle = json!({"source":"scheduler","event":"dispatch","data":{"recoveryOnly":true}});
        w.record(idle.clone(), true, Level::Debug);
        assert!(w.batch.is_empty());
        for code in ["busy", "busy", "timeout"] {
            w.record(
                json!({"source":"scheduler","event":"dispatch","data":{"errorCode":code}}),
                true,
                Level::Error,
            );
        }
        assert_eq!(w.recent.len(), 2);
        w.record(idle, false, Level::Debug);
        assert_eq!(w.recent[2]["recoveredAfter"], 3);
    }
    #[test]
    fn rotation_preserves_unrelated_files_and_export_excludes_legacy() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&root).unwrap();
        let today = NaiveDate::from_ymd_opt(2026, 12, 17).unwrap();
        for name in [
            "juju-2026-12-10.log",
            "juju-2026-12-11.log",
            "juju-2026-02-30.log",
            "other.log",
        ] {
            fs::write(root.join(name), b"private").unwrap();
        }
        append(&root, today, b"{}\n").unwrap();
        assert!(!root.join("juju-2026-12-10.log").exists());
        assert!(root.join("juju-2026-12-11.log").exists());
        let mut w = Writer::new(root.clone());
        w.manage("export", Some(root.join("out.jsonl"))).unwrap();
        assert_eq!(fs::read(root.join("out.jsonl")).unwrap(), b"{}\n");
        fs::File::create(root.join("juju-2026-12-17.jsonl"))
            .unwrap()
            .set_len(FILE_LIMIT)
            .unwrap();
        append(&root, today, b"{}\n").unwrap();
        assert!(root.join("juju-2026-12-17.001.jsonl").exists());
        w.manage("clear", None).unwrap();
        assert!(root.join("juju-2026-02-30.log").exists() && root.join("other.log").exists());
        fs::remove_dir_all(root).unwrap();
    }
}
