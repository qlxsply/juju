mod deadline_scheduler;
mod file_io;
pub mod holidays;
mod json_documents;
#[allow(dead_code)]
mod reminder_queue;
mod scheduler;
mod settings;
mod toto;
mod tool_close;
mod tool_execution;
mod logging;
mod tool_registry;
mod update_check;

use chrono::{Local, NaiveDateTime, NaiveTime, SecondsFormat, TimeZone, Utc};
use deadline_scheduler::DeadlineScheduler;
use scheduler::TaskScheduler;
use serde::{Deserialize, Serialize};
use settings::AppSettings;
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, LogicalPosition, Manager, PhysicalPosition, Position, State, WindowEvent};
use tauri_plugin_autostart::ManagerExt as AutostartManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use toto::{TotoHistoryItem, TotoHoliday, TotoItem};

struct LauncherShortcutStatus {
    launcher: Mutex<Option<String>>,
    tools: Mutex<BTreeMap<String, String>>,
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowPosition {
    x: f64,
    y: f64,
    width: Option<f64>,
    height: Option<f64>,
    maximized: bool,
}

struct WindowPositionStore(Arc<Mutex<HashMap<String, WindowPosition>>>);
static TOTO_SYNC_LOCK: Mutex<()> = Mutex::new(());
static DAILY_REVIEW_LOCK: Mutex<()> = Mutex::new(());
static SETTINGS_TRANSACTION_LOCK: Mutex<()> = Mutex::new(());
static TRAY_MENU_LOCK: Mutex<()> = Mutex::new(());
static MAIN_WINDOW_LOCK: Mutex<()> = Mutex::new(());
static PENDING_TOOL_LAUNCHES: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());
#[derive(Default)]
struct ReminderWindows(Mutex<HashMap<String, usize>>);

#[tauri::command]
fn complete_tool_close_check(
    window: tauri::WebviewWindow,
    state: State<'_, tool_close::ToolCloseChecks>,
    request_id: String,
    allowed: bool,
) -> Result<(), String> {
    state.respond(&request_id, window.label(), allowed)
}

fn next_reminder_slot(slots: &HashMap<String, usize>) -> usize {
    (0..4)
        .find(|index| !slots.values().any(|value| value == index))
        .unwrap_or(3)
}

fn toto_window_icon() -> Result<tauri::image::Image<'static>, String> {
    tauri::image::Image::from_bytes(include_bytes!("../../src/assets/icons/toto/64x64.png"))
        .map_err(|error| error.to_string())
}

fn show_toto_reminder(app: &AppHandle, id: &str) -> Result<(), String> {
    let id = uuid::Uuid::parse_str(id)
        .map_err(|error| error.to_string())?
        .to_string();
    let label = format!("toto-reminder-{id}");
    let slots = app.state::<ReminderWindows>();
    let mut slots = slots.0.lock().map_err(|_| "提醒窗口管理器不可用。")?;
    if app.get_webview_window(&label).is_some() {
        return Ok(());
    }
    let slot = next_reminder_slot(&slots);
    let main = app.get_webview_window("main");
    let width: f64 = 600.0;
    let height = (width / 1.618_033_988_75).round();
    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        &label,
        tauri::WebviewUrl::App(format!("/?window=toto-reminder&id={id}").into()),
    )
    .title("提醒")
    .inner_size(width, height)
    .resizable(false)
    .decorations(false)
    .icon(toto_window_icon()?)
    .map_err(|error| error.to_string())?;
    if let Some(monitor) = main.and_then(|window| window.current_monitor().ok().flatten()) {
        let scale = monitor.scale_factor();
        let area = monitor.work_area();
        let x = area.position.x as f64 / scale
            + (area.size.width as f64 / scale - width) / 2.0
            + slot as f64 * 24.0;
        let y = area.position.y as f64 / scale
            + (area.size.height as f64 / scale - height) / 2.0
            + slot as f64 * 24.0;
        builder = builder.position(x, y);
    } else {
        builder = builder.center();
    }
    let window = builder.build().map_err(|error| error.to_string())?;
    log::info!("提醒展示 类型=ToTo事项 ID={id}");
    log::debug!("提醒展示 类型=ToTo事项 ID={id} 详情={:?}", toto::load_items(app).map(|items| items.into_iter().find(|item| item.id == id)));
    slots.insert(label.clone(), slot);
    drop(slots);
    let app = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            if let Ok(mut slots) = app.state::<ReminderWindows>().0.lock() {
                slots.remove(&label);
            }
        }
    });
    Ok(())
}

fn queue_reminder_delivery(app: &AppHandle, id: &str, delay_seconds: i64) -> Result<(), String> {
    let Some(epoch) = app.state::<tool_execution::ToolExecutionGate>().epoch()? else { return Ok(()); };
    let scheduler = app.state::<DeadlineScheduler>();
    let app = app.clone();
    scheduler.schedule(
        Utc::now() + chrono::Duration::seconds(delay_seconds),
        "toto.delivery",
        id,
        move |id| {
            let gate = app.state::<tool_execution::ToolExecutionGate>();
            let Ok(Some(_lease)) = gate.enter(epoch) else { return; };
            let result = toto::load_items(&app).and_then(|items| {
                if items
                    .iter()
                    .any(|item| item.id == id && item.reminder_status == "待确认")
                {
                    show_toto_reminder(&app, &id)?;
                    let latest = toto::load_items(&app)?;
                    sync_reminder_window(
                        &app,
                        &id,
                        latest
                            .iter()
                            .any(|item| item.id == id && item.reminder_status == "待确认"),
                    );
                    Ok(())
                } else {
                    Ok(())
                }
            });
            if let Err(error) = result {
                log::warn!("Could not show Toto reminder {id}: {error}");
                if let Err(error) = queue_reminder_delivery(&app, &id, 30) {
                    log::warn!("Could not retry Toto reminder {id}: {error}");
                }
            }
        },
    )
}

fn retry_toto_item(app: &AppHandle, id: &str) {
    let Ok(Some(epoch)) = app.state::<tool_execution::ToolExecutionGate>().epoch() else { return; };
    let scheduler = app.state::<DeadlineScheduler>();
    let app = app.clone();
    if let Err(error) = scheduler.schedule(
        Utc::now() + chrono::Duration::seconds(30),
        "toto.retry",
        id,
        move |id| {
            let gate = app.state::<tool_execution::ToolExecutionGate>();
            let Ok(Some(_lease)) = gate.enter(epoch) else { return; };
            let Ok(_guard) = TOTO_SYNC_LOCK.lock() else {
                log::error!("ToTo 提醒重试同步锁不可用");
                return;
            };
            match toto::load_items(&app) {
                Ok(items) => {
                    if let Some(item) = items.iter().find(|item| item.id == id) {
                        if let Err(error) = schedule_toto_item(&app, item) {
                            log::warn!("Could not retry Toto item {id}: {error}");
                            retry_toto_item(&app, &id);
                        }
                    }
                }
                Err(error) => {
                    log::warn!("Could not reload Toto item {id}: {error}");
                    retry_toto_item(&app, &id);
                }
            }
        },
    ) {
        log::warn!("Could not queue retry for Toto item {id}: {error}");
    }
}

fn schedule_toto_item(app: &AppHandle, item: &TotoItem) -> Result<(), String> {
    let Some(epoch) = app.state::<tool_execution::ToolExecutionGate>().epoch()? else { return Ok(()); };
    let scheduler = app.state::<DeadlineScheduler>();
    scheduler.cancel("toto.item", &item.id)?;
    if item.reminder_status != "未提醒" {
        return Ok(());
    }
    let Some(value) = item.reminder_at.as_deref() else {
        return Ok(());
    };
    let local = NaiveDateTime::parse_from_str(value, "%Y-%m-%d %H:%M:%S")
        .map_err(|error| format!("提醒时间无效：{error}"))?;
    let at = Local
        .from_local_datetime(&local)
        .earliest()
        .ok_or_else(|| format!("提醒时间不在本地时区有效范围内：{value}"))?
        .with_timezone(&Utc);
    let app = app.clone();
    let expected = value.to_owned();
    scheduler.schedule(at, "toto.item", &item.id, move |id| {
        let gate = app.state::<tool_execution::ToolExecutionGate>();
        let Ok(Some(_lease)) = gate.enter(epoch) else { return; };
        let Ok(_guard) = TOTO_SYNC_LOCK.lock() else {
            return;
        };
        match toto::mark_due_reminder(&app, &id, &expected) {
            Ok(Some(item)) => {
                if let Err(error) = queue_reminder_delivery(&app, &item.id, 0) {
                    log::warn!("Could not queue Toto reminder: {error}");
                }
            }
            Ok(None) => {
                // A clock change or concurrent edit may have invalidated the deadline.
                retry_toto_item(&app, &id);
            }
            Err(error) => {
                log::warn!("Could not process Toto reminder: {error}");
                retry_toto_item(&app, &id);
            }
        }
    })
}

#[tauri::command]
fn resolve_toto_reminder(
    app: AppHandle,
    id: String,
    expected: String,
    snooze: bool,
) -> Result<(), String> {
    let _guard = TOTO_SYNC_LOCK.lock().map_err(|_| "Toto 调度暂不可用。")?;
    if let Some(item) = toto::resolve_reminder(&app, &id, &expected, snooze)? {
        if let Err(error) = schedule_toto_item(&app, &item) {
            log::warn!("Could not schedule reminder after confirmation: {error}");
            retry_toto_item(&app, &id);
        }
    }
    Ok(())
}

fn sync_reminder_window(app: &AppHandle, id: &str, pending: bool) {
    let label = format!("toto-reminder-{id}");
    if let Some(window) = app.get_webview_window(&label) {
        if pending {
            let _ = window.emit("toto:reminder-changed", ());
        } else if let Err(error) = window.destroy() {
            log::warn!("Could not close obsolete reminder {id}: {error}");
        }
    }
}

fn watch_toto_items(app: &AppHandle) -> Result<(), String> {
    let Some(epoch) = app.state::<tool_execution::ToolExecutionGate>().epoch()? else { return Ok(()); };
    let path = toto::items_path(app)?;
    let metadata = file_io::metadata(&path).map_err(|error| error.to_string())?;
    let initial = toto::load_items(app)?;
    let state = Arc::new(Mutex::new((
        (metadata.modified().ok(), metadata.len()),
        initial,
    )));
    app.state::<TaskScheduler>().schedule_periodic(
        "toto-file-watch",
        app.clone(),
        Duration::from_secs(3),
        move |app| {
            let gate = app.state::<tool_execution::ToolExecutionGate>();
            let Ok(Some(_lease)) = gate.enter(epoch) else { return; };
            let Ok(_guard) = TOTO_SYNC_LOCK.lock() else {
                log::error!("ToTo 文件监控同步锁不可用");
                return;
            };
            let Ok(metadata) = file_io::metadata(&path) else {
                return;
            };
            let stamp: (Option<SystemTime>, u64) = (metadata.modified().ok(), metadata.len());
            let Ok(mut previous) = state.lock() else {
                log::error!("ToTo 文件监控状态锁不可用");
                return;
            };
            if previous.0 == stamp {
                return;
            }
            let items = match toto::load_items(app) {
                Ok(items) => items,
                Err(error) => { log::error!("ToTo 文件监控读取失败：{error}"); return; }
            };
            // Do not accept a snapshot if a writer changed the file during the read.
            let Ok(after) = file_io::metadata(&path) else {
                return;
            };
            if (after.modified().ok(), after.len()) != stamp {
                return;
            }
            for old in &previous.1 {
                if !items.iter().any(|item| item.id == old.id) {
                    if let Err(error) = app
                        .state::<DeadlineScheduler>()
                        .cancel("toto.item", &old.id) {
                        log::error!("取消 ToTo 提醒失败 ID={}：{error}", old.id);
                    }
                    sync_reminder_window(app, &old.id, false);
                }
            }
            for item in &items {
                if previous.1.iter().find(|old| old.id == item.id) != Some(item) {
                    if let Err(error) = schedule_toto_item(app, item) {
                        log::warn!("Could not synchronize Toto item {}: {error}", item.id);
                        retry_toto_item(app, &item.id);
                    }
                    sync_reminder_window(app, &item.id, item.reminder_status == "待确认");
                    if item.reminder_status == "待确认" {
                        if let Err(error) = queue_reminder_delivery(app, &item.id, 0) {
                            log::error!("恢复 ToTo 提醒失败 ID={}：{error}", item.id);
                        }
                    }
                }
            }
            *previous = (stamp, items);
            if let Err(error) = app.emit("toto:items-changed", ()) {
                log::error!("发送 ToTo 事项变更事件失败：{error}");
            }
        },
    )
}

fn schedule_daily_reviews(app: &AppHandle) -> Result<(), String> {
    let Some(epoch) = app.state::<tool_execution::ToolExecutionGate>().epoch()? else { return Ok(()); };
    let settings = toto::load_settings(app)?;
    let now = Local::now();
    let scheduler = app.state::<DeadlineScheduler>();
    for (key, id) in [
        ("daily_review_start_time", "start"),
        ("daily_review_end_time", "end"),
    ] {
        scheduler.cancel("toto.daily", id)?;
        let Some(time) = settings.get(key).filter(|time| !time.is_empty()) else {
            continue;
        };
        let time = NaiveTime::parse_from_str(time, "%H:%M").map_err(|error| error.to_string())?;
        let today = now.date_naive().and_time(time);
        // At startup the existing daily deduplication check handles today's missed events.
        let next = if today <= now.naive_local() {
            now.date_naive()
                .succ_opt()
                .ok_or("日期超出范围。")?
                .and_time(time)
        } else {
            today
        };
        let at = Local
            .from_local_datetime(&next)
            .earliest()
            .ok_or_else(|| format!("盘点时间无效：{next}"))?
            .with_timezone(&Utc);
        let app = app.clone();
        scheduler.schedule(at, "toto.daily", id, move |_| {
            let gate = app.state::<tool_execution::ToolExecutionGate>();
            let Ok(Some(_lease)) = gate.enter(epoch) else { return; };
            dispatch_daily_reviews(&app);
            if let Err(error) = schedule_daily_reviews(&app) {
                log::warn!("Could not schedule Toto daily reviews: {error}");
            }
        })?;
    }
    Ok(())
}

fn dispatch_daily_reviews(app: &AppHandle) {
    let Ok(_guard) = DAILY_REVIEW_LOCK.lock() else {
        return;
    };
    let result = toto::check_daily_reviews(app).and_then(|reviews| {
        for review in &reviews {
            let label = format!(
                "toto-daily-{}-{}",
                review.kind.replace('_', "-"),
                review.date
            );
            if app.get_webview_window(&label).is_none() {
                tauri::WebviewWindowBuilder::new(
                    app,
                    label,
                    tauri::WebviewUrl::App(
                        format!(
                            "/?window=toto-daily-review&kind={}&date={}",
                            review.kind, review.date
                        )
                        .into(),
                    ),
                )
                .title(if review.kind == "work_start" {
                    "开始盘点"
                } else {
                    "结束复盘"
                })
                .inner_size(600.0, 480.0)
                .center()
                .icon(toto_window_icon()?)
                .map_err(|error| error.to_string())?
                .build()
                .map_err(|error| error.to_string())?;
                log::info!("提醒展示 类型=ToTo盘点 名称={} 日期={}", review.kind, review.date);
                log::debug!("提醒展示 详情={review:?}");
            }
        }
        Ok(!reviews.is_empty())
    });
    if let Err(error) = &result {
        log::warn!("Could not deliver Toto daily review: {error}");
    }
    if !matches!(result, Ok(false)) {
        let Ok(Some(epoch)) = app.state::<tool_execution::ToolExecutionGate>().epoch() else { return; };
        let handle = app.clone();
        if let Err(error) = app.state::<DeadlineScheduler>().schedule(
            Utc::now() + chrono::Duration::seconds(30),
            "toto.daily",
            "delivery-retry",
            move |_| {
                let gate = handle.state::<tool_execution::ToolExecutionGate>();
                let Ok(Some(_lease)) = gate.enter(epoch) else { return; };
                dispatch_daily_reviews(&handle);
            },
        ) {
            log::warn!("Could not retry Toto daily review: {error}");
        }
    }
}

fn queue_daily_review_check(app: &AppHandle) -> Result<(), String> {
    let Some(epoch) = app.state::<tool_execution::ToolExecutionGate>().epoch()? else { return Ok(()); };
    let handle = app.clone();
    app.state::<DeadlineScheduler>()
        .schedule(Utc::now(), "toto.daily", "check", move |_| {
            let gate = handle.state::<tool_execution::ToolExecutionGate>();
            let Ok(Some(_lease)) = gate.enter(epoch) else { return; };
            dispatch_daily_reviews(&handle);
        })
}

fn start_toto_background(app: &AppHandle, strict: bool) -> Result<(), String> {
    app.state::<tool_execution::ToolExecutionGate>().enable()?;
    toto::load_items(app)?;
    toto::reconcile_active_history(app)?;
    toto::archive_history(app)?;
    for item in toto::load_items(app)? {
        if let Err(error) = schedule_toto_item(app, &item) {
            if strict { return Err(error); }
            log::warn!("Could not schedule Toto item {}: {error}", item.id);
        }
        if item.reminder_status == "待确认" {
            if let Err(error) = queue_reminder_delivery(app, &item.id, 0) {
                if strict { return Err(error); }
                log::warn!("Could not restore Toto reminder {}: {error}", item.id);
            }
        }
    }
    watch_toto_items(app)?;
    if let Err(error) = schedule_daily_reviews(app) {
        if strict { return Err(error); }
        log::warn!("Could not schedule Toto daily reviews: {error}");
    }
    if let Err(error) = queue_daily_review_check(app) {
        if strict { return Err(error); }
        log::warn!("Could not check missed Toto daily reviews: {error}");
    }
    Ok(())
}

fn stop_toto_background(app: &AppHandle) -> Result<(), String> {
    app.state::<tool_execution::ToolExecutionGate>().disable()?;
    app.state::<TaskScheduler>().cancel("toto-file-watch")?;
    for namespace in ["toto.item", "toto.retry", "toto.delivery", "toto.daily"] {
        app.state::<DeadlineScheduler>().cancel_namespace(namespace)?;
    }
    Ok(())
}

fn tool_window_labels(app: &AppHandle, id: &str) -> Vec<String> {
    let primary = format!("tool-{id}");
    let tool = tool_registry::get(id);
    let mut labels: Vec<_> = app.webview_windows().keys()
        .filter(|label| label.as_str() == primary || tool.is_some_and(|tool| (tool.owns_extra_window)(label)))
        .cloned().collect();
    labels.sort();
    labels
}

struct CloseWindowState {
    visible: bool,
    minimized: bool,
    focused: bool,
}

fn capture_close_window_state(app: &AppHandle, label: &str) -> Result<CloseWindowState, String> {
    let window = app.get_webview_window(label).ok_or_else(|| format!("窗口不存在：{label}"))?;
    Ok(CloseWindowState {
        visible: window.is_visible().map_err(|error| error.to_string())?,
        minimized: window.is_minimized().map_err(|error| error.to_string())?,
        focused: window.is_focused().map_err(|error| error.to_string())?,
    })
}

fn restore_close_window_state(app: &AppHandle, label: &str, state: &CloseWindowState) -> Result<(), String> {
    let window = app.get_webview_window(label).ok_or_else(|| format!("窗口已不存在：{label}"))?;
    if !state.visible {
        return window.hide().map_err(|error| error.to_string());
    }
    window.show().map_err(|error| error.to_string())?;
    if state.minimized {
        window.minimize().map_err(|error| error.to_string())?;
    } else {
        window.unminimize().map_err(|error| error.to_string())?;
        if state.focused {
            window.set_focus().map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

fn change_tool_enabled(app: &AppHandle, id: &str, enabled: bool) -> Result<AppSettings, String> {
    let tool = tool_registry::get(id).ok_or("未知工具。")?;
    let checks = app.state::<tool_close::ToolCloseChecks>();
    if !checks.begin_exit() { return Err("另一个关闭或停用操作正在进行。".into()); }
    let _ = app.emit("app:exit-check-started", ());
    let result = (|| {
        let _settings_guard = SETTINGS_TRANSACTION_LOCK.try_lock().map_err(|_| "设置正在更新，请稍后重试。")?;
        let mut previous = load_app_settings(app.clone())?;
        if previous.tool_enabled.get(id).copied().unwrap_or(true) == enabled { return Ok(previous); }
        if enabled {
            tool.prepare(app)?;
            previous = load_app_settings(app.clone())?;
        }
        let labels = tool_window_labels(app, id);
        let mut window_states = HashMap::new();
        if !enabled {
            for label in &labels {
                window_states.insert(label.clone(), capture_close_window_state(app, label)?);
            }
            for label in &labels {
                if !checks.check_window(app, label, "disable")? {
                    return Err("工具关闭已取消，请处理未保存的内容后重试。".into());
                }
            }
            if tool_window_labels(app, id) != labels {
                return Err("工具窗口在关闭检查期间发生变化，请重试。".into());
            }
        }
        let mut next = previous.clone();
        next.tool_enabled.insert(id.into(), enabled);
        let shortcuts = app.state::<LauncherShortcutStatus>();
        if !enabled && let Some(stop) = tool.stop {
            if let Err(error) = stop(app) {
                return match tool.start_checked(app, false) {
                    Err(rollback) => Err(format!("{error}；恢复工具失败：{rollback}")),
                    Ok(()) => Err(error),
                };
            }
            if tool_window_labels(app, id) != labels {
                tool.start_checked(app, false)?;
                return Err("工具窗口在停止后台任务期间发生变化，请重试。".into());
            }
        }
        let apply = (|| {
            sync_tool_shortcuts(app, &shortcuts, active_tool_shortcuts(&next.tool_global_shortcuts, &next.tool_enabled))?;
            AppSettings::save(app, &next)?;
            if enabled && tool.start.is_some() { tool.start_checked(app, true)?; }
            if !enabled {
                tool_close::destroy_in_order(
                    &labels,
                    |label| {
                        let window = app.get_webview_window(label).ok_or_else(|| "窗口已不存在。".to_string())?;
                        window.destroy().map_err(|error| error.to_string())
                    },
                    |label| {
                        let state = window_states.get(label).ok_or("未记录窗口状态。")?;
                        restore_close_window_state(app, label, state)
                    },
                )?;
            }
            Ok(())
        })();
        if let Err(error) = apply {
            let mut failures = Vec::new();
            if enabled && let Some(stop) = tool.stop && let Err(reason) = stop(app) { failures.push(reason); }
            if enabled && let Err(reason) = tool.idle() { failures.push(reason); }
            if let Err(reason) = AppSettings::save(app, &previous) { failures.push(reason); }
            if let Err(reason) = sync_tool_shortcuts(app, &shortcuts, active_tool_shortcuts(&previous.tool_global_shortcuts, &previous.tool_enabled)) { failures.push(reason); }
            if !enabled && tool.start.is_some() && let Err(reason) = tool.start_checked(app, false) { failures.push(reason); }
            return if failures.is_empty() { Err(error) } else {
                Err(format!("{error}；回滚失败：{}", failures.join("；")))
            };
        }
        if !enabled || (tool.start.is_none() && labels.is_empty()) {
            tool.idle()?;
        }
        log::info!("设置变更 项=toolEnabled.{id} 原值={} 新值={enabled}", !enabled);
        let _ = app.emit("app:settings-changed", next.clone());
        Ok(next)
    })();
    let _ = app.emit("app:exit-check-cancelled", ());
    checks.end_exit();
    result
}

#[tauri::command]
async fn set_tool_enabled(app: AppHandle, id: String, enabled: bool) -> Result<AppSettings, String> {
    tauri::async_runtime::spawn_blocking(move || change_tool_enabled(&app, &id, enabled))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
fn load_toto_daily_review(
    app: AppHandle,
    date: String,
    kind: String,
) -> Result<toto::TotoDailyReview, String> {
    let _guard = DAILY_REVIEW_LOCK.lock().map_err(|_| "盘点状态不可用。")?;
    let review = toto::daily_review_snapshot(&app, &date, &kind)?;
    toto::acknowledge_daily_review(&app, &date, &kind)?;
    Ok(review)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TimeContextPayload {
    now: String,
    time_zone: String,
    locale: String,
}

#[tauri::command]
fn get_time_context() -> Result<TimeContextPayload, String> {
    let time_zone =
        iana_time_zone::get_timezone().map_err(|error| format!("无法读取系统时区：{error}"))?;
    Ok(TimeContextPayload {
        now: Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
        time_zone,
        locale: "zh-CN".into(),
    })
}

impl Default for WindowPositionStore {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(HashMap::new())))
    }
}

#[tauri::command]
fn load_app_settings(app: AppHandle) -> Result<AppSettings, String> {
    let mut settings = AppSettings::load(&app)?;
    let json_settings = settings::load_json_tool_settings(&app)?;
    if let Some(global_shortcut) = json_settings
        .get("globalShortcut")
        .and_then(serde_json::Value::as_str)
    {
        settings
            .tool_global_shortcuts
            .insert("json".into(), global_shortcut.into());
    }
    settings.tool_settings.insert("json".into(), json_settings);
    if let Ok(toto_settings) = toto::load_settings(&app) {
        if let Some(hotkey) = toto_settings.get("hotkey") {
            settings
                .tool_global_shortcuts
                .insert("toto".into(), hotkey.clone());
        }
    }
    Ok(settings)
}

#[tauri::command]
fn load_settings_page_settings(app: AppHandle) -> Result<AppSettings, String> {
    let mut settings = AppSettings::read_for_refresh(&app)?;
    let json = settings::read_json_tool_settings_for_settings(&app)?;
    if let Some(shortcut) = json.get("globalShortcut").and_then(serde_json::Value::as_str) {
        settings.tool_global_shortcuts.insert("json".into(), shortcut.into());
    }
    settings.tool_settings.insert("json".into(), json);
    let toto = toto::load_settings_for_settings(&app)?;
    if let Some(hotkey) = toto.get("hotkey") {
        settings.tool_global_shortcuts.insert("toto".into(), hotkey.clone());
    }
    Ok(settings)
}

#[tauri::command]
fn save_app_settings(
    app: AppHandle,
    status: State<'_, LauncherShortcutStatus>,
    mut settings: AppSettings,
) -> Result<(), String> {
    let _settings_guard = SETTINGS_TRANSACTION_LOCK.try_lock().map_err(|_| "设置正在更新，请稍后重试。")?;
    let previous = load_settings_page_settings(app.clone())?;
    // Lifecycle changes must go through set_tool_enabled, never a stale settings form.
    settings.tool_enabled = previous.tool_enabled.clone();
    let previous_registered = status
        .launcher
        .lock()
        .map_err(|_| "快捷键状态不可用。".to_string())?
        .clone();
    let previous_tools = status
        .tools
        .lock()
        .map_err(|_| "快捷键状态不可用。".to_string())?
        .clone();
    let next_tools = active_tool_shortcuts(&settings.tool_global_shortcuts, &settings.tool_enabled);
    let next_launcher = normalize_shortcut(&settings.leader_shortcut);
    let shortcut_changed = normalize_shortcut(&previous.leader_shortcut) != next_launcher;
    let should_register = shortcut_changed || previous_registered.is_none();

    if should_register {
        if let Some(shortcut) = &previous_registered {
            let _ = app.global_shortcut().unregister(shortcut.as_str());
        }
        if let Err(error) = app.global_shortcut().register(next_launcher.as_str()) {
            if let Some(shortcut) = &previous_registered {
                let _ = app.global_shortcut().register(shortcut.as_str());
            }
            return Err(format!("快捷键无法注册：{error}"));
        }
        *status
            .launcher
            .lock()
            .map_err(|_| "快捷键状态不可用。".to_string())? = Some(next_launcher.clone());
    }

    if let Err(error) = sync_tool_shortcuts(&app, &status, next_tools) {
        if should_register {
            let _ = app.global_shortcut().unregister(next_launcher.as_str());
            if let Some(shortcut) = &previous_registered {
                let _ = app.global_shortcut().register(shortcut.as_str());
            }
            if let Ok(mut registered) = status.launcher.lock() {
                *registered = previous_registered;
            }
        }
        return Err(error);
    }

    let save_result = AppSettings::save(&app, &settings).and_then(|()| {
        settings.tool_settings.get("json").map_or(Ok(()), |json_settings| {
            settings::save_json_tool_settings(&app, json_settings)
        })
    });
    if let Err(error) = save_result {
        if let Err(rollback) = AppSettings::save(&app, &previous) {
            log::error!("应用设置回滚失败：{rollback}");
        }
        if let Err(rollback) = sync_tool_shortcuts(&app, &status, previous_tools) {
            log::error!("工具快捷键回滚失败：{rollback}");
        }
        if should_register {
            if let Err(rollback) = app.global_shortcut().unregister(next_launcher.as_str()) {
                log::error!("注销新启动器快捷键失败：{rollback}");
            }
            if let Some(shortcut) = &previous_registered {
                if let Err(rollback) = app.global_shortcut().register(shortcut.as_str()) {
                    log::error!("恢复启动器快捷键失败：{rollback}");
                }
            }
            *status
                .launcher
                .lock()
                .map_err(|_| "快捷键状态不可用。".to_string())? = previous_registered;
        }
        return Err(error);
    }
    let saved = load_app_settings(app.clone())?;
    logging::set_debug(saved.debug_logging);
    logging::settings_changes("", &serde_json::to_value(&previous).unwrap_or_default(),
        &serde_json::to_value(&saved).unwrap_or_default());
    let _ = app.emit("app:settings-changed", saved);
    Ok(())
}

#[tauri::command]
fn schedule_demo_task(
    app: AppHandle,
    scheduler: State<'_, TaskScheduler>,
    delay_ms: u64,
) -> Result<String, String> {
    scheduler.schedule_demo(app, delay_ms)
}

#[tauri::command]
fn cancel_scheduled_task(
    scheduler: State<'_, TaskScheduler>,
    task_id: String,
) -> Result<bool, String> {
    scheduler.cancel(&task_id)
}

fn active_tool_shortcuts(shortcuts: &BTreeMap<String, String>, enabled: &BTreeMap<String, bool>) -> BTreeMap<String, String> {
    shortcuts
        .iter()
        .filter(|(tool, shortcut)| {
            enabled.get(*tool).copied().unwrap_or(true)
                && !shortcut.trim().is_empty() && !shortcut.eq_ignore_ascii_case("None")
        })
        .map(|(tool, shortcut)| (tool.clone(), normalize_shortcut(shortcut)))
        .collect()
}

fn normalize_shortcut(shortcut: &str) -> String {
    shortcut
        .split('+')
        .map(|part| {
            let part = part.trim();
            if part.eq_ignore_ascii_case("win") {
                "Super"
            } else {
                part
            }
        })
        .collect::<Vec<_>>()
        .join("+")
}

fn shortcuts_match(left: &str, right: &str) -> bool {
    match (
        normalize_shortcut(left).parse::<Shortcut>(),
        normalize_shortcut(right).parse::<Shortcut>(),
    ) {
        (Ok(left), Ok(right)) => left == right,
        _ => false,
    }
}

fn should_return_to_launcher_on_close(label: &str, preference: bool) -> bool {
    preference
        && !label.starts_with("toto-reminder-")
        && !matches!(label, "settings" | "toto-history" | "toto-reminder")
}

fn sync_tool_shortcuts(
    app: &AppHandle,
    status: &LauncherShortcutStatus,
    next: BTreeMap<String, String>,
) -> Result<(), String> {
    let previous = status
        .tools
        .lock()
        .map_err(|_| "快捷键状态不可用。".to_string())?
        .clone();
    let changed: Vec<_> = previous
        .iter()
        .filter(|(tool, shortcut)| next.get(*tool) != Some(*shortcut))
        .map(|(tool, shortcut)| (tool.clone(), shortcut.clone()))
        .collect();
    let mut changed_registered: Vec<String> = Vec::new();

    for (_, shortcut) in &changed {
        let _ = app.global_shortcut().unregister(shortcut.as_str());
    }
    for (tool, shortcut) in &next {
        if previous.get(tool) == Some(shortcut) {
            continue;
        }
        if let Err(error) = app.global_shortcut().register(shortcut.as_str()) {
            for registered in &changed_registered {
                let _ = app.global_shortcut().unregister(registered.as_str());
            }
            for (_, old_shortcut) in &changed {
                let _ = app.global_shortcut().register(old_shortcut.as_str());
            }
            return Err(format!("工具快捷键无法注册：{error}"));
        }
        changed_registered.push(shortcut.clone());
    }

    *status
        .tools
        .lock()
        .map_err(|_| "快捷键状态不可用。".to_string())? = next;
    Ok(())
}

#[tauri::command]
fn hide_main_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main") {
        window.destroy().map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn show_main_window(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || ensure_main_window(&app, None))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
fn get_window_position(
    state: State<'_, WindowPositionStore>,
    label: String,
) -> Result<Option<WindowPosition>, String> {
    state
        .0
        .lock()
        .map(|positions| positions.get(&label).copied())
        .map_err(|_| "窗口位置状态不可用。".into())
}

#[tauri::command]
fn remember_window_position(
    state: State<'_, WindowPositionStore>,
    label: String,
    x: f64,
    y: f64,
) -> Result<(), String> {
    let mut positions = state
        .0
        .lock()
        .map_err(|_| "窗口位置状态不可用。".to_string())?;
    let entry = positions.entry(label).or_insert(WindowPosition {
        x,
        y,
        width: None,
        height: None,
        maximized: false,
    });
    entry.x = x;
    entry.y = y;
    Ok(())
}

#[tauri::command]
fn open_settings_window_command(app: AppHandle) -> Result<(), String> {
    request_settings_window(&app)
}

#[tauri::command]
fn navigate_settings_window(app: AppHandle, section: String) -> Result<(), String> {
    app.emit_to("settings", "app:navigate-settings", section)
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn close_window_command(app: AppHandle, label: String) -> Result<(), String> {
    validate_closable_window_label(&label)?;
    let window = app
        .get_webview_window(&label)
        .ok_or_else(|| format!("窗口不存在：{label}"))?;
    if let Some(store) = app.try_state::<WindowPositionStore>() {
        if let (Ok(position), Ok(size), Ok(scale), Ok(maximized), Ok(mut positions)) = (
            window.outer_position(),
            window.inner_size(),
            window.scale_factor(),
            window.is_maximized(),
            store.0.lock(),
        ) {
            let entry = positions.entry(label.clone()).or_insert(WindowPosition {
                x: position.x as f64 / scale,
                y: position.y as f64 / scale,
                width: None,
                height: None,
                maximized: false,
            });
            if !maximized {
                entry.x = position.x as f64 / scale;
                entry.y = position.y as f64 / scale;
                entry.width = Some(size.width as f64 / scale);
                entry.height = Some(size.height as f64 / scale);
            }
            entry.maximized = maximized;
        }
    }
    let return_to_launcher = if matches!(
        label.as_str(),
        "settings" | "toto-history" | "toto-reminder"
    ) {
        false
    } else {
        let preferred = AppSettings::load(&app)
            .map(|settings| settings.return_to_launcher_on_tool_close)
            .unwrap_or_else(|error| {
                log::warn!(
                    "Could not read the launcher return preference while closing {label}: {error}"
                );
                false
            });
        should_return_to_launcher_on_close(&label, preferred)
    };
    let result = if label == "settings" {
        let _ = app.emit_to("main", "app:settings-closed", ());
        window.destroy().map_err(|error| error.to_string())
    } else {
        window.destroy().map_err(|error| error.to_string())
    };
    result?;
    if let Some(id) = label.strip_prefix("tool-") {
        if let Some(tool) = tool_registry::get(id) { tool.idle()?; }
    }
    if return_to_launcher {
        show_main(&app);
    }
    Ok(())
}

#[tauri::command]
fn load_toto_items(app: AppHandle) -> Result<Vec<TotoItem>, String> {
    let result = toto::load_items(&app);
    log::debug!("查询 ToTo事项 参数=无 结果={result:?}");
    result
}

#[tauri::command]
fn load_toto_history(app: AppHandle) -> Result<Vec<TotoHistoryItem>, String> {
    let result = toto::load_history(&app);
    log::debug!("查询 ToTo历史 参数=无 结果={result:?}");
    result
}

#[tauri::command]
async fn load_toto_calendar(app: AppHandle, year: i32) -> Result<Vec<TotoHoliday>, String> {
    toto::ensure_calendar(&app, year).await
}

#[tauri::command]
fn save_toto_calendar(app: AppHandle, year: i32, days: Vec<TotoHoliday>) -> Result<(), String> {
    toto::save_calendar(&app, year, days)
}

#[tauri::command]
async fn download_toto_calendar(app: AppHandle, year: i32) -> Result<Vec<TotoHoliday>, String> {
    toto::download_calendar(&app, year).await
}

#[tauri::command]
fn add_toto_item(
    app: AppHandle,
    content: String,
    planned_at: Option<String>,
    notes: String,
) -> Result<TotoItem, String> {
    let _guard = TOTO_SYNC_LOCK.lock().map_err(|_| "Toto 调度暂不可用。")?;
    let item = toto::add_item(&app, content, planned_at, notes)?;
    log::info!("ToTo 新增 ID={} 编号={}", item.id, item.created_order);
    log::debug!("ToTo 新增 详情={item:?}");
    schedule_toto_item(&app, &item)?;
    Ok(item)
}

#[tauri::command]
fn add_toto_quick_item(app: AppHandle, input: String) -> Result<TotoItem, String> {
    let _guard = TOTO_SYNC_LOCK.lock().map_err(|_| "Toto 调度暂不可用。")?;
    let item = toto::add_quick_item_command(&app, &input)?;
    log::info!("ToTo 新增 ID={} 编号={}", item.id, item.created_order);
    log::debug!("ToTo 快速新增 输入={input:?} 详情={item:?}");
    schedule_toto_item(&app, &item)?;
    Ok(item)
}

#[tauri::command]
fn preview_toto_quick_item(
    app: AppHandle,
    input: String,
) -> Result<toto::TotoQuickPreview, String> {
    let result = toto::preview_quick_item(&app, &input);
    log::debug!("查询 ToTo快速预览 输入={input:?} 结果={result:?}");
    result
}

#[tauri::command]
fn update_toto_item(
    app: AppHandle,
    id: String,
    content: String,
    planned_at: Option<String>,
    notes: String,
) -> Result<TotoItem, String> {
    let _guard = TOTO_SYNC_LOCK.lock().map_err(|_| "Toto 调度暂不可用。")?;
    if log::log_enabled!(log::Level::Debug) {
        log::debug!("ToTo 编辑前 ID={id} 数据={:?}", toto::load_items(&app).map(|items| items.into_iter().find(|item| item.id == id)));
    }
    let item = toto::update_item(&app, &id, content, planned_at, notes)?;
    log::info!("ToTo 编辑 ID={} 编号={}", item.id, item.created_order);
    log::debug!("ToTo 编辑 详情={item:?}");
    schedule_toto_item(&app, &item)?;
    sync_reminder_window(&app, &id, item.reminder_status == "待确认");
    Ok(item)
}

#[tauri::command]
fn update_toto_item_full(
    app: AppHandle,
    id: String,
    content: String,
    planned_at: Option<String>,
    reminder_at: Option<String>,
    notes: String,
) -> Result<TotoItem, String> {
    let _guard = TOTO_SYNC_LOCK.lock().map_err(|_| "Toto 调度暂不可用。")?;
    if log::log_enabled!(log::Level::Debug) {
        log::debug!("ToTo 编辑前 ID={id} 数据={:?}", toto::load_items(&app).map(|items| items.into_iter().find(|item| item.id == id)));
    }
    let item = toto::update_item_full(&app, &id, content, planned_at, reminder_at, notes)?;
    log::info!("ToTo 编辑 ID={} 编号={}", item.id, item.created_order);
    log::debug!("ToTo 编辑 详情={item:?}");
    schedule_toto_item(&app, &item)?;
    sync_reminder_window(&app, &id, item.reminder_status == "待确认");
    Ok(item)
}

#[tauri::command]
fn finish_toto_item(app: AppHandle, id: String, completed: bool) -> Result<(), String> {
    let _guard = TOTO_SYNC_LOCK.lock().map_err(|_| "Toto 调度暂不可用。")?;
    toto::finish_item(&app, &id, completed)?;
    log::info!("ToTo 结束 ID={id} 完成={completed}");
    app.state::<DeadlineScheduler>().cancel("toto.item", &id)?;
    sync_reminder_window(&app, &id, false);
    Ok(())
}

#[tauri::command]
fn finish_toto_item_with_note(
    app: AppHandle,
    id: String,
    completed: bool,
    note: String,
) -> Result<(), String> {
    let _guard = TOTO_SYNC_LOCK.lock().map_err(|_| "Toto 调度暂不可用。")?;
    log::debug!("ToTo 结束 ID={id} 完成={completed} 备注={note:?}");
    toto::finish_item_with_note(&app, &id, completed, Some(note))?;
    log::info!("ToTo 结束 ID={id} 完成={completed}");
    app.state::<DeadlineScheduler>().cancel("toto.item", &id)?;
    sync_reminder_window(&app, &id, false);
    Ok(())
}

#[tauri::command]
fn load_toto_default_remind_minutes(app: AppHandle) -> Result<i64, String> {
    toto::load_default_remind_minutes(&app)
}

#[tauri::command]
fn save_toto_default_remind_minutes(app: AppHandle, minutes: i64) -> Result<(), String> {
    let _guard = DAILY_REVIEW_LOCK
        .lock()
        .map_err(|_| "Toto 配置暂不可用。")?;
    let previous = toto::load_default_remind_minutes(&app)?;
    toto::save_default_remind_minutes(&app, minutes)?;
    if previous != minutes {
        log::info!("设置变更 项=toto.default_remind_minutes 原值={previous} 新值={minutes}");
    }
    let _ = app.emit("toto:settings-changed", toto::load_settings(&app)?);
    Ok(())
}

#[tauri::command]
fn load_toto_settings(app: AppHandle) -> Result<BTreeMap<String, String>, String> {
    toto::load_settings(&app)
}

fn validate_closable_window_label(label: &str) -> Result<(), String> {
    if label == "main" {
        return Err("不能通过工具窗口关闭命令关闭主窗口。".into());
    }
    Ok(())
}

#[tauri::command]
fn load_toto_settings_for_settings(app: AppHandle) -> Result<BTreeMap<String, String>, String> {
    toto::load_settings_for_settings(&app)
}

#[tauri::command]
fn save_toto_settings(app: AppHandle, settings: BTreeMap<String, String>) -> Result<(), String> {
    let previous = toto::load_settings(&app)?;
    {
        let _guard = DAILY_REVIEW_LOCK
            .lock()
            .map_err(|_| "Toto 配置暂不可用。")?;
        toto::save_settings(&app, settings)?;
    }
    schedule_daily_reviews(&app)?;
    queue_daily_review_check(&app)?;
    let saved = toto::load_settings(&app)?;
    logging::settings_changes("toto", &serde_json::to_value(previous).unwrap_or_default(),
        &serde_json::to_value(&saved).unwrap_or_default());
    let _ = app.emit("toto:settings-changed", saved);
    let _ = app.emit("app:settings-changed", load_app_settings(app.clone())?);
    Ok(())
}

#[tauri::command]
fn list_json_documents(app: AppHandle) -> Result<Vec<json_documents::JsonDocument>, String> {
    let _guard = json_documents::transaction()?;
    let result = json_documents::list(&app);
    log::debug!("查询 JSON文档列表 结果={result:?}");
    result
}

#[tauri::command]
fn prepare_tool_window(app: AppHandle, id: String) -> Result<bool, String> {
    let tool = tool_registry::get(&id).ok_or("未知工具。")?;
    let settings = AppSettings::load(&app)?;
    if !settings.tool_enabled.get(&id).copied().unwrap_or(true) {
        return Err("工具已停用。".into());
    }
    tool.prepare(&app)
}

#[tauri::command]
fn refresh_json_documents(app: AppHandle) -> Result<Vec<json_documents::JsonDocument>, String> {
    json_documents::refresh(&app)
}

#[tauri::command]
fn open_json_document(
    app: AppHandle,
    id: String,
) -> Result<json_documents::JsonDocumentSnapshot, String> {
    let _guard = json_documents::transaction()?;
    let result = json_documents::open(&app, &id);
    log::debug!("查询 JSON文档 ID={id} 结果={result:?}");
    result
}

#[tauri::command]
fn create_json_document(app: AppHandle) -> Result<json_documents::JsonDocumentSnapshot, String> {
    let _guard = json_documents::transaction()?;
    let result = json_documents::create(&app)?;
    log::info!("JSON 新增 ID={} 名称={}", result.document.id, result.document.file_name);
    log::debug!("JSON 新增 详情={result:?}");
    Ok(result)
}

#[tauri::command]
fn save_json_document(
    app: AppHandle,
    id: String,
    content: String,
    expected_revision: String,
) -> Result<String, String> {
    let _guard = json_documents::transaction()?;
    log::debug!("JSON 保存 ID={id} 版本={expected_revision:?} 内容={content:?}");
    let result = json_documents::save(&app, &id, &content, &expected_revision)?;
    log::info!("JSON 保存 ID={id}");
    Ok(result)
}

#[tauri::command]
fn overwrite_json_document(app: AppHandle, id: String, content: String) -> Result<String, String> {
    let _guard = json_documents::transaction()?;
    log::debug!("JSON 覆盖 ID={id} 内容={content:?}");
    let result = json_documents::overwrite(&app, &id, &content)?;
    log::info!("JSON 覆盖 ID={id}");
    Ok(result)
}

#[tauri::command]
fn rename_json_document(
    app: AppHandle,
    id: String,
    name: String,
) -> Result<json_documents::JsonDocument, String> {
    let _guard = json_documents::transaction()?;
    let result = json_documents::rename(&app, &id, &name)?;
    log::info!("JSON 重命名 ID={id} 名称={name}");
    log::debug!("JSON 重命名 结果={result:?}");
    Ok(result)
}

#[tauri::command]
fn delete_json_document(app: AppHandle, id: String) -> Result<(), String> {
    let _guard = json_documents::transaction()?;
    if log::log_enabled!(log::Level::Debug) {
        log::debug!("JSON 删除前 ID={id} 内容={:?}", json_documents::open(&app, &id));
    }
    let document = json_documents::list(&app)?.into_iter().find(|item| item.id == id);
    json_documents::delete(&app, &id)?;
    log::info!("JSON 删除 ID={id} 名称={}", document.as_ref().map(|item| item.file_name.as_str()).unwrap_or(""));
    log::debug!("JSON 删除 详情={document:?}");
    Ok(())
}

#[tauri::command]
fn reorder_json_document(
    app: AppHandle,
    id: String,
    order: usize,
) -> Result<Vec<json_documents::JsonDocument>, String> {
    let _guard = json_documents::transaction()?;
    let result = json_documents::reorder(&app, &id, order)?;
    log::info!("JSON 调整顺序 ID={id} 顺序={order}");
    log::debug!("JSON 调整顺序 ID={id} 顺序={order} 结果={result:?}");
    Ok(result)
}

#[tauri::command]
fn import_json_documents(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<Vec<json_documents::JsonDocument>, String> {
    let _guard = json_documents::transaction()?;
    let previous: std::collections::HashSet<_> = json_documents::list(&app)?.into_iter().map(|item| item.id).collect();
    log::debug!("JSON 导入 路径={paths:?}");
    let result = json_documents::import(&app, paths)?;
    for document in result.iter().filter(|item| !previous.contains(&item.id)) {
        log::info!("JSON 导入 ID={} 名称={}", document.id, document.file_name);
    }
    log::debug!("JSON 导入 结果={result:?}");
    Ok(result)
}

#[tauri::command]
fn copy_json_document_file(app: AppHandle, id: String) -> Result<String, String> {
    let _guard = json_documents::transaction()?;
    json_documents::copy_file_to_clipboard(&app, &id)
}

fn show_main(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(error) = ensure_main_window(&app, None) {
            log::error!("无法打开主界面：{error}");
        }
    });
}

fn ensure_main_window(app: &AppHandle, tool: Option<&str>) -> Result<(), String> {
    let _guard = MAIN_WINDOW_LOCK.lock().map_err(|_| "主界面状态不可用。")?;
    if let Some(tool) = tool {
        PENDING_TOOL_LAUNCHES.lock().map_err(|_| "工具启动队列不可用。")?.push_back(tool.to_owned());
    }
    if let Some(window) = app.get_webview_window("main") {
        if let Some(position_store) = app.try_state::<WindowPositionStore>() {
            if let Ok(positions) = position_store.0.lock() {
                if let Some(position) = positions.get("main") {
                    let _ = window.set_position(Position::Logical(LogicalPosition::new(
                        position.x, position.y,
                    )));
                }
            }
        }
        window.show().map_err(|error| error.to_string())?;
        window.unminimize().map_err(|error| error.to_string())?;
        window.set_focus().map_err(|error| error.to_string())?;
        if let Some(tool) = tool {
            log::debug!("工具启动已排队：{tool}");
            app.emit_to("main", "app:pending-tool-launch", ()).map_err(|error| error.to_string())?;
        }
    } else {
        let mut builder = tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::App("/".into()))
            .title("JuJu").inner_size(750.0, 464.0).min_inner_size(750.0, 320.0)
            .decorations(false).resizable(false);
        let position = app.try_state::<WindowPositionStore>()
            .and_then(|store| store.0.lock().ok().and_then(|positions| positions.get("main").copied()));
        if let Some(position) = position { builder = builder.position(position.x, position.y); }
        else { builder = builder.center(); }
        builder.build().map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn take_pending_tool_launch(window: tauri::WebviewWindow) -> Result<Option<String>, String> {
    if window.label() != "main" { return Err("无权读取启动队列。".into()); }
    Ok(PENDING_TOOL_LAUNCHES.lock().map_err(|_| "工具启动队列不可用。")?.pop_front())
}

fn request_settings_window(app: &AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("settings") {
        window.show().map_err(|error| error.to_string())?;
        return window.set_focus().map_err(|error| error.to_string());
    }
    tauri::WebviewWindowBuilder::new(app, "settings", tauri::WebviewUrl::App("/?window=settings".into()))
        .title("JuJu 设置").inner_size(860.0, 590.0).min_inner_size(670.0, 470.0)
        .decorations(false).center().build().map_err(|error| error.to_string())?;
    Ok(())
}

fn toggle_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_visible().unwrap_or(false) {
            let _ = window.destroy();
        } else {
            show_main(app);
        }
    } else {
        show_main(app);
    }
}

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let mut builder = TrayIconBuilder::new()
        .show_menu_on_left_click(false)
        .tooltip("JuJu");

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Right,
                button_state: MouseButtonState::Up,
                position,
                ..
            } = event {
                let app = tray.app_handle().clone();
                std::thread::spawn(move || {
                    if let Err(error) = show_tray_menu(&app, position) {
                        log::error!("无法打开托盘菜单：{error}");
                    }
                });
                return;
            }
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if app
                    .get_webview_window("main")
                    .and_then(|window| window.is_visible().ok())
                    .unwrap_or(false)
                {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.destroy();
                    }
                } else {
                    show_main(app);
                }
            }
        })
        .build(app)?;
    Ok(())
}

#[tauri::command]
fn open_data_directory(app: AppHandle, path: String) -> Result<(), String> {
    let directory = std::path::Path::new(&path);
    let settings = AppSettings::load(&app)?;
    let root = std::path::Path::new(&settings.data_root);
    let json = root.join("tools").join("json");
    let toto = root.join("tools").join("toto");
    let pending = settings
        .pending_data_root
        .as_deref()
        .map(std::path::Path::new);
    let is_tool = directory == json || directory == toto;
    if !directory.is_absolute() || !(directory == root || Some(directory) == pending || is_tool) {
        return Err("无法打开指定的目录。".into());
    }
    if is_tool {
        file_io::create_dir_all(directory).map_err(|error| format!("无法创建目录：{error}"))?;
    }
    if !file_io::is_dir(&directory) {
        return Err("目录不存在或无法访问。".into());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer.exe")
            .arg(directory)
            .spawn()
            .map_err(|error| format!("无法打开目录：{error}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("当前系统不支持打开目录。".into())
    }
}

fn active_tool_window_labels(app: &AppHandle) -> Vec<String> {
    let mut labels: Vec<_> = app.webview_windows().keys()
        .filter(|label| !matches!(label.as_str(), "main" | "settings" | "tray-menu"))
        .cloned().collect();
    labels.sort();
    labels
}

fn tray_menu_position(x: f64, y: f64, area: &tauri::PhysicalRect<i32, u32>, scale: f64) -> PhysicalPosition<i32> {
    let width = (160.0 * scale).round() as i32;
    let height = (116.0 * scale).round() as i32;
    let left = area.position.x;
    let top = area.position.y;
    let right = left.saturating_add(area.size.width as i32);
    let bottom = top.saturating_add(area.size.height as i32);
    PhysicalPosition::new(
        (x as i32 - width).clamp(left, (right - width).max(left)),
        (y as i32 - height).clamp(top, (bottom - height).max(top)),
    )
}

#[derive(Default)]
struct TrayMenuFocus {
    activated: bool,
    focused: bool,
    generation: u64,
}

impl TrayMenuFocus {
    fn observe(&mut self, focused: bool) -> Option<u64> {
        self.generation = self.generation.wrapping_add(1);
        self.focused = focused;
        if focused {
            self.activated = true;
            None
        } else if self.activated {
            Some(self.generation)
        } else {
            None
        }
    }

    fn should_dismiss(&self, generation: u64) -> bool {
        self.activated && !self.focused && self.generation == generation
    }
}

fn show_tray_menu(app: &AppHandle, position: PhysicalPosition<f64>) -> Result<(), String> {
    let _guard = TRAY_MENU_LOCK.lock().map_err(|_| "托盘菜单状态不可用。")?;
    let window = if let Some(window) = app.get_webview_window("tray-menu") {
        window
    } else {
        let window = tauri::WebviewWindowBuilder::new(app, "tray-menu", tauri::WebviewUrl::App("/?window=tray-menu".into()))
            .title("JuJu")
            .inner_size(160.0, 116.0)
            .decorations(false)
            .resizable(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .visible(false)
            .build().map_err(|error| error.to_string())?;
        let popup = window.clone();
        let focus = Arc::new(Mutex::new(TrayMenuFocus::default()));
        window.on_window_event(move |event| {
            if let WindowEvent::Focused(focused) = event {
                let generation = match focus.lock() {
                    Ok(mut focus) => focus.observe(*focused),
                    Err(_) => { log::error!("托盘菜单焦点状态不可用。"); return; }
                };
                let Some(generation) = generation else { return };
                let popup = popup.clone();
                let focus = Arc::clone(&focus);
                std::thread::spawn(move || {
                    let should_dismiss = focus.lock()
                        .map(|focus| focus.should_dismiss(generation))
                        .unwrap_or(false);
                    if !should_dismiss { return; }
                    match popup.is_focused() {
                        Ok(false) => {
                            if let Err(error) = popup.destroy() { log::debug!("关闭托盘菜单：{error}"); }
                        }
                        Ok(true) => {}
                        Err(error) => log::debug!("无法读取托盘菜单焦点：{error}"),
                    }
                });
            }
        });
        window
    };
    if let Some(monitor) = app.monitor_from_point(position.x, position.y).map_err(|error| error.to_string())? {
        window.set_position(Position::Physical(tray_menu_position(position.x, position.y, monitor.work_area(), monitor.scale_factor())))
            .map_err(|error| error.to_string())?;
    }
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())
}

#[tauri::command]
fn tray_menu_action(window: tauri::WebviewWindow, action: String) -> Result<(), String> {
    if window.label() != "tray-menu" { return Err("无权操作托盘菜单。".into()); }
    let app = window.app_handle();
    let app = app.clone();
    window.destroy().map_err(|error| error.to_string())?;
    match action.as_str() {
        "show" => show_main(&app),
        "settings" => {
            std::thread::spawn(move || {
                if let Err(error) = request_settings_window(&app) {
                    log::error!("无法打开设置窗口：{error}");
                }
            });
        }
        "exit" => exit_app(&app),
        "dismiss" => {}
        _ => return Err("未知托盘菜单操作。".into()),
    }
    Ok(())
}

fn prepare_tool_windows_for_exit(app: &AppHandle) -> Result<bool, String> {
    let labels = active_tool_window_labels(app);
    let checks = app.state::<tool_close::ToolCloseChecks>();
    tool_close::apply_after_checks(
        || tool_close::check_in_order(
            &labels,
            |label| checks.check_window(app, label, "exit"),
            || active_tool_window_labels(app),
        ),
        || AppSettings::apply_pending_data_root(app),
    )
}

#[tauri::command]
async fn restart_for_data_root(window: tauri::WebviewWindow) -> Result<bool, String> {
    if window.label() != "settings" {
        return Err("无权重启应用。".into());
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let checks = app.state::<tool_close::ToolCloseChecks>();
        if !checks.begin_exit() {
            return Err("另一个关闭或停用操作正在进行。".into());
        }
        let _ = app.emit("app:exit-check-started", ());
        let result = (|| {
            let _guard = SETTINGS_TRANSACTION_LOCK
                .try_lock()
                .map_err(|_| "设置正在更新，请稍后重试。")?;
            if !prepare_tool_windows_for_exit(&app)? {
                return Ok(false);
            }
            app.request_restart();
            Ok(true)
        })();
        if !matches!(result, Ok(true)) {
            let _ = app.emit("app:exit-check-cancelled", ());
            checks.end_exit();
        }
        result
    })
    .await
    .map_err(|error| error.to_string())?
}

fn exit_app(app: &AppHandle) {
    if !app.state::<tool_close::ToolCloseChecks>().begin_exit() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = app.emit("app:exit-check-started", ());
        let checks = app.state::<tool_close::ToolCloseChecks>();
        let result = prepare_tool_windows_for_exit(&app);
        if matches!(result, Ok(true)) {
            app.exit(0);
        } else {
            let _ = app.emit("app:exit-check-cancelled", ());
            checks.end_exit();
            if let Err(reason) = result {
                log::error!("Could not exit juju: {reason}");
                let _ = app.emit("app:storage-error", reason);
                show_main(&app);
            }
        }
    });
}

#[cfg(test)]
mod tool_activation_tests {
    use super::{active_tool_shortcuts, should_keep_running_without_windows, tray_menu_position, validate_closable_window_label, TrayMenuFocus};
    use std::collections::BTreeMap;

    #[test]
    fn disabled_tools_do_not_register_shortcuts_and_others_default_enabled() {
        let shortcuts = BTreeMap::from([
            ("toto".to_string(), "Alt+T".to_string()),
            ("json".to_string(), "Alt+J".to_string()),
        ]);
        let enabled = BTreeMap::from([("toto".to_string(), false)]);
        let active = active_tool_shortcuts(&shortcuts, &enabled);
        assert!(!active.contains_key("toto"));
        assert_eq!(active.get("json").map(String::as_str), Some("Alt+J"));
    }

    #[test]
    fn tool_close_command_cannot_destroy_main_window() {
        assert!(validate_closable_window_label("main").is_err());
        for label in ["tool-design-system", "tool-json", "toto", "settings"] {
            assert!(validate_closable_window_label(label).is_ok());
        }
    }

    #[test]
    fn closing_last_window_keeps_background_but_explicit_exit_is_allowed() {
        assert!(should_keep_running_without_windows(None));
        assert!(!should_keep_running_without_windows(Some(0)));
        assert!(!should_keep_running_without_windows(Some(1)));
    }

    #[test]
    fn tray_menu_ignores_initial_blur_and_stale_focus_events() {
        let mut focus = TrayMenuFocus::default();
        assert_eq!(focus.observe(false), None);
        assert_eq!(focus.observe(true), None);
        let first_blur = focus.observe(false).unwrap();
        assert!(focus.should_dismiss(first_blur));
        assert_eq!(focus.observe(true), None);
        assert!(!focus.should_dismiss(first_blur));
        let second_blur = focus.observe(false).unwrap();
        assert!(focus.should_dismiss(second_blur));
    }

    #[test]
    fn tray_popup_stays_inside_monitor_work_area() {
        let area = tauri::PhysicalRect {
            position: tauri::PhysicalPosition::new(-1920, 0),
            size: tauri::PhysicalSize::new(1920, 1040),
        };
        assert_eq!(tray_menu_position(-5.0, 1070.0, &area, 1.0), tauri::PhysicalPosition::new(-165, 924));
        assert_eq!(tray_menu_position(-1915.0, 5.0, &area, 1.0), tauri::PhysicalPosition::new(-1920, 0));
        assert_eq!(tray_menu_position(-5.0, 1070.0, &area, 1.5), tauri::PhysicalPosition::new(-245, 866));
    }

}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, WindowEvent::Destroyed)
                && PENDING_TOOL_LAUNCHES.lock().map(|queue| !queue.is_empty()).unwrap_or(false)
                && !window.app_handle().state::<tool_close::ToolCloseChecks>().is_busy()
            {
                show_main(window.app_handle());
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let window = window.clone();
                    std::thread::spawn(move || {
                        if let Err(error) = window.destroy() { log::error!("无法关闭主界面：{error}"); }
                    });
                } else if window.label() == "toto" || window.label().starts_with("tool-") {
                    api.prevent_close();
                    if let Err(error) = window.app_handle().emit_to(window.label(), "app:request-tool-window-close", ()) {
                        log::error!("无法请求工具窗口安全关闭 {}：{error}", window.label());
                    }
                }
                if let Some(store) = window.app_handle().try_state::<WindowPositionStore>() {
                    if let Ok(mut positions) = store.0.lock() {
                        if let Some(entry) = positions.get_mut(window.label()) {
                            entry.maximized = window.is_maximized().unwrap_or(false);
                        }
                    }
                }
            }
            if let WindowEvent::Moved(position) = event {
                if let Some(store) = window.app_handle().try_state::<WindowPositionStore>() {
                    if let Ok(mut positions) = store.0.lock() {
                        let scale = window.scale_factor().unwrap_or(1.0);
                        if !window.is_maximized().unwrap_or(false) {
                            let entry = positions.entry(window.label().to_string()).or_insert(
                                WindowPosition {
                                    x: 0.0,
                                    y: 0.0,
                                    width: None,
                                    height: None,
                                    maximized: false,
                                },
                            );
                            entry.x = position.x as f64 / scale;
                            entry.y = position.y as f64 / scale;
                        }
                    }
                }
            }
            if let WindowEvent::Resized(size) = event {
                if !window.is_maximized().unwrap_or(false)
                    && !window.is_minimized().unwrap_or(false)
                {
                    if let (Some(store), Ok(position), Ok(scale)) = (
                        window.app_handle().try_state::<WindowPositionStore>(),
                        window.outer_position(),
                        window.scale_factor(),
                    ) {
                        if let Ok(mut positions) = store.0.lock() {
                            let entry = positions.entry(window.label().to_string()).or_insert(
                                WindowPosition {
                                    x: position.x as f64 / scale,
                                    y: position.y as f64 / scale,
                                    width: None,
                                    height: None,
                                    maximized: false,
                                },
                            );
                            entry.width = Some(size.width as f64 / scale);
                            entry.height = Some(size.height as f64 / scale);
                        }
                    }
                }
            }
        })
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            show_main(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().pubkey(update_check::public_key()).build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if app.state::<tool_close::ToolCloseChecks>().is_busy() { return; }
                    if event.state() == ShortcutState::Pressed {
                        let shortcut = shortcut.to_string();
                        let status = app.try_state::<LauncherShortcutStatus>();
                        let Some(status) = status else {
                            return;
                        };
                        let is_launcher = status
                            .launcher
                            .lock()
                            .map(|registered| {
                                registered
                                    .as_deref()
                                    .is_some_and(|value| shortcuts_match(value, &shortcut))
                            })
                            .unwrap_or(false);
                        if is_launcher {
                            toggle_main(app);
                            return;
                        }
                        let tool = status.tools.lock().ok().and_then(|registered| {
                            registered.iter().find_map(|(tool, value)| {
                                shortcuts_match(value, &shortcut).then(|| tool.clone())
                            })
                        });
                        if let Some(tool) = tool {
                            let app = app.clone();
                            std::thread::spawn(move || {
                                if let Err(error) = ensure_main_window(&app, Some(&tool)) {
                                    log::error!("无法通过快捷键打开工具 {tool}：{error}");
                                }
                            });
                        }
                    }
                })
                .build(),
        )
        .manage(TaskScheduler::default())
        .manage(DeadlineScheduler::new())
        .manage(ReminderWindows::default())
        .manage(tool_close::ToolCloseChecks::default())
        .manage(tool_execution::ToolExecutionGate::default())
        .manage(update_check::UpdateOperation::default())
        .manage(update_check::UpdateCheckState::default())
        .invoke_handler(tauri::generate_handler![
            update_check::check_for_updates,
            update_check::get_update_status,
            update_check::notify_issue,
            update_check::install_update,
            logging::open_log_directory,
            logging::log_frontend_error,
            logging::log_frontend_debug,
            logging::log_directory_path,
            tray_menu_action,
            holidays::holiday_snapshot,
            holidays::holiday_set_overrides,
            holidays::holiday_toggle_overrides,
            holidays::holiday_fetch,
            get_time_context,
            restart_for_data_root,
            open_data_directory,
            load_app_settings,
            load_settings_page_settings,
            save_app_settings,
            set_tool_enabled,
            schedule_demo_task,
            cancel_scheduled_task,
            hide_main_window,
            take_pending_tool_launch,
            show_main_window,
            open_settings_window_command,
            navigate_settings_window,
            close_window_command,
            complete_tool_close_check,
            get_window_position,
            remember_window_position,
            load_toto_items,
            load_toto_history,
            load_toto_calendar,
            save_toto_calendar,
            download_toto_calendar,
            add_toto_item,
            add_toto_quick_item,
            preview_toto_quick_item,
            update_toto_item,
            update_toto_item_full,
            finish_toto_item,
            finish_toto_item_with_note,
            resolve_toto_reminder,
            load_toto_daily_review,
            load_toto_default_remind_minutes,
            save_toto_default_remind_minutes,
            load_toto_settings,
            load_toto_settings_for_settings,
            save_toto_settings,
            list_json_documents,
            refresh_json_documents,
            prepare_tool_window,
            open_json_document,
            create_json_document,
            save_json_document,
            overwrite_json_document,
            rename_json_document,
            delete_json_document,
            reorder_json_document,
            import_json_documents,
            copy_json_document_file
        ])
        .setup(|app| {
            logging::initialize(app.handle());
            app.manage(WindowPositionStore::default());
            if let Ok(directory) = app.path().app_config_dir() {
                let old_state = directory.join(".window-state.json");
                if let Err(error) = file_io::remove_file(old_state) {
                    if error.kind() != std::io::ErrorKind::NotFound {
                        log::warn!("Could not remove obsolete window state: {error}");
                    }
                }
            }
            let main_window = app
                .get_webview_window("main")
                .expect("main window must be configured");
            build_tray(app)?;

            let mut settings =
                AppSettings::startup_check(app.handle()).map_err(std::io::Error::other)?;
            logging::set_debug(settings.debug_logging);
            tool_registry::initialize_all(app.handle(), &settings.tool_enabled, || {
                holidays::start_background(app.handle());
                Ok(())
            }).map_err(std::io::Error::other)?;
            let json_settings = settings::load_json_tool_settings(&app.handle().clone())
                .map_err(std::io::Error::other)?;
            if let Some(global_shortcut) = json_settings
                .get("globalShortcut")
                .and_then(serde_json::Value::as_str)
            {
                settings
                    .tool_global_shortcuts
                    .insert("json".into(), global_shortcut.into());
            }
            settings.tool_settings.insert("json".into(), json_settings);
            if let Ok(toto_settings) = toto::load_settings(&app.handle().clone()) {
                if let Some(hotkey) = toto_settings.get("hotkey") {
                    settings
                        .tool_global_shortcuts
                        .insert("toto".into(), hotkey.clone());
                }
            }
            let autostart = app.autolaunch();
            let autostart_enabled = autostart.is_enabled().map_err(std::io::Error::other)?;
            if settings.start_at_login && !autostart_enabled {
                autostart.enable().map_err(std::io::Error::other)?;
            } else if !settings.start_at_login && autostart_enabled {
                autostart.disable().map_err(std::io::Error::other)?;
            }
            let launcher_shortcut = normalize_shortcut(&settings.leader_shortcut);
            let shortcut_registered =
                match app.global_shortcut().register(launcher_shortcut.as_str()) {
                    Ok(()) => Some(launcher_shortcut),
                    Err(error) => {
                        log::warn!("Could not register the Launcher shortcut: {error}");
                        None
                    }
                };
            app.manage(LauncherShortcutStatus {
                launcher: Mutex::new(shortcut_registered),
                tools: Mutex::new(BTreeMap::new()),
            });
            if let Err(error) = sync_tool_shortcuts(
                &app.handle().clone(),
                &app.state::<LauncherShortcutStatus>(),
                active_tool_shortcuts(&settings.tool_global_shortcuts, &settings.tool_enabled),
            ) {
                log::warn!("Could not register one or more tool shortcuts: {error}");
            }

            if settings.start_minimized {
                main_window.destroy()?;
            }

            if settings.auto_check_updates {
                update_check::start_automatic_check(app.handle().clone());
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building juju desktop application")
        .run(|_app, event| {
            if let tauri::RunEvent::ExitRequested { code, api, .. } = event {
                if should_keep_running_without_windows(code) {
                    api.prevent_exit();
                }
            }
        });
}

fn should_keep_running_without_windows(code: Option<i32>) -> bool {
    code.is_none()
}
