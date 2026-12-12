use crate::{
    builtin_tools, external_files, holidays, settings::AppSettings, tool_documents, tool_windows,
};
use chrono::{Local, NaiveDateTime, TimeZone, Utc};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use rquickjs::{CatchResultExt, Context, Ctx, Function, Runtime};
use serde_json::{Value, json};
use std::cell::RefCell;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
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

enum Message {
    Request {
        method: String,
        data: Value,
        reply: SyncSender<Result<Value, String>>,
        expires: Instant,
    },
    Window(Value),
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
        let (count, _) = self.changed.wait_timeout_while(count, timeout, |count| *count != 0)
            .map_err(|_| "工具后台写入状态不可用。")?;
        if *count == 0 { Ok(()) } else { Err("工具后台写入尚未结束，操作结果可能未知。".into()) }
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
        let Some(script) = tool.background else {
            return Ok(());
        };
        let directory = tool_documents::directory(app, &tool.id)?;
        let mut sessions = self.0.lock().map_err(|_| "工具后台状态不可用。")?;
        if let Some(existing) = sessions.get(&tool.id) {
            if existing.live.load(Ordering::Acquire) {
                return Ok(());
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
        let host = Host {
            app: app.clone(),
            tool: tool.id.clone(),
            live: live.clone(),
            writes: writes.clone(),
            tx: tx.clone(),
            directory,
            tasks: HashMap::new(),
            watcher: None,
            files_changed: files_changed.clone(),
            window_jobs: Arc::new(AtomicUsize::new(0)),
            io: IoJobs::default(),
            external_files: external_files::ExternalFiles::default(),
            connections: ToolConnections::default(),
        };
        let id = tool.id.clone();
        std::thread::Builder::new()
            .name(format!("tool-{id}"))
            .spawn(move || {
                let active = host.live.clone();
                if let Err(error) = run(script, host, rx, &started_tx) {
                    let _ = started_tx.try_send(Err(error.clone()));
                    log::error!("工具后台停止 工具={id} 错误={error}");
                }
                active.store(false, Ordering::Release);
                completion.mark_done();
            })
            .map_err(|e| e.to_string())?;
        sessions.insert(tool.id.clone(), Session { tx, finished, live, writes, files_changed });
        drop(sessions);
        let result = started
            .recv_timeout(RESPONSE_LIMIT)
            .unwrap_or_else(|_| Err("工具后台启动超时。".into()));
        if result.is_err() {
            let _ = self.stop(&tool.id);
        }
        result
    }

    pub fn config_changed(&self, tool: &str) {
        if let Ok(sessions) = self.0.lock() && let Some(session) = sessions.get(tool) {
            session.files_changed.store(true, Ordering::Release);
            let _ = session.tx.try_send(Message::Wake);
        }
    }

    pub fn stop(&self, tool: &str) -> Result<(), String> {
        let (finished, writes) = {
            let sessions = self.0.lock().map_err(|_| "工具后台状态不可用。")?;
            let Some(session) = sessions.get(tool) else {
                return Ok(());
            };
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

    pub fn request(&self, tool: &str, method: String, data: Value) -> Result<Value, String> {
        let (reply, value) = mpsc::sync_channel(1);
        {
            let sessions = self.0.lock().map_err(|_| "工具后台状态不可用。")?;
            let session = sessions
                .get(tool)
                .filter(|session| session.live.load(Ordering::Acquire))
                .ok_or("工具后台未运行。")?;
            session
                .tx
                .try_send(Message::Request {
                    method,
                    data,
                    reply,
                    expires: Instant::now() + RESPONSE_LIMIT,
                })
                .map_err(|_| "工具后台繁忙，请重试。")?;
        }
        value
            .recv_timeout(RESPONSE_LIMIT)
            .map_err(|_| "工具后台响应超时，操作结果未知，请刷新。")?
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
    watcher: Option<RecommendedWatcher>,
    files_changed: Arc<AtomicBool>,
    window_jobs: Arc<AtomicUsize>,
    io: IoJobs,
    external_files: external_files::ExternalFiles,
    connections: ToolConnections,
}

impl Host {
    fn call(&mut self, request: &Value) -> Result<Value, String> {
        let field = |name: &str| {
            request[name]
                .as_str()
                .ok_or_else(|| format!("缺少参数：{name}"))
        };
        let op = field("op")?;
        if !self.live.load(Ordering::Acquire) && !matches!(op, "warn" | "cancel") {
            return Err("工具后台正在停止。".into());
        }
        match op {
            "read" => wrap(tool_documents::read(&self.directory, field("name")?)?),
            "write" => wrap(tool_documents::write(&self.directory, field("name")?, field("text")?, request["revision"].as_str())?),
            "readConfig" => {
                let file = serde_json::from_value(request["file"].clone()).map_err(|_| "配置分类无效。")?;
                wrap(crate::unified_config::tool_snapshot(&self.app, &self.tool, file)?)
            }
            "updateConfig" => {
                let lease = self.writes.lease()?;
                let app = self.app.clone();
                let tool = self.tool.clone();
                let file = serde_json::from_value(request["file"].clone()).map_err(|_| "配置分类无效。")?;
                let revision = field("revision")?.to_owned();
                let changes = serde_json::from_value(request["changes"].clone()).map_err(|_| "配置变更无效。")?;
                let live = self.live.clone();
                let wake = self.tx.clone();
                self.io.start(async move {
                    tauri::async_runtime::spawn_blocking(move || {
                        let _lease = lease;
                        crate::unified_config::commit_tool(&app, &tool, file, &revision, changes, Some(&live))
                            .map(|()| Value::Null)
                    }).await.map_err(|error| error.to_string())?
                }, move || { let _ = wake.try_send(Message::Wake); })
            }
            "watch" => self.watch(),
            "watchExternal" => {
                let wake = self.tx.clone();
                self.external_files
                    .watch(field("id")?, Path::new(field("path")?), move || {
                        let _ = wake.try_send(Message::Wake);
                    })?;
                Ok(Value::Null)
            }
            "unwatchExternal" => {
                self.external_files.unwatch(field("id")?);
                Ok(Value::Null)
            }
            "readExternal" => {
                let path = self.external_files.path(field("id")?)?;
                let wake = self.tx.clone();
                self.io.start(external_files::read(path), move || {
                    let _ = wake.try_send(Message::Wake);
                })
            }
            "watchConnection" | "releaseConnection" | "query" | "execute" => {
                let id =
                    uuid::Uuid::parse_str(field("connectionId")?).map_err(|_| "连接标识无效。")?;
                let wake = self.tx.clone();
                match op {
                    "watchConnection" => self.connections.watch(&self.app, id, move || {
                        let _ = wake.try_send(Message::Wake);
                    }),
                    "releaseConnection" => {
                        self.connections.release(id);
                        Ok(Value::Null)
                    }
                    _ => {
                        let connection = self.connections.connection(&self.app, id)?;
                        let sql = field("sql")?.to_string();
                        let parameters = request["parameters"]
                            .as_array()
                            .ok_or("缺少 SQL 参数列表。")?
                            .clone();
                        let execute = op == "execute";
                        self.io.start(
                            async move { connection.request(sql, parameters, execute).await },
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
            "isWorkday" => wrap(holidays::is_workday(&self.app, field("date")?)?),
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
            "openWindow" | "closeWindow" => self.window(request, op == "openWindow"),
            "notify" => {
                let title = field("title")?;
                let body = field("body")?;
                if title.chars().count() > 100 || body.chars().count() > 500 {
                    return Err("通知长度超出限制。".into());
                }
                if AppSettings::load(&self.app)?.show_tool_notifications {
                    self.app
                        .notification()
                        .builder()
                        .title(title)
                        .body(body)
                        .show()
                        .map_err(|e| e.to_string())?;
                }
                Ok(Value::Null)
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
            "warn" => {
                log::warn!("工具={} {}", self.tool, field("message")?);
                Ok(Value::Null)
            }
            _ => Err("未知工具后台能力。".into()),
        }
    }

    fn watch(&mut self) -> Result<Value, String> {
        if self.watcher.is_some() {
            return Ok(Value::Null);
        }
        let tx = self.tx.clone();
        let pending = self.files_changed.clone();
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
            .watch(&self.directory, RecursiveMode::NonRecursive)
            .map_err(|e| e.to_string())?;
        self.watcher = Some(watcher);
        Ok(Value::Null)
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
        tauri::async_runtime::spawn_blocking(move || {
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
            if live.load(Ordering::Acquire) {
                let _ = tx.send(Message::Window(
                    json!({ "type": "window", "id": id, "error": result.err() }),
                ));
            } else if let Err(error) = result {
                log::debug!("工具窗口请求结束 工具={tool} 标签={label} 错误={error}");
            }
            jobs.fetch_sub(1, Ordering::AcqRel);
        });
        Ok(Value::Null)
    }
}

fn wrap(value: impl serde::Serialize) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|error| error.to_string())
}

fn release_reply(value: Result<Value, String>) -> String {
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
) -> Result<Value, String> {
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
                return Err("工具后台等待异步操作超时或已停止，外部操作结果可能未知。".into());
            }
            let completion = poll_io(remaining.min(Duration::from_millis(50)));
            if let Some(completion) = completion {
                *deadline.borrow_mut() = Instant::now() + JS_LIMIT;
                complete_io(ctx, completion)?;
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
    match result["error"].as_str() {
        Some(error) => Err(error.into()),
        None => Ok(result["value"].clone()),
    }
}

fn run(
    script: &str,
    host: Host,
    rx: Receiver<Message>,
    started: &SyncSender<Result<(), String>>,
) -> Result<(), String> {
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
                    .map_err(|e| e.to_string())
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

    let dispatch = |event: Value, expires: Instant, stopping| -> Result<Value, String> {
        *deadline.borrow_mut() = Instant::now() + JS_LIMIT;
        context.with(|ctx| {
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
            result
        })
    };
    dispatch(
        json!({ "type": "start" }),
        Instant::now() + RESPONSE_LIMIT,
        false,
    )?;
    started.send(Ok(())).map_err(|e| e.to_string())?;
    let sample_clock = || {
        (
            Instant::now(),
            Utc::now(),
            Local::now().offset().local_minus_utc(),
            suspended_ms(),
        )
    };
    let mut checked = sample_clock();
    while live.load(Ordering::Acquire) {
        // Detached SDK operations can also settle after a synchronous handler returns.
        for _ in 0..io::JOB_LIMIT {
            let completion = host.borrow_mut().io.result(Duration::ZERO);
            let Some(completion) = completion else { break };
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
            if live.load(Ordering::Acquire)
                && let Err(error) = dispatch(event, Instant::now() + RESPONSE_LIMIT, false)
            {
                log::warn!("工具后台处理失败 工具={} 错误={error}", host.borrow().tool);
            }
        };
        let file_events =
            host.borrow_mut()
                .external_files
                .take_events(clock, changed_clock, &mut wait);
        let connection_events = host.borrow_mut().connections.events();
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
                    method,
                    data,
                    reply,
                    expires,
                } => {
                    let result = if Instant::now() >= expires {
                        Err("工具后台请求排队超时，尚未执行。".into())
                    } else {
                        dispatch(
                            json!({ "type": "request", "method": method, "data": data }),
                            expires,
                            false,
                        )
                    };
                    let _ = reply.send(result);
                }
                Message::Window(event) => handle(event),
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
    tool: String,
    method: String,
    data: Value,
) -> Result<Value, String> {
    if builtin_tools::window_identity(window.label()).is_none_or(|(owner, _)| owner != tool)
        || method.is_empty()
        || method.len() > 80
    {
        return Err("窗口无权请求此工具后台。".into());
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Backgrounds>().request(&tool, method, data)
    })
    .await
    .map_err(|e| e.to_string())?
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
