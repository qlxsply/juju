//! One process-wide sink. Trace context is carried explicitly across IPC and worker queues.
mod writer;

use crate::{app_paths::AppPaths, settings::AppSettings};
use log::Level;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::{
    LazyLock, RwLock,
    atomic::{AtomicU32, Ordering},
};
use std::time::Instant;
use tauri::{AppHandle, Manager, WebviewWindow};
use tracing_subscriber::registry::{LookupSpan, Registry};

const LOWER: &[u8; 32] = b"0123456789abcdefghjkmnpqrstvwxyz";
const UPPER: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
static SESSION: LazyLock<String> = LazyLock::new(|| base32(random(), 4, UPPER));
static NEXT_SPAN: AtomicU32 = AtomicU32::new(0);

fn random() -> u64 {
    // UUID v4 has random bits throughout its low 40 bits.
    uuid::Uuid::new_v4().as_u128() as u64
}

fn base32(value: u64, len: usize, alphabet: &[u8; 32]) -> String {
    (0..len)
        .rev()
        .map(|i| alphabet[((value >> (i * 5)) & 31) as usize] as char)
        .collect()
}

fn valid_id(s: &str, n: usize) -> bool {
    s.len() == n && s.bytes().all(|b| LOWER.contains(&b))
}

fn token(s: &str) -> &str {
    if !s.is_empty()
        && s.len() <= 96
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    {
        s
    } else {
        "unknown"
    }
}

pub fn resource(path: &std::path::Path) -> String {
    use sha2::{Digest, Sha256};
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    if matches!(
        name,
        "config.json"
            | "shortcuts.json"
            | "metadata.json"
            | "toto_ing.csv"
            | "toto_end.csv"
            | "connections.csv"
            | "reviews.json"
    ) || (name.len() == 19
        && name.starts_with("toto_end_")
        && name.ends_with(".csv")
        && name.as_bytes()[9..15].iter().all(u8::is_ascii_digit))
    {
        return name.to_owned();
    }
    format!(
        "file-{:x}",
        Sha256::digest(path.as_os_str().as_encoded_bytes())
    )[..13]
        .to_owned()
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Trace {
    trace_id: String,
    span_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    parent_span_id: Option<String>,
    pub tool: String,
    window: String,
    source: String,
    operation: String,
}

fn span_id() -> String {
    // WebViews use the lower half; native child spans use the upper half.
    base32(
        (NEXT_SPAN.fetch_add(1, Ordering::Relaxed) | 0x80000) as u64,
        4,
        LOWER,
    )
}

impl Trace {
    pub fn automatic(&self) -> bool {
        matches!(
            self.source.as_str(),
            "scheduler" | "retry" | "watcher" | "system"
        )
    }
    pub fn root(tool: &str, operation: &str, source: &str) -> Self {
        Self {
            trace_id: base32(random(), 8, LOWER),
            span_id: span_id(),
            parent_span_id: None,
            tool: token(tool).into(),
            window: "none".into(),
            source: token(source).into(),
            operation: token(operation).into(),
        }
    }

    pub fn child(&self) -> Self {
        Self {
            span_id: span_id(),
            parent_span_id: Some(self.span_id.clone()),
            ..self.clone()
        }
    }

    pub fn from_ipc(trace: Option<Self>, label: &str, operation: &str) -> Self {
        let mut trace = trace
            .filter(|t| {
                valid_id(&t.trace_id, 8)
                    && valid_id(&t.span_id, 4)
                    && t.parent_span_id.as_deref().is_none_or(|id| valid_id(id, 4))
            })
            .unwrap_or_else(|| Self::root("core", operation, "internal"));
        let (tool, window) = crate::builtin_tools::window_identity(label).unwrap_or_else(|| {
            if label == "main" {
                ("launcher", "main")
            } else {
                ("settings", "settings")
            }
        });
        if label != "main" || crate::builtin_tools::get(&trace.tool).is_none() {
            trace.tool = tool.into();
        }
        trace.window = window.into();
        trace.source = token(&trace.source).into();
        trace.operation = token(&trace.operation).into();
        trace
    }

    pub fn enter(&self) -> tracing::span::EnteredSpan {
        let span = tracing::info_span!("operation");
        span.with_subscriber(|(id, dispatch)| {
            if let Some(registry) = dispatch.downcast_ref::<Registry>()
                && let Some(span) = registry.span(id)
            {
                span.extensions_mut().insert(self.clone());
            }
        });
        span.entered()
    }

    pub fn current() -> Option<Self> {
        tracing::Span::current()
            .with_subscriber(|(id, dispatch)| {
                let span = dispatch.downcast_ref::<Registry>()?.span(id)?;
                span.extensions().get::<Self>().cloned()
            })
            .flatten()
    }

    pub fn step<T, E>(
        &self,
        layer: &str,
        event: &str,
        limit: u64,
        data: Value,
        work: impl FnOnce() -> Result<T, E>,
    ) -> Result<T, E> {
        let child = self.child();
        let _scope = child.enter();
        let start = Instant::now();
        let result = work();
        child.duration(layer, event, start, limit, result.is_ok(), data);
        result
    }

    pub fn event(&self, level: Level, layer: &str, event: &str, message: &str, data: Value) {
        let visible = enabled(level, &self.tool, layer);
        if !visible && level != Level::Debug {
            return;
        }
        let mut row = json!({
            "time": chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, false),
            "sessionId": &*SESSION, "level":level.as_str(), "layer":layer, "event":event,
            "message":message, "data":data,
        });
        row.as_object_mut().unwrap().extend(
            serde_json::to_value(self)
                .unwrap()
                .as_object()
                .unwrap()
                .clone(),
        );
        if let Some(duration) = row["data"].get("durationMs").cloned() {
            row["durationMs"] = duration;
            row["data"].as_object_mut().unwrap().remove("durationMs");
        }
        writer::submit(row, visible, level);
    }

    pub fn duration(
        &self,
        layer: &str,
        event: &str,
        start: Instant,
        limit: u64,
        ok: bool,
        mut data: Value,
    ) {
        let elapsed = start.elapsed().as_millis() as u64;
        let slow = elapsed >= limit;
        data["durationMs"] = elapsed.into();
        data["ok"] = ok.into();
        if slow {
            data["thresholdMs"] = limit.into();
        }
        let (level, message) = if !ok {
            (Level::Error, "执行失败")
        } else if slow {
            (Level::Warn, "执行缓慢")
        } else {
            (Level::Debug, "执行完成")
        };
        self.event(level, layer, event, message, data);
    }
}

static POLICY: RwLock<(u8, Vec<String>)> = RwLock::new((0, Vec::new()));

pub fn policy() -> Value {
    let policy = POLICY.read().unwrap();
    json!({"level":policy.0,"modules":policy.1})
}

fn enabled(level: Level, tool: &str, layer: &str) -> bool {
    if level <= Level::Info {
        return true;
    }
    let policy = POLICY.read().unwrap();
    policy.0 >= if level == Level::Trace { 2 } else { 1 }
        && (policy.1.is_empty() || policy.1.iter().any(|m| m == tool || m == layer))
}

pub fn configure(settings: &AppSettings) {
    let level = match settings.log_level.as_str() {
        "trace" => 2,
        "debug" => 1,
        "info" => 0,
        _ => u8::from(settings.debug_logging || !crate::ENV.production()),
    };
    *POLICY.write().unwrap() = (level, settings.log_modules.clone());
    log::set_max_level(if level == 2 {
        log::LevelFilter::Trace
    } else {
        log::LevelFilter::Debug
    });
}

// Keep the original error category, never the untrusted command result or its payload.
pub fn category(text: &str) -> &'static str {
    let lower = text.to_ascii_lowercase();
    if lower.contains("not allowed") || lower.contains("permission") || text.contains("无权") {
        "permissionDenied"
    } else if lower.contains("timeout") || text.contains("超时") {
        "timeout"
    } else if text.contains("冲突") || text.contains("已变更") {
        "conflict"
    } else if text.contains("取消") {
        "cancelled"
    } else if text.contains("格式") || text.contains("无效") {
        "invalidInput"
    } else if text.contains("忙") || text.contains("占用") {
        "busy"
    } else {
        "operationFailed"
    }
}

struct NativeLog;
impl log::Log for NativeLog {
    fn enabled(&self, meta: &log::Metadata) -> bool {
        meta.target().starts_with("juju_desktop") && meta.level() <= log::max_level()
    }
    fn log(&self, record: &log::Record) {
        if !self.enabled(record.metadata()) {
            return;
        }
        let module = record.target().rsplit("::").next().unwrap_or("core");
        let trace = Trace::current().unwrap_or_else(|| Trace::root("core", module, "system"));
        let text = record.args().to_string();
        // Dynamic suffixes can contain paths, SQL, credentials or document content.
        let message = record.args().as_str().unwrap_or_else(|| {
            text.split(['：', ':', '=', '\n', '\r', ' '])
                .next()
                .unwrap_or("")
        });
        trace.event(record.level(), "rust", module, &message.chars().take(140).collect::<String>(),
            json!({"line":record.line(),"category":(record.level() <= Level::Warn).then(|| category(&text))}));
    }
    fn flush(&self) {
        writer::flush();
    }
}

pub fn initialize(app: &AppHandle) {
    writer::start(app.state::<AppPaths>().logs_dir());
    let _ = tracing::subscriber::set_global_default(Registry::default());
    if log::set_logger(&NativeLog).is_err() {
        eprintln!("无法安装原生日志桥接器");
    }
    log::set_max_level(log::LevelFilter::Info);
    Trace::root("core", "app.start", "startup").event(Level::Info, "rust", "started", "应用启动",
        json!({"version":app.package_info().version.to_string(),"development":!crate::ENV.production()}));
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        Trace::current()
            .unwrap_or_else(|| Trace::root("core", "panic", "system"))
            .event(
                Level::Error,
                "rust",
                "panic",
                "Rust panic",
                json!({"line":info.location().map(|v|v.line()),
                "stack":std::backtrace::Backtrace::force_capture().to_string()}),
            );
        writer::flush();
        previous(info);
    }));
}

pub fn shutdown() {
    Trace::root("core", "app.exit", "shutdown").event(
        Level::Info,
        "rust",
        "exit",
        "应用退出",
        json!({}),
    );
    writer::flush();
}

pub fn settings_changes(prefix: &str, before: &Value, after: &Value) {
    if before != after {
        Trace::current()
            .unwrap_or_else(|| Trace::root("settings", "settings.change", "user"))
            .event(
                Level::Info,
                "rust",
                "changed",
                "设置已变更",
                json!({"field":token(prefix)}),
            );
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontendEvent {
    at: i64,
    trace: Trace,
    event: String,
    duration_ms: u64,
    threshold_ms: u64,
    count: Option<u64>,
    error_code: Option<String>,
    detail: bool,
}

#[tauri::command]
pub fn log_frontend_events(window: WebviewWindow, events: Vec<FrontendEvent>) {
    for e in events.into_iter().take(64) {
        let trace = Trace::from_ipc(Some(e.trace), window.label(), "frontend");
        let slow = e.duration_ms >= e.threshold_ms;
        let code = e.error_code.as_deref().map(token);
        let (level, message) = match code {
            Some("cancelled" | "stopped") => (Level::Debug, "操作取消"),
            Some(_) => (Level::Error, "操作失败"),
            None if slow => (Level::Warn, "慢操作"),
            None if e.event == "start" => (Level::Debug, "开始"),
            None if e.detail => (Level::Trace, "调用完成"),
            None => (Level::Debug, "完成"),
        };
        trace.event(
            level,
            "frontend",
            token(&e.event),
            message,
            json!({
                "occurredAt":e.at,
                "durationMs":e.duration_ms, "count":e.count,"errorCode":code,
                "thresholdMs":slow.then_some(e.threshold_ms)
            }),
        );
    }
}

#[tauri::command]
pub fn log_frontend_error(window: WebviewWindow, message: String, stack: String) {
    let stack = stack
        .lines()
        .map(str::trim)
        .filter(|line| line.starts_with("at "))
        .take(24)
        .map(|line| {
            line.split(['?', '#'])
                .next()
                .unwrap_or("")
                .chars()
                .take(240)
                .collect::<String>()
        })
        .collect::<Vec<_>>();
    let code = category(&message);
    let reason = if message.contains("window.destroy not allowed") {
        "window.destroy 权限不足"
    } else {
        "前端未捕获异常"
    };
    Trace::from_ipc(None, window.label(), "frontend.exception").event(
        Level::Error,
        "frontend",
        "exception",
        reason,
        json!({"errorCode":code,"stack":stack}),
    );
}

#[tauri::command]
pub fn log_directory_path(app: AppHandle) -> String {
    app.state::<AppPaths>()
        .logs_dir()
        .to_string_lossy()
        .into_owned()
}

#[tauri::command]
pub async fn diagnostics(window: WebviewWindow, action: String) -> Result<Value, String> {
    use tauri_plugin_dialog::DialogExt;
    if window.label() != "settings" {
        return Err("仅设置窗口可以管理日志。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let dir = window.state::<AppPaths>().logs_dir();
        let destination = if action == "export" {
            let Some(path) = window
                .dialog()
                .file()
                .set_parent(&window)
                .set_file_name("juju-diagnostics.jsonl")
                .add_filter("JSON Lines", &["jsonl"])
                .blocking_save_file()
            else {
                return Ok(Value::Null);
            };
            let path = path.into_path().map_err(|e| e.to_string())?;
            if path.parent().and_then(|p| p.canonicalize().ok()) == dir.canonicalize().ok()
                || path.extension().is_none_or(|ext| ext != "jsonl")
            {
                return Err("请将诊断文件保存到日志目录以外的 .jsonl 文件。".into());
            }
            Some(path)
        } else {
            None
        };
        writer::manage(&action, destination)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn open_log_directory(app: AppHandle) -> Result<(), String> {
    let path = app.state::<AppPaths>().logs_dir();
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    return std::process::Command::new("explorer.exe")
        .arg(path)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string());
    #[cfg(not(target_os = "windows"))]
    Err("当前系统不支持打开日志目录。".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn identifiers_and_nested_scope() {
        assert_eq!(base32(31, 4, UPPER), "000Z");
        assert_eq!(base32(1023, 8, LOWER), "000000zz");
        assert!(SESSION.len() == 4 && SESSION.bytes().all(|b| UPPER.contains(&b)));
        tracing::subscriber::with_default(Registry::default(), || {
            let root = Trace::root("toto", "toto.finish", "user");
            assert!(valid_id(&root.trace_id, 8) && valid_id(&root.span_id, 4));
            let _scope = root.enter();
            let child = root.child();
            assert_ne!(root.span_id, child.span_id);
            assert_eq!(child.parent_span_id.as_ref(), Some(&root.span_id));
            assert_eq!(child.trace_id, root.trace_id);
            {
                let _nested = child.enter();
                assert_eq!(Trace::current().unwrap().span_id, child.span_id);
            }
            assert_eq!(Trace::current().unwrap().span_id, root.span_id);
        });
    }
}
