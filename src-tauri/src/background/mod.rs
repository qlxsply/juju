use crate::service_error::{ErrorCode, ServiceError};
use crate::{
    config::settings::AppSettings, filesystem::external_files, filesystem::tool_documents,
    holidays, registry::builtin_tools, windows::tool_windows,
};
use chrono::{Local, NaiveDateTime, TimeZone, Utc};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use rquickjs::{CatchResultExt, Context, Ctx, Function, Runtime};
use serde_json::{Value, json};
use std::cell::RefCell;
use std::collections::HashMap;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_notification::NotificationExt;

mod io;
use io::{IoJobs, ToolConnections};

#[cfg(test)]
mod tests;

const MAILBOX_CAPACITY: usize = 64;
const WINDOW_LIMIT: usize = 8;
const CLOCK_CHECK: Duration = Duration::from_secs(30);
const JS_LIMIT: Duration = Duration::from_secs(2);
const RESPONSE_LIMIT: Duration = Duration::from_secs(10);

#[cfg(windows)]
fn suspended_ms() -> u64 {
    use windows_sys::Win32::System::{
        SystemInformation::GetTickCount64, WindowsProgramming::QueryUnbiasedInterruptTime,
    };
    let mut active_time = 0;
    unsafe {
        if QueryUnbiasedInterruptTime(&mut active_time) == 0 {
            return 0;
        }
        GetTickCount64().saturating_sub(active_time / 10_000)
    }
}

#[cfg(not(windows))]
fn suspended_ms() -> u64 {
    0
}

use crate::logging::Trace;

enum Message {
    Request {
        trace: Trace,
        method: String,
        data: Value,
        reply: tokio::sync::oneshot::Sender<Result<Value, ServiceError>>,
        expires: Instant,
    },
    Window(Value, Trace),
    Wake,
}

struct Session {
    tx: SyncSender<Message>,
    live: Arc<AtomicBool>,
    finished: Arc<Completion>,
    writes: Arc<InFlightWrites>,
    files_changed: Arc<AtomicBool>,
}

#[derive(Default)]
struct InFlightWrites {
    count: Mutex<usize>,
    changed: Condvar,
}

struct WriteLease(Arc<InFlightWrites>);

impl InFlightWrites {
    fn lease(self: &Arc<Self>) -> Result<WriteLease, String> {
        let mut count = self.count.lock().map_err(|_| "工具后台写入状态不可用。")?;
        *count += 1;
        Ok(WriteLease(self.clone()))
    }

    fn wait(&self, timeout: Duration) -> Result<(), String> {
        let count = self.count.lock().map_err(|_| "工具后台写入状态不可用。")?;
        let (count, _) = self
            .changed
            .wait_timeout_while(count, timeout, |count| *count != 0)
            .map_err(|_| "工具后台写入状态不可用。")?;
        if *count == 0 {
            Ok(())
        } else {
            Err("工具后台写入尚未结束，操作结果可能未知。".into())
        }
    }
}

impl Drop for WriteLease {
    fn drop(&mut self) {
        if let Ok(mut count) = self.0.count.lock() {
            *count = count.saturating_sub(1);
            self.0.changed.notify_all();
        }
    }
}

#[derive(Default)]
struct Completion {
    done: Mutex<bool>,
    completed: Condvar,
}

impl Completion {
    fn mark_done(&self) {
        if let Ok(mut done) = self.done.lock() {
            *done = true;
            self.completed.notify_all();
        }
    }

    fn wait(&self, timeout: Duration) -> Result<(), String> {
        let done = self.done.lock().map_err(|_| "工具后台停止状态不可用。")?;
        let (done, _) = self
            .completed
            .wait_timeout_while(done, timeout, |done| !*done)
            .map_err(|_| "工具后台停止状态不可用。")?;
        if *done {
            Ok(())
        } else {
            Err("工具后台停止超时。".into())
        }
    }
}

#[derive(Default)]
pub struct Backgrounds(Mutex<HashMap<String, Session>>);

impl Backgrounds {
    pub fn start(&self, app: &AppHandle, tool: &builtin_tools::Manifest) -> Result<(), String> {
        let Some((started, generation)) = self.launch(app, tool)? else {
            return Ok(());
        };
        let result = started
            .recv_timeout(RESPONSE_LIMIT)
            .unwrap_or_else(|_| Err("工具后台启动超时。".into()));
        if result.is_err() {
            let _ = self.stop_generation(&tool.id, Some(&generation));
        }
        result
    }

    pub fn start_initial(
        &self,
        app: &AppHandle,
        tool: &builtin_tools::Manifest,
    ) -> Result<(), String> {
        self.launch(app, tool)?;
        Ok(())
    }

    fn launch(
        &self,
        app: &AppHandle,
        tool: &builtin_tools::Manifest,
    ) -> Result<Option<Startup>, String> {
        let Some(script) = tool.background else {
            return Ok(None);
        };
        let mut sessions = self.0.lock().map_err(|_| "工具后台状态不可用。")?;
        if let Some(existing) = sessions.get(&tool.id) {
            if existing.live.load(Ordering::Acquire) {
                return Ok(None);
            }
            if existing.finished.wait(Duration::ZERO).is_err() {
                return Err("工具后台仍在停止。".into());
            }
            if existing.writes.wait(Duration::ZERO).is_err() {
                return Err("工具后台写入仍在停止。".into());
            }
        }
        let (tx, rx) = mpsc::sync_channel(MAILBOX_CAPACITY);
        let finished = Arc::new(Completion::default());
        let completion = finished.clone();
        let (started_tx, started) = mpsc::sync_channel(1);
        let live = Arc::new(AtomicBool::new(true));
        let writes = Arc::new(InFlightWrites::default());
        let files_changed = Arc::new(AtomicBool::new(false));
        let id = tool.id.clone();
        let generation = uuid::Uuid::new_v4();
        let app = app.clone();
        let active = live.clone();
        let host_tx = tx.clone();
        let host_writes = writes.clone();
        let host_files_changed = files_changed.clone();
        std::thread::Builder::new()
            .name(format!("tool-{id}"))
            .spawn(move || {
                let result = tool_documents::directory(&app, &id)
                    .map_err(ServiceError::from)
                    .and_then(|directory| {
                        let host = Host {
                            app,
                            tool: id.clone(),
                            live: active.clone(),
                            writes: host_writes,
                            tx: host_tx,
                            directory,
                            tasks: HashMap::new(),
                            watcher: Arc::default(),
                            files_changed: host_files_changed,
                            window_jobs: Arc::new(AtomicUsize::new(0)),
                            io: IoJobs::default(),
                            external_files: Arc::default(),
                            external_dirty: Arc::default(),
                            external_revision: Arc::default(),
                            connections: Arc::default(),
                        };
                        run(script, host, rx, &started_tx)
                    });
                active.store(false, Ordering::Release);
                completion.mark_done();
                if let Err(error) = result {
                    let _ = started_tx.try_send(Err(error.to_string()));
                    log::error!(
                        "工具后台停止 工具={id} 会话={generation} 类别={:?} 错误={error}",
                        error.code
                    );
                }
            })
            .map_err(|e| e.to_string())?;
        let generation = finished.clone();
        sessions.insert(
            tool.id.clone(),
            Session {
                tx,
                finished,
                live,
                writes,
                files_changed,
            },
        );
        Ok(Some((started, generation)))
    }

    pub fn config_changed(&self, tool: &str) {
        if let Ok(sessions) = self.0.lock()
            && let Some(session) = sessions.get(tool)
        {
            session.files_changed.store(true, Ordering::Release);
            let _ = session.tx.try_send(Message::Wake);
        }
    }

    pub fn stop(&self, tool: &str) -> Result<(), String> {
        self.stop_generation(tool, None)
    }

    fn stop_generation(
        &self,
        tool: &str,
        generation: Option<&Arc<Completion>>,
    ) -> Result<(), String> {
        let (finished, writes) = {
            let sessions = self.0.lock().map_err(|_| "工具后台状态不可用。")?;
            let Some(session) = sessions.get(tool) else {
                return Ok(());
            };
            if generation.is_some_and(|expected| !Arc::ptr_eq(expected, &session.finished)) {
                return Ok(());
            }
            session.live.store(false, Ordering::Release);
            let _ = session.tx.try_send(Message::Wake);
            (session.finished.clone(), session.writes.clone())
        };
        finished.wait(RESPONSE_LIMIT)?;
        // Once the JS executor has finished it cannot enqueue another write.
        // Detached blocking jobs may still be running after the executor stops.
        writes.wait(RESPONSE_LIMIT)?;
        let mut sessions = self.0.lock().map_err(|_| "工具后台状态不可用。")?;
        if sessions
            .get(tool)
            .is_some_and(|session| Arc::ptr_eq(&session.finished, &finished))
        {
            sessions.remove(tool);
        }
        Ok(())
    }

    async fn request(
        &self,
        window: &tauri::WebviewWindow,
        tool: &str,
        instance: &str,
        method: String,
        data: Value,
        trace: Trace,
    ) -> Result<Value, ServiceError> {
        let (reply, value) = tokio::sync::oneshot::channel();
        let expires = Instant::now() + RESPONSE_LIMIT;
        {
            let sessions = self.0.lock().map_err(|_| "工具后台状态不可用。")?;
            let operations = window.state::<crate::windows::window_operations::WindowOperations>();
            if operations.current_instance(window.label())?.as_deref() != Some(instance) {
                return Err(ServiceError::new(
                    ErrorCode::Stopped,
                    "工具窗口实例已关闭。",
                ));
            }
            let session = sessions
                .get(tool)
                .filter(|session| session.live.load(Ordering::Acquire))
                .ok_or_else(|| ServiceError::new(ErrorCode::Stopped, "工具后台未运行。"))?;
            session
                .tx
                .try_send(Message::Request {
                    trace,
                    method,
                    data,
                    reply,
                    expires,
                })
                .map_err(|error| match error {
                    mpsc::TrySendError::Full(_) => {
                        ServiceError::new(ErrorCode::Busy, "工具后台繁忙，请重试。")
                    }
                    mpsc::TrySendError::Disconnected(_) => {
                        ServiceError::new(ErrorCode::Stopped, "工具后台已停止。")
                    }
                })?;
        }
        tokio::time::timeout_at(expires.into(), value)
            .await
            .ok()
            .and_then(Result::ok)
            .ok_or_else(|| {
                ServiceError::new(
                    ErrorCode::OutcomeUnknown,
                    "未收到工具后台响应，操作结果未知，请刷新。",
                )
            })?
    }
}

struct Host {
    app: AppHandle,
    tool: String,
    live: Arc<AtomicBool>,
    writes: Arc<InFlightWrites>,
    tx: SyncSender<Message>,
    directory: PathBuf,
    tasks: HashMap<String, (i64, Value, Option<i64>)>,
    watcher: Arc<Mutex<Option<RecommendedWatcher>>>,
    files_changed: Arc<AtomicBool>,
    window_jobs: Arc<AtomicUsize>,
    io: IoJobs,
    external_files: Arc<Mutex<external_files::ExternalFiles>>,
    external_dirty: Arc<AtomicBool>,
    external_revision: Arc<AtomicUsize>,
    connections: Arc<Mutex<ToolConnections>>,
}

impl Host {
    fn call(&mut self, request: &Value) -> Result<Value, ServiceError> {
        let field = |name: &str| {
            request[name].as_str().ok_or_else(|| {
                ServiceError::new(ErrorCode::InvalidInput, format!("缺少参数：{name}"))
            })
        };
        let op = field("op")?;
        if !self.live.load(Ordering::Acquire) && !matches!(op, "warn" | "cancel") {
            return Err(ServiceError::new(ErrorCode::Stopped, "工具后台正在停止。"));
        }
        match op {
            "listFiles" => {
                let directory = self.directory.clone();
                self.blocking(move || wrap(tool_documents::list_directory(&directory)?))
            }
            "read" | "readRuntime" => {
                let runtime = op == "readRuntime";
                let tool = self.tool.clone();
                let app = self.app.clone();
                let directory = self.directory.clone();
                let name = field("name")?.to_owned();
                self.blocking(move || {
                    let directory = if runtime {
                        tool_documents::runtime_directory(&app, &tool)?
                    } else {
                        directory
                    };
                    wrap(tool_documents::read(&directory, &name)?)
                })
            }
            "write" | "writeRuntime" => {
                let runtime = op == "writeRuntime";
                let tool = self.tool.clone();
                let app = self.app.clone();
                let lease = self.writes.lease()?;
                let directory = self.directory.clone();
                let name = field("name")?.to_owned();
                let text = field("text")?.to_owned();
                let revision = request["revision"].as_str().map(str::to_owned);
                let live = self.live.clone();
                self.blocking(move || {
                    let _lease = lease;
                    if !live.load(Ordering::Acquire) {
                        return Err(ServiceError::new(ErrorCode::Stopped, "工具后台正在停止。"));
                    }
                    let directory = if runtime { tool_documents::runtime_directory(&app, &tool)? } else { directory };
                    let start = Instant::now();
                    let result = tool_documents::write(&directory, &name, &text, revision.as_deref());
                    if let Some(trace) = Trace::current() {
                        trace.duration("files","document.save",start,300,result.is_ok(),
                            json!({"resource":crate::logging::resource(std::path::Path::new(&name)),"bytes":text.len(),
                                   "errorCode":result.as_ref().err().map(|e|e.code)}));
                    }
                    wrap(result?)
                })
            }
            "readConfig" => {
                let app = self.app.clone();
                let tool = self.tool.clone();
                let file = serde_json::from_value(request["file"].clone())
                    .map_err(|_| "配置分类无效。")?;
                self.blocking(move || {
                    wrap(crate::config::unified_config::tool_snapshot(
                        &app, &tool, file,
                    )?)
                })
            }
            "updateConfig" => {
                let lease = self.writes.lease()?;
                let app = self.app.clone();
                let tool = self.tool.clone();
                let file = serde_json::from_value(request["file"].clone())
                    .map_err(|_| "配置分类无效。")?;
                let revision = field("revision")?.to_owned();
                let changes = serde_json::from_value(request["changes"].clone())
                    .map_err(|_| "配置变更无效。")?;
                let live = self.live.clone();
                self.blocking(move || {
                    let _lease = lease;
                    crate::config::unified_config::commit_tool(
                        &app,
                        &tool,
                        file,
                        &revision,
                        changes,
                        Some(&live),
                    )
                    .map(|()| Value::Null)
                })
            }
            "watch" => self.watch(),
            "watchExternal" => {
                let files = self.external_files.clone();
                let dirty = self.external_dirty.clone();
                let revision = self.external_revision.clone();
                let changed = dirty.clone();
                let id = field("id")?.to_owned();
                let path = PathBuf::from(field("path")?);
                let wake = self.tx.clone();
                self.blocking(move || {
                    files.lock().map_err(|_| "外部文件监听不可用。")?.watch(
                        &id,
                        &path,
                        move || {
                            dirty.store(true, Ordering::Release);
                            let _ = wake.try_send(Message::Wake);
                        },
                    )?;
                    revision.fetch_add(1, Ordering::AcqRel);
                    changed.store(true, Ordering::Release);
                    Ok(Value::Null)
                })
            }
            "unwatchExternal" => {
                let files = self.external_files.clone();
                let revision = self.external_revision.clone();
                let dirty = self.external_dirty.clone();
                let id = field("id")?.to_owned();
                self.blocking(move || {
                    files
                        .lock()
                        .map_err(|_| "外部文件监听不可用。")?
                        .unwatch(&id);
                    revision.fetch_add(1, Ordering::AcqRel);
                    dirty.store(true, Ordering::Release);
                    Ok(Value::Null)
                })
            }
            "readExternal" => {
                let files = self.external_files.clone();
                let id = field("id")?.to_owned();
                let wake = self.tx.clone();
                self.io.start(
                    async move {
                        let path = tauri::async_runtime::spawn_blocking(move || {
                            files.lock().map_err(|_| "外部文件监听不可用。")?.path(&id)
                        })
                        .await
                        .map_err(|e| e.to_string())??;
                        Ok(external_files::read(path).await?)
                    },
                    move || {
                        let _ = wake.try_send(Message::Wake);
                    },
                )
            }
            "openConnection" => {
                let config = serde_json::from_value(request["config"].clone())
                    .map_err(|_| "连接参数无效。")?;
                let password = field("password")?.to_owned();
                let certificates = serde_json::from_value(request["certificates"].clone())
                    .map_err(|_| "证书参数无效。")?;
                let connections = self.connections.clone();
                self.blocking(move || {
                    let db = crate::database::mysql::Connection::connect(
                        config,
                        &password,
                        certificates,
                    )?;
                    Ok(json!(
                        connections
                            .lock()
                            .map_err(|_| "工具连接服务不可用。")?
                            .open(db)?
                    ))
                })
            }
            "watchConnection" | "releaseConnection" | "query" | "execute" => {
                let id =
                    uuid::Uuid::parse_str(field("connectionId")?).map_err(|_| "连接标识无效。")?;
                let wake = self.tx.clone();
                let connections = self.connections.clone();
                match op {
                    "watchConnection" => self.blocking(move || {
                        Ok(connections
                            .lock()
                            .map_err(|_| "工具连接服务不可用。")?
                            .watch(id, move || {
                                let _ = wake.try_send(Message::Wake);
                            })?)
                    }),
                    "releaseConnection" => self.blocking(move || {
                        connections
                            .lock()
                            .map_err(|_| "工具连接服务不可用。")?
                            .release(id);
                        Ok(Value::Null)
                    }),
                    _ => {
                        let sql = field("sql")?.to_string();
                        let parameters = request["parameters"]
                            .as_array()
                            .ok_or("缺少 SQL 参数列表。")?
                            .clone();
                        let execute = op == "execute";
                        let lease = self.writes.lease()?;
                        let live = self.live.clone();
                        self.io.start(
                            async move {
                                let connection = tauri::async_runtime::spawn_blocking(move || {
                                    connections
                                        .lock()
                                        .map_err(|_| "工具连接服务不可用。")?
                                        .connection(id)
                                })
                                .await
                                .map_err(|error| error.to_string())??;
                                // Do not abort the SQL driver task when JS stops waiting for a write reply.
                                // It retains the old session lease until the driver's own bounded result.
                                if execute {
                                    tauri::async_runtime::spawn(async move {
                                        let _lease = lease;
                                        if !live.load(Ordering::Acquire) {
                                            return Err(ServiceError::new(
                                                ErrorCode::Stopped,
                                                "工具后台正在停止。",
                                            ));
                                        }
                                        connection.request(sql, parameters, true).await
                                    })
                                    .await
                                    .map_err(|error| error.to_string())?
                                } else {
                                    connection.request(sql, parameters, false).await
                                }
                            },
                            move || {
                                let _ = wake.try_send(Message::Wake);
                            },
                        )
                    }
                }
            }
            "now" => {
                let now = Local::now();
                Ok(
                    json!({ "local": now.format("%Y-%m-%d %H:%M:%S").to_string(), "timestamp": now.timestamp_millis() }),
                )
            }
            "localTimestamp" => {
                let value = NaiveDateTime::parse_from_str(field("local")?, "%Y-%m-%d %H:%M:%S")
                    .map_err(|e| e.to_string())?;
                Ok(json!(
                    Local
                        .from_local_datetime(&value)
                        .earliest()
                        .map(|value| value.timestamp_millis())
                ))
            }
            "isWorkday" => {
                let app = self.app.clone();
                let date = field("date")?.to_owned();
                self.blocking(move || wrap(holidays::is_workday(&app, &date)?))
            }
            "uuid" => wrap(uuid::Uuid::new_v4().to_string()),
            "schedule" => {
                let id = field("id")?;
                let at = request["at"].as_i64().ok_or("调度时间无效。")?;
                let interval = if request["intervalMs"].is_null() {
                    None
                } else {
                    Some(
                        request["intervalMs"]
                            .as_i64()
                            .filter(|value| (100..=86_400_000).contains(value))
                            .ok_or("周期任务间隔无效。")?,
                    )
                };
                if id.is_empty()
                    || id.len() > 200
                    || (self.tasks.len() >= 1024 && !self.tasks.contains_key(id))
                {
                    return Err("调度 ID 无效或任务数超出限制。".into());
                }
                self.tasks
                    .insert(id.to_string(), (at, request["data"].clone(), interval));
                Ok(Value::Null)
            }
            "cancel" => {
                self.tasks.remove(field("id")?);
                Ok(Value::Null)
            }
            "openWindow" | "closeWindow" => Ok(self.window(request, op == "openWindow")?),
            "notify" => {
                let title = field("title")?;
                let body = field("body")?;
                if title.chars().count() > 100 || body.chars().count() > 500 {
                    return Err("通知长度超出限制。".into());
                }
                let (title, body) = (title.to_owned(), body.to_owned());
                let app = self.app.clone();
                let live = self.live.clone();
                let lease = self.writes.lease()?;
                self.blocking(move || {
                    let _lease = lease;
                    if live.load(Ordering::Acquire)
                        && AppSettings::load(&app)?.show_tool_notifications
                    {
                        app.notification()
                            .builder()
                            .title(crate::runtime::app_environment::ENV.title(&title))
                            .body(body)
                            .show()
                            .map_err(|e| e.to_string())?;
                    }
                    Ok(Value::Null)
                })
            }
            "emit" => {
                let event = field("event")?;
                if event.is_empty()
                    || event.len() > 80
                    || !event
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
                {
                    return Err("事件名无效。".into());
                }
                self.app
                    .emit(&format!("{}:{event}", self.tool), &request["data"])
                    .map_err(|e| e.to_string())?;
                Ok(Value::Null)
            }
            "diagnostic" => {
                let name = field("event")?;
                if name.len() > 64
                    || !name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                {
                    return Err("诊断事件名称无效。".into());
                }
                if let Some(trace) = Trace::current() {
                    trace.child().event(log::Level::Debug,"background",name,"后台步骤",
                        json!({"count":request["count"].as_u64(),"durationMs":request["durationMs"].as_u64()}));
                }
                Ok(Value::Null)
            }
            "warn" => {
                let message = field("message")?;
                if let Some(trace) = Trace::current() {
                    trace.event(
                        log::Level::Warn,
                        "background",
                        "warning",
                        "后台操作异常",
                        json!({"errorCode":crate::logging::category(message)}),
                    );
                }
                Ok(Value::Null)
            }
            _ => Err("未知工具后台能力。".into()),
        }
    }

    fn blocking(
        &mut self,
        operation: impl FnOnce() -> Result<Value, ServiceError> + Send + 'static,
    ) -> Result<Value, ServiceError> {
        let wake = self.tx.clone();
        let trace = Trace::current().map(|t| t.child());
        self.io.start(
            async move {
                tauri::async_runtime::spawn_blocking(move || {
                    let _scope = trace.as_ref().map(Trace::enter);
                    operation()
                })
                .await
                .map_err(|error| error.to_string())?
            },
            move || {
                let _ = wake.try_send(Message::Wake);
            },
        )
    }

    fn watch(&mut self) -> Result<Value, ServiceError> {
        let watcher = self.watcher.clone();
        let directory = self.directory.clone();
        let tx = self.tx.clone();
        let pending = self.files_changed.clone();
        self.blocking(move || {
            let mut slot = watcher.lock().map_err(|_| "工具文档监听不可用。")?;
            if slot.is_some() {
                return Ok(Value::Null);
            }
            let mut watcher =
                notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                    let relevant = match event {
                        Ok(event) => !matches!(event.kind, EventKind::Access(_)),
                        Err(error) => {
                            log::warn!("工具文档监听异常：{error}");
                            true
                        }
                    };
                    if relevant && !pending.swap(true, Ordering::AcqRel) {
                        let _ = tx.try_send(Message::Wake);
                    }
                })
                .map_err(|e| e.to_string())?;
            watcher
                .watch(&directory, RecursiveMode::NonRecursive)
                .map_err(|e| e.to_string())?;
            *slot = Some(watcher);
            Ok(Value::Null)
        })
    }

    fn next_task(&mut self, now: i64, wait: &mut Duration) -> Option<Value> {
        let (id, at) = self
            .tasks
            .iter()
            .min_by_key(|(id, (at, _, _))| (*at, *id))
            .map(|(id, (at, _, _))| (id.clone(), *at))?;
        if at > now {
            *wait = (*wait).min(Duration::from_millis(at.saturating_sub(now) as u64));
            return None;
        }
        let (_, data, interval) = self.tasks.remove(&id).expect("selected task");
        if let Some(interval) = interval {
            // Skip missed ticks. Leave the next occurrence registered before dispatch so
            // the handler can cancel or replace it, including after an await.
            let remaining = interval - now.saturating_sub(at) % interval;
            self.tasks.insert(
                id.clone(),
                (now.saturating_add(remaining), data.clone(), Some(interval)),
            );
        }
        *wait = Duration::ZERO;
        Some(json!({ "type": "task", "id": id, "data": data }))
    }

    fn window(&self, request: &Value, open: bool) -> Result<Value, String> {
        let window = request["window"]
            .as_str()
            .ok_or("缺少窗口类型。")?
            .to_string();
        let key = request["key"].as_str().map(str::to_string);
        let label = builtin_tools::window_label(&self.tool, &window, key.as_deref())?;
        let title = request["title"].as_str().map(str::to_string);
        let data = request.get("data").cloned();
        if title
            .as_ref()
            .is_some_and(|title| title.chars().count() > 100)
        {
            return Err("工具窗口标题过长。".into());
        }
        let id = request["id"]
            .as_str()
            .filter(|id| !id.is_empty() && id.len() <= 200)
            .ok_or("窗口请求 ID 无效。")?
            .to_string();
        let lease = self.writes.lease()?;
        let jobs = self.window_jobs.clone();
        if jobs
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |value| {
                (value < WINDOW_LIMIT).then_some(value + 1)
            })
            .is_err()
        {
            return Err("工具窗口请求繁忙。".into());
        }
        let (app, tool, live, tx) = (
            self.app.clone(),
            self.tool.clone(),
            self.live.clone(),
            self.tx.clone(),
        );
        let trace = Trace::current()
            .map(|t| t.child())
            .unwrap_or_else(|| Trace::root(&tool, "window.open", "scheduler"));
        tauri::async_runtime::spawn_blocking(move || {
            let _scope = trace.enter();
            let start = Instant::now();
            let _lease = lease;
            let result = if !live.load(Ordering::Acquire) {
                Err("工具后台正在停止。".into())
            } else if open {
                tool_windows::open(
                    &app,
                    &tool,
                    &window,
                    key.as_deref(),
                    title.as_deref(),
                    data,
                    Some(&live),
                )
            } else {
                tool_windows::dismiss(&app, &label, &live)
            };
            trace.duration(
                "windows",
                if open { "window.open" } else { "window.close" },
                start,
                1000,
                result.is_ok(),
                json!({"target":window}),
            );
            if live.load(Ordering::Acquire) {
                let _ = tx.send(Message::Window(
                    json!({ "type": "window", "id": id, "error": result.err() }),
                    trace,
                ));
            } else if let Err(error) = result {
                log::debug!("工具窗口请求结束 工具={tool} 标签={label} 错误={error}");
            }
            jobs.fetch_sub(1, Ordering::AcqRel);
        });
        Ok(Value::Null)
    }
}

fn wrap(value: impl serde::Serialize) -> Result<Value, ServiceError> {
    serde_json::to_value(value).map_err(|error| error.to_string().into())
}

type Startup = (Receiver<Result<(), String>>, Arc<Completion>);

fn release_reply(value: Result<Value, ServiceError>) -> String {
    match value {
        Ok(value) => json!({ "value": value }).to_string(),
        Err(error) => json!({ "error": error }).to_string(),
    }
}

fn complete_io(ctx: &Ctx<'_>, result: io::IoResult) -> Result<(), String> {
    let complete: Function = ctx
        .globals()
        .get("jujuCompleteIo")
        .catch(ctx)
        .map_err(|e| e.to_string())?;
    complete
        .call::<_, ()>((result.id, release_reply(result.value)))
        .catch(ctx)
        .map_err(|e| e.to_string())
}

type ScanResult = (Vec<Value>, Duration, usize);

#[derive(Default)]
struct ExternalScan {
    result: Option<Receiver<ScanResult>>,
    next: Option<Instant>,
    periodic: bool,
    resumed: bool,
}

impl ExternalScan {
    fn events(
        &mut self,
        host: &Host,
        periodic: bool,
        resumed: bool,
        wait: &mut Duration,
    ) -> Vec<Value> {
        self.periodic |= periodic;
        self.resumed |= resumed;
        let mut events = Vec::new();
        if let Some(result) = &self.result {
            match result.try_recv() {
                Ok((scanned, delay, revision)) => {
                    self.result = None;
                    self.next = (delay != Duration::MAX).then(|| Instant::now() + delay);
                    if revision == host.external_revision.load(Ordering::Acquire) {
                        events = scanned;
                    } else {
                        self.resumed = true;
                    }
                }
                Err(mpsc::TryRecvError::Empty) => return events,
                Err(mpsc::TryRecvError::Disconnected) => self.result = None,
            }
        }
        let dirty = host.external_dirty.swap(false, Ordering::AcqRel);
        let due = self.next.is_some_and(|at| at <= Instant::now());
        if dirty || due || self.periodic || self.resumed {
            let files = host.external_files.clone();
            let revision = host.external_revision.clone();
            let wake = host.tx.clone();
            let periodic = std::mem::take(&mut self.periodic);
            let resumed = std::mem::take(&mut self.resumed);
            let (send, result) = mpsc::sync_channel(1);
            self.result = Some(result);
            self.next = None;
            tauri::async_runtime::spawn_blocking(move || {
                let mut delay = Duration::MAX;
                if let Ok(mut files) = files.lock() {
                    let events = files.take_events(periodic, resumed, &mut delay);
                    let _ = send.send((events, delay, revision.load(Ordering::Acquire)));
                }
                let _ = wake.try_send(Message::Wake);
            });
        } else if let Some(next) = self.next {
            *wait = (*wait).min(next.saturating_duration_since(Instant::now()));
        }
        events
    }
}

fn drain_jobs(ctx: &Ctx<'_>, deadline: &RefCell<Instant>) -> Result<(), String> {
    // Use the context's unlocked job API while already inside Context::with.
    loop {
        if Instant::now() > *deadline.borrow() {
            return Err("工具脚本执行超时。".into());
        }
        if !ctx.execute_pending_job() {
            return Ok(());
        }
    }
}

fn dispatch_event(
    ctx: &Ctx<'_>,
    event: Value,
    mut poll_io: impl FnMut(Duration) -> Option<io::IoResult>,
    live: &AtomicBool,
    deadline: &RefCell<Instant>,
    expires: Instant,
    stopping: bool,
) -> Result<Result<Value, ServiceError>, ServiceError> {
    let dispatch: Function = ctx
        .globals()
        .get("jujuDispatch")
        .catch(ctx)
        .map_err(|e| e.to_string())?;
    let result: rquickjs::Value = dispatch
        .call((event.to_string(),))
        .catch(ctx)
        .map_err(|e| e.to_string())?;
    let result = if let Some(promise) = result.as_promise() {
        loop {
            drain_jobs(ctx, deadline)?;
            if let Some(result) = promise.result::<String>() {
                break result.catch(ctx).map_err(|e| e.to_string())?;
            }
            let remaining = expires.saturating_duration_since(Instant::now());
            if remaining.is_zero() || stopping || !live.load(Ordering::Acquire) {
                return Err(ServiceError::new(
                    ErrorCode::OutcomeUnknown,
                    "工具后台等待异步操作超时或已停止，外部操作结果可能未知。",
                ));
            }
            let completion = poll_io(remaining.min(Duration::from_millis(50)));
            if let Some(completion) = completion {
                *deadline.borrow_mut() = expires.min(Instant::now() + JS_LIMIT);
                let _scope = completion.trace.as_ref().map(Trace::enter);
                complete_io(ctx, completion)?;
                drain_jobs(ctx, deadline)?;
            }
        }
    } else {
        result
            .get::<String>()
            .catch(ctx)
            .map_err(|e| e.to_string())?
    };
    drain_jobs(ctx, deadline)?;
    let result: Value = serde_json::from_str(&result).map_err(|e| e.to_string())?;
    if let Some(error) = result.get("error") {
        let error = if let Some(message) = error.as_str() {
            message.into()
        } else {
            serde_json::from_value(error.clone()).map_err(|e| e.to_string())?
        };
        Ok(Err(error))
    } else {
        Ok(Ok(result["value"].clone()))
    }
}

fn run(
    script: &str,
    host: Host,
    rx: Receiver<Message>,
    started: &SyncSender<Result<(), String>>,
) -> Result<(), ServiceError> {
    let runtime = Runtime::new().map_err(|error| error.to_string())?;
    runtime.set_memory_limit(128 * 1024 * 1024);
    runtime.set_max_stack_size(1024 * 1024);
    let deadline = Rc::new(RefCell::new(Instant::now() + JS_LIMIT));
    let timeout = deadline.clone();
    runtime.set_interrupt_handler(Some(Box::new(move || Instant::now() > *timeout.borrow())));
    let context = Context::full(&runtime).map_err(|error| error.to_string())?;
    let live = host.live.clone();
    let host = Rc::new(RefCell::new(host));
    let binding = host.clone();
    context.with(|ctx| -> Result<(), String> {
        use rquickjs::CatchResultExt;
        let native = Function::new(ctx.clone(), move |request: String| {
            release_reply(
                serde_json::from_str::<Value>(&request)
                    .map_err(|e| ServiceError::new(ErrorCode::InvalidInput, e.to_string()))
                    .and_then(|request| binding.borrow_mut().call(&request)),
            )
        })
        .catch(&ctx)
        .map_err(|error| error.to_string())?;
        ctx.globals()
            .set("jujuHost", native)
            .catch(&ctx)
            .map_err(|error| error.to_string())?;
        ctx.eval::<(), _>(script)
            .catch(&ctx)
            .map_err(|error| error.to_string())?;
        Ok(())
    })?;

    let dispatch = |event: Value, expires: Instant, stopping| -> Result<Value, ServiceError> {
        let kind = event["type"].as_str().unwrap_or("event");
        let source = match kind {
            "start" => "startup",
            "stop" => "shutdown",
            "files" | "fileChanged" => "watcher",
            "clock" if event["reason"] == "resumeOrClockChange" => "system",
            _ => "scheduler",
        };
        let trace = Trace::current().map(|t| t.child()).unwrap_or_else(|| {
            Trace::root(&host.borrow().tool, &format!("background.{kind}"), source)
        });
        let _scope = trace.enter();
        let started_at = Instant::now();
        let important = matches!(kind, "start" | "stop")
            || (kind == "request"
                && !matches!(
                    event["method"].as_str(),
                    Some("items" | "history" | "preview")
                ));
        if important {
            trace.event(
                log::Level::Debug,
                "background",
                "start",
                "后台开始",
                json!({}),
            );
        }
        *deadline.borrow_mut() = expires.min(Instant::now() + JS_LIMIT);
        let result = context.with(|ctx| {
            let result = dispatch_event(
                &ctx,
                event,
                |wait| host.borrow_mut().io.result(wait),
                &live,
                &deadline,
                expires,
                stopping,
            );
            if result.is_err() {
                host.borrow_mut().io.cancel();
                *deadline.borrow_mut() = Instant::now() + JS_LIMIT;
                if let Ok(forget) = ctx.globals().get::<_, Function>("jujuForgetIo") {
                    let _ = forget.call::<_, ()>(());
                }
            }
            result?
        });
        if important || result.is_err() || started_at.elapsed().as_secs() >= 1 {
            trace.duration(
                "background",
                "dispatch",
                started_at,
                1000,
                result.is_ok(),
                json!({"errorCode":result.as_ref().err().map(|e|e.code)}),
            );
        } else if trace.automatic() {
            trace.event(
                log::Level::Debug,
                "background",
                "dispatch",
                "后台已恢复",
                json!({"recoveryOnly":true}),
            );
        }
        result
    };
    dispatch(
        json!({ "type": "start" }),
        Instant::now() + RESPONSE_LIMIT,
        false,
    )?;
    // Cold startup does not wait on the receiver. Enable and rollback do.
    let _ = started.send(Ok(()));
    let sample_clock = || {
        (
            Instant::now(),
            Utc::now(),
            Local::now().offset().local_minus_utc(),
            suspended_ms(),
        )
    };
    let mut checked = sample_clock();
    let mut external_scan = ExternalScan::default();
    while live.load(Ordering::Acquire) {
        // Detached SDK operations can also settle after a synchronous handler returns.
        for _ in 0..io::JOB_LIMIT {
            let completion = host.borrow_mut().io.result(Duration::ZERO);
            let Some(completion) = completion else { break };
            let _scope = completion.trace.as_ref().map(Trace::enter);
            *deadline.borrow_mut() = Instant::now() + JS_LIMIT;
            if let Err(error) = context.with(|ctx| {
                complete_io(&ctx, completion)?;
                drain_jobs(&ctx, &deadline)
            }) {
                log::warn!(
                    "工具后台异步处理失败 工具={} 错误={error}",
                    host.borrow().tool
                );
            }
        }
        let current = sample_clock();
        let elapsed = current.0.duration_since(checked.0);
        let wall_ms = (current.1 - checked.1).num_milliseconds();
        let changed_clock = current.2 != checked.2
            || current.3.abs_diff(checked.3) >= 250
            || wall_ms.abs_diff(elapsed.as_millis() as i64) >= 2_000
            || elapsed >= CLOCK_CHECK + Duration::from_secs(2);
        let clock = changed_clock || elapsed >= CLOCK_CHECK;
        if clock {
            checked = current;
        }
        let (due, mut wait, changed) = {
            let mut host = host.borrow_mut();
            let mut wait = CLOCK_CHECK.saturating_sub(current.0.duration_since(checked.0));
            let due = host.next_task(current.1.timestamp_millis(), &mut wait);
            (due, wait, host.files_changed.swap(false, Ordering::AcqRel))
        };
        let handle = |event: Value| {
            if live.load(Ordering::Acquire) {
                // Dispatch reports failures with the originating trace and service code.
                let _ = dispatch(event, Instant::now() + RESPONSE_LIMIT, false);
            }
        };
        let file_events = external_scan.events(&host.borrow(), clock, changed_clock, &mut wait);
        let connection_events = host
            .borrow()
            .connections
            .try_lock()
            .map(|mut connections| connections.events())
            .unwrap_or_default();
        let timing_changed = due.is_some()
            || changed
            || clock
            || !file_events.is_empty()
            || !connection_events.is_empty();
        if let Some(due) = due {
            handle(due);
        }
        if changed {
            handle(json!({ "type": "files" }));
        }
        for event in file_events {
            handle(event);
        }
        for event in connection_events {
            handle(event);
        }
        if clock {
            let reason = if changed_clock {
                "resumeOrClockChange"
            } else {
                "periodic"
            };
            handle(json!({ "type": "clock", "reason": reason }));
        }
        match rx.recv_timeout(if timing_changed { Duration::ZERO } else { wait }) {
            Ok(message) if live.load(Ordering::Acquire) => match message {
                Message::Request {
                    trace,
                    method,
                    data,
                    reply,
                    expires,
                } => {
                    let _scope = trace.enter();
                    let queued = Instant::now().saturating_duration_since(expires - RESPONSE_LIMIT);
                    if queued.as_secs() >= 1 {
                        trace.event(
                            log::Level::Warn,
                            "background",
                            "queue",
                            "后台请求排队缓慢",
                            json!({"durationMs":queued.as_millis()}),
                        );
                    }
                    let result = if Instant::now() >= expires {
                        Err(ServiceError::new(
                            ErrorCode::Timeout,
                            "工具后台请求排队超时，尚未执行。",
                        ))
                    } else {
                        dispatch(
                            json!({ "type": "request", "method": method, "data": data }),
                            expires,
                            false,
                        )
                    };
                    let _ = reply.send(result);
                }
                Message::Window(event, trace) => {
                    let _scope = trace.enter();
                    handle(event);
                }
                Message::Wake => {}
            },
            Ok(_) | Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {}
        }
    }
    host.borrow_mut().io.cancel();
    let _ = dispatch(json!({ "type": "stop" }), Instant::now() + JS_LIMIT, true);
    Ok(())
}

#[tauri::command]
pub async fn run_tool_request(
    window: tauri::WebviewWindow,
    diagnostic: Option<Trace>,
    tool: String,
    instance: String,
    method: String,
    data: Value,
) -> Result<Value, ServiceError> {
    if builtin_tools::window_identity(window.label()).is_none_or(|(owner, _)| owner != tool)
        || method.is_empty()
        || method.len() > 80
    {
        return Err(ServiceError::new(
            ErrorCode::InvalidInput,
            "窗口无权请求此工具后台。",
        ));
    }
    let trace = Trace::from_ipc(diagnostic, window.label(), &format!("{tool}.{method}"));
    window
        .state::<Backgrounds>()
        .request(&window, &tool, &instance, method, data, trace)
        .await
}

pub fn stop_all(app: &AppHandle) -> Result<Vec<String>, String> {
    let bg: State<'_, Backgrounds> = app.state();
    let ids =
        bg.0.lock()
            .map_err(|_| "工具后台状态不可用。")?
            .iter()
            .filter(|(_, session)| session.live.load(Ordering::Acquire))
            .map(|(id, _)| id.clone())
            .collect::<Vec<_>>();
    for id in &ids {
        if let Err(error) = bg.stop(id) {
            if let Err(rollback) = restart(app, &ids) {
                return Err(format!("{error}；恢复工具后台失败：{rollback}"));
            }
            return Err(error);
        }
    }
    Ok(ids)
}

pub fn restart(app: &AppHandle, ids: &[String]) -> Result<(), String> {
    let mut errors = Vec::new();
    for id in ids {
        if let Some(tool) = builtin_tools::get(id)
            && let Err(error) = app.state::<Backgrounds>().start(app, tool)
        {
            errors.push(format!("{id}：{error}"));
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("；"))
    }
}
