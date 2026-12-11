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
mod window_ready;
mod window_operations;
mod tray_open_gate;
mod launcher_position;
// The model is introduced separately before production window paths migrate.
#[allow(dead_code)]
mod window_lifecycle;

use chrono::{Local, NaiveDateTime, NaiveTime, SecondsFormat, TimeZone, Utc};
use deadline_scheduler::DeadlineScheduler;
use scheduler::TaskScheduler;
use serde::{Deserialize, Serialize};
use settings::AppSettings;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Position, State, WindowEvent};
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
#[derive(Default)]
struct LauncherPositionStore(Mutex<Option<PhysicalPosition<i32>>>);
static TOTO_SYNC_LOCK: Mutex<()> = Mutex::new(());
static DAILY_REVIEW_LOCK: Mutex<()> = Mutex::new(());
static SETTINGS_TRANSACTION_LOCK: Mutex<()> = Mutex::new(());
#[derive(Default)]
struct ReminderWindows(Mutex<HashMap<String, (usize, String)>>);

#[tauri::command]
fn complete_tool_close_check(
    window: tauri::WebviewWindow,
    state: State<'_, tool_close::ToolCloseChecks>,
    request_id: String,
    instance: Option<String>,
    allowed: bool,
) -> Result<(), String> {
    state.respond(&request_id, window.label(), instance.as_deref(), allowed)
}

fn next_reminder_slot(slots: &HashMap<String, (usize, String)>) -> usize {
    (0..4)
        .find(|index| !slots.values().any(|(value, _)| value == index))
        .unwrap_or(3)
}

fn toto_window_icon() -> Result<tauri::image::Image<'static>, String> {
    tauri::image::Image::from_bytes(include_bytes!("../../src/assets/icons/toto/64x64.png"))
        .map_err(|error| error.to_string())
}

fn show_toto_reminder(app: &AppHandle, id: &str) -> Result<(), String> {
    let checks = app.state::<tool_close::ToolCloseChecks>();
    let _creation = checks.begin_creation()?;
    let id = uuid::Uuid::parse_str(id)
        .map_err(|error| error.to_string())?
        .to_string();
    let label = format!("toto-reminder-{id}");
    let operations = app.state::<window_operations::WindowOperations>();
    let lock = operations.lock_for(&label).ok_or("提醒窗口未注册。")?;
    let _lock = lock.lock().map_err(|_| "提醒窗口状态不可用。")?;
    let slots_store = app.state::<ReminderWindows>();
    let slots = slots_store.0.lock().map_err(|_| "提醒窗口管理器不可用。")?;
    if app.get_webview_window(&label).is_some() {
        return if operations.has_instance(&label)? { Ok(()) } else { Err("提醒窗口正在关闭。".into()) };
    }
    let slot = next_reminder_slot(&slots);
    let instance = uuid::Uuid::new_v4().to_string();
    drop(slots);
    let main = app.get_webview_window("main");
    let width: f64 = 600.0;
    let height = (width / 1.618_033_988_75).round();
    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        &label,
        tauri::WebviewUrl::App(format!("/?window=toto-reminder&id={id}&instance={instance}").into()),
    )
    .title("提醒")
    .inner_size(width, height)
    .resizable(false)
    .decorations(false)
    .visible(false)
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
    slots_store.0.lock().map_err(|_| "提醒窗口管理器不可用。")?
        .insert(label.clone(), (slot, instance.clone()));
    let cleanup_app = app.clone();
    let cleanup_label = label.clone();
    let cleanup_instance = instance.clone();
    let result = build_managed_window(app, &label, &instance, || {
        let window = builder.build().map_err(|error| error.to_string())?;
        window.on_window_event(move |event| {
            if matches!(event, WindowEvent::Destroyed) {
                if let Ok(mut slots) = cleanup_app.state::<ReminderWindows>().0.lock() {
                    if slots.get(&cleanup_label).is_some_and(|(_, current)| current == &cleanup_instance) {
                        slots.remove(&cleanup_label);
                    }
                }
            }
        });
        Ok(window)
    });
    if result.is_err() {
        if let Ok(mut slots) = slots_store.0.lock() {
            if slots.get(&label).is_some_and(|(_, current)| current == &instance) { slots.remove(&label); }
        }
    }
    result?;
    log::info!("提醒展示 类型=ToTo事项 ID={id}");
    log::debug!("提醒展示 类型=ToTo事项 ID={id} 详情={:?}", toto::load_items(app).map(|items| items.into_iter().find(|item| item.id == id)));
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
    let tomorrow = now.date_naive().succ_opt().ok_or("日期超出范围。")?
        .and_hms_opt(0, 0, 0).ok_or("盘点日期无效。")?;
    let midnight = Local.from_local_datetime(&tomorrow).earliest()
        .ok_or("盘点日期无效。")?.with_timezone(&Utc);
    let handle = app.clone();
    scheduler.schedule(midnight, "toto.daily", "midnight", move |_| {
        let gate = handle.state::<tool_execution::ToolExecutionGate>();
        let Ok(Some(_lease)) = gate.enter(epoch) else { return; };
        dispatch_daily_reviews(&handle);
        if let Err(error) = schedule_daily_reviews(&handle) {
            log::warn!("Could not schedule Toto daily reviews: {error}");
        }
    })?;
    Ok(())
}

fn dispatch_daily_reviews(app: &AppHandle) {
    let result = (|| {
        let reviews = {
            let _guard = DAILY_REVIEW_LOCK.lock().map_err(|_| "盘点状态不可用。")?;
            toto::check_daily_reviews(app)?
        };
        let mut errors = Vec::new();
        for review in &reviews {
            let delivery = (|| -> Result<(), String> {
                let label = format!(
                    "toto-daily-{}-{}",
                    review.kind.replace('_', "-"),
                    review.date
                );
                let checks = app.state::<tool_close::ToolCloseChecks>();
                let _creation = checks.begin_creation()?;
                let operations = app.state::<window_operations::WindowOperations>();
                let lock = operations.lock_for(&label).ok_or("盘点窗口未注册。")?;
                let _lock = lock.lock().map_err(|_| "盘点窗口状态不可用。")?;
                // Another delivery may have completed while this one waited for the window lock.
                deliver_pending_daily_review(
                    || toto::is_daily_review_pending(app, &review.date, &review.kind),
                    || {
                        if app.get_webview_window(&label).is_none() {
                            let instance = uuid::Uuid::new_v4().to_string();
                            let builder = tauri::WebviewWindowBuilder::new(
                                app, &label,
                                tauri::WebviewUrl::App(format!(
                                    "/?window=toto-daily-review&kind={}&date={}&instance={instance}",
                                    review.kind, review.date
                                ).into()),
                            )
                            .title(if review.kind == "work_start" {
                                "开始盘点"
                            } else {
                                "结束复盘"
                            })
                            .inner_size(600.0, 480.0)
                            .center()
                            .visible(false)
                            .icon(toto_window_icon()?)
                            .map_err(|error| error.to_string())?;
                            build_managed_window(app, &label, &instance, || builder.build().map_err(|error| error.to_string()))?;
                            log::info!("提醒展示 类型=ToTo盘点 名称={} 日期={}", review.kind, review.date);
                        } else if !operations.has_instance(&label)? {
                            return Err("盘点窗口正在关闭，请稍后重试。".into());
                        }
                        Ok(())
                    },
                    || toto::acknowledge_daily_review(app, &review.date, &review.kind),
                )
            })();
            if let Err(error) = delivery {
                errors.push(format!("{}: {error}", review.kind));
            }
        }
        if !errors.is_empty() { return Err(errors.join("; ")); }
        Ok(!reviews.is_empty())
    })();
    if let Err(error) = &result {
        log::warn!("Could not deliver Toto daily review: {error}");
    }
    if result.is_err() {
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

// Caller serializes delivery for the window, including the pending recheck.
fn deliver_pending_daily_review(
    pending: impl FnOnce() -> Result<bool, String>,
    show: impl FnOnce() -> Result<(), String>,
    acknowledge: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    if pending()? {
        show()?;
        acknowledge()?;
    }
    Ok(())
}

#[cfg(test)]
mod daily_review_delivery_tests {
    use super::deliver_pending_daily_review;
    use std::cell::RefCell;
    use std::sync::{Arc, Barrier, atomic::{AtomicBool, AtomicUsize, Ordering}};

    #[test]
    fn confirms_only_after_successful_show_and_skips_completed() {
        let events = RefCell::new(Vec::new());
        deliver_pending_daily_review(
            || { events.borrow_mut().push("pending"); Ok(true) },
            || { events.borrow_mut().push("show"); Ok(()) },
            || { events.borrow_mut().push("ack"); Ok(()) },
        ).unwrap();
        assert_eq!(*events.borrow(), ["pending", "show", "ack"]);
        events.borrow_mut().clear();
        deliver_pending_daily_review(
            || Ok(false),
            || { events.borrow_mut().push("show"); Ok(()) },
            || { events.borrow_mut().push("ack"); Ok(()) },
        ).unwrap();
        assert!(events.borrow().is_empty());
    }

    #[test]
    fn failed_show_is_not_acknowledged_and_failed_ack_can_retry() {
        let events = RefCell::new(Vec::new());
        assert!(deliver_pending_daily_review(
            || Ok(true),
            || Err("show failed".into()),
            || { events.borrow_mut().push("ack"); Ok(()) },
        ).is_err());
        assert!(events.borrow().is_empty());
        assert!(deliver_pending_daily_review(
            || Ok(true),
            || { events.borrow_mut().push("show"); Ok(()) },
            || Err("write failed".into()),
        ).is_err());
        deliver_pending_daily_review(
            || Ok(true),
            || { events.borrow_mut().push("reuse"); Ok(()) },
            || { events.borrow_mut().push("ack"); Ok(()) },
        ).unwrap();
        assert_eq!(*events.borrow(), ["show", "reuse", "ack"]);
    }

    #[test]
    fn concurrent_deliveries_recheck_state_under_window_lock() {
        let operations = Arc::new(super::window_operations::WindowOperations::new(Vec::new()));
        let pending = Arc::new(AtomicBool::new(true));
        let shown = Arc::new(AtomicUsize::new(0));
        let start = Arc::new(Barrier::new(3));
        let threads: Vec<_> = (0..2).map(|_| {
            let (operations, pending, shown, start) =
                (operations.clone(), pending.clone(), shown.clone(), start.clone());
            std::thread::spawn(move || {
                let lock = operations.lock_for("toto-daily-work-start-2026-12-07").unwrap();
                start.wait();
                let _guard = lock.lock().unwrap();
                deliver_pending_daily_review(
                    || Ok(pending.load(Ordering::SeqCst)),
                    || { shown.fetch_add(1, Ordering::SeqCst); Ok(()) },
                    || { pending.store(false, Ordering::SeqCst); Ok(()) },
                ).unwrap();
            })
        }).collect();
        start.wait();
        for thread in threads { thread.join().unwrap(); }
        assert_eq!(shown.load(Ordering::SeqCst), 1);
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
                        window.destroy().map_err(|error| error.to_string())?;
                        if let Err(error) = app.state::<window_operations::WindowOperations>().clear(label) {
                            log::error!("无法清理窗口实例 {label}：{error}");
                        }
                        Ok(())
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
async fn load_toto_daily_review(
    app: AppHandle,
    date: String,
    kind: String,
) -> Result<toto::TotoDailyReview, String> {
    tauri::async_runtime::spawn_blocking(move || toto::daily_review_snapshot(&app, &date, &kind))
        .await.map_err(|error| error.to_string())?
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
            tool_registry::get(tool).is_some()
                && enabled.get(*tool).copied().unwrap_or(true)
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
        && !label.starts_with("toto-daily-")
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
async fn hide_main_window(window: tauri::WebviewWindow, instance: String) -> Result<(), String> {
    if window.label() != "main" { return Err("只能关闭当前主界面。".into()); }
    tauri::async_runtime::spawn_blocking(move || {
        let app = window.app_handle().clone();
        let checks = app.state::<tool_close::ToolCloseChecks>();
        let _admission = checks.begin_creation()?;
        let operations = app.state::<window_operations::WindowOperations>();
        let lock = operations.lock_for("main").ok_or("主界面未注册。")?;
        let _guard = lock.lock().map_err(|_| "主界面状态不可用。")?;
        if !operations.is_current("main", &instance)? { return Err("主界面实例已关闭或发生变化。".into()); }
        if let Ok(position) = window.outer_position() {
            remember_launcher_position(&app, position, window.is_visible().unwrap_or(false),
                window.is_minimized().unwrap_or(true), window.is_maximized().unwrap_or(true));
        }
        if AppSettings::load(&app)?.release_memory_on_window_close {
            window.destroy().map_err(|error| error.to_string())?;
            operations.remove("main", &instance)?;
        } else {
            window.hide().map_err(|error| error.to_string())?;
        }
        Ok(())
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn show_main_window(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || ensure_main_window(&app))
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
async fn open_settings_window_command(app: AppHandle, section: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || request_settings_window(&app, section.as_deref()))
        .await.map_err(|error| error.to_string())?
}

fn should_destroy_closed_window(label: &str, release_memory: bool) -> bool {
    release_memory || !(label == "settings" || label == "toto" || label == "toto-history" || label.starts_with("tool-"))
}

#[cfg(test)]
mod window_close_policy_tests {
    use super::should_destroy_closed_window;

    #[test]
    fn common_windows_follow_preference_and_temporary_windows_are_destroyed() {
        for label in ["settings", "toto", "toto-history", "tool-json", "tool-design-system"] {
            assert!(should_destroy_closed_window(label, true));
            assert!(!should_destroy_closed_window(label, false));
        }
        for label in ["toto-reminder-123", "toto-daily-review", "demo-tool"] {
            assert!(should_destroy_closed_window(label, true));
            assert!(should_destroy_closed_window(label, false));
        }
    }
}

fn close_window(window: tauri::WebviewWindow, label: String, instance: Option<String>) -> Result<(), String> {
    validate_closable_window_label(&label)?;
    if window.label() != label { return Err("只能关闭当前窗口。".into()); }
    let app = window.app_handle().clone();
    let checks = app.state::<tool_close::ToolCloseChecks>();
    let _admission = checks.begin_creation()?;
    let operations = app.state::<window_operations::WindowOperations>();
    let lock = operations.lock_for(&label);
    let _guard = lock.as_ref().map(|lock| lock.lock().map_err(|_| "工具窗口状态不可用。")).transpose()?;
    if lock.is_some() && !operations.is_current(&label, instance.as_deref().ok_or("缺少窗口实例标识。")?)? {
        return Err("窗口实例已关闭或发生变化。".into());
    }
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
    let destroy = should_destroy_closed_window(&label, AppSettings::load(&app)?.release_memory_on_window_close);
    if destroy {
        window.destroy().map_err(|error| error.to_string())?;
        if let Some(instance) = instance.as_deref() {
            if lock.is_some() { operations.remove(&label, instance)?; }
        }
    } else {
        window.hide().map_err(|error| error.to_string())?;
    }
    if label == "settings" {
        let _ = app.emit_to("main", "app:settings-closed", ());
    }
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
fn set_pending_data_root(app: AppHandle, pending: Option<String>) -> Result<(), String> {
    let _guard = SETTINGS_TRANSACTION_LOCK.try_lock().map_err(|_| "设置正在更新，请稍后重试。")?;
    settings::set_pending_data_root(&app, pending.as_deref())?;
    match load_settings_page_settings(app.clone()) {
        Ok(settings) => { let _ = app.emit("app:settings-changed", settings); }
        Err(error) => log::warn!("待切换目录已保存，但无法广播设置：{error}"),
    }
    Ok(())
}

/// Caller holds the window identity lock and an admission lease.
fn build_managed_window(
    app: &AppHandle,
    label: &str,
    instance: &str,
    build: impl FnOnce() -> Result<tauri::WebviewWindow, String>,
) -> Result<tauri::WebviewWindow, String> {
    let ready = app.state::<window_ready::WindowReady>();
    let operations = app.state::<window_operations::WindowOperations>();
    let receiver = ready.register(instance, label)?;
    let window = match build() {
        Ok(window) => window,
        Err(error) => { ready.cancel(instance); return Err(error); }
    };
    if let Err(error) = operations.activate(label, instance) {
        ready.cancel(instance);
        let _ = window.destroy();
        return Err(error);
    }
    let cleanup_app = app.clone();
    let cleanup_label = label.to_string();
    let cleanup_instance = instance.to_string();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            if let Err(error) = cleanup_app.state::<window_operations::WindowOperations>().remove(&cleanup_label, &cleanup_instance) {
                log::error!("无法清理窗口实例 {cleanup_label}：{error}");
            }
        }
    });
    if receiver.recv_timeout(Duration::from_secs(30)).is_err() {
        ready.cancel(instance);
        if let Err(error) = window.destroy() { log::error!("无法清理未就绪窗口 {label}：{error}"); }
        let _ = operations.remove(label, instance);
        return Err(format!("等待窗口 {label} 就绪超时。"));
    }
    if let Err(error) = window.show() {
        if let Err(cleanup) = window.destroy() { log::error!("无法清理窗口 {label}：{cleanup}"); }
        let _ = operations.remove(label, instance);
        return Err(error.to_string());
    }
    Ok(window)
}

struct ToolWindowSpec {
    id: &'static str,
    title: &'static str,
    width: f64,
    height: f64,
    min_width: f64,
    min_height: f64,
    resizable: bool,
    decorations: bool,
    icon: Option<&'static [u8]>,
}

fn tool_window_spec(id: &str) -> Option<ToolWindowSpec> {
    let (id, title, width, height, min_width, min_height, resizable, decorations, icon): (_, _, _, _, _, _, _, _, Option<&'static [u8]>) = match id {
        "json" => ("json", "JSON 格式化", 1200.0, 760.0, 1200.0, 600.0, true, false, Some(include_bytes!("../../src/assets/icons/json/64x64.png"))),
        "toto" => ("toto", "ToTo 日程", 1200.0, 742.0, 1200.0, 420.0, false, false, Some(include_bytes!("../../src/assets/icons/toto/64x64.png"))),
        "toto-history" => ("toto-history", "ToTo 历史事项", 1360.0, 841.0, 1200.0, 425.0, false, false, Some(include_bytes!("../../src/assets/icons/toto/64x64.png"))),
        "design-system" => ("design-system", "设计系统工作台", 1180.0, 820.0, 960.0, 640.0, true, true, Some(include_bytes!("../../src/assets/icons/design/64x64.png"))),
        "echo" | "echohttp" => ("echo", "EchoHttp", 640.0, 440.0, 560.0, 360.0, true, true, None),
        "kairos" => ("kairos", "Kairos", 640.0, 440.0, 560.0, 360.0, true, true, None),
        "mysqlschema" => ("mysqlschema", "MySQL Schema", 640.0, 440.0, 560.0, 360.0, true, true, None),
        _ => return None,
    };
    Some(ToolWindowSpec { id, title, width, height, min_width, min_height, resizable, decorations, icon })
}

fn tool_window_owner_and_label(id: &str) -> (&str, String) {
    match id {
        "toto" => ("toto", "toto".into()),
        "toto-history" => ("toto", "toto-history".into()),
        _ => (id, format!("tool-{id}")),
    }
}

fn request_tool_window(app: &AppHandle, id: &str) -> Result<(), String> {
    let spec = tool_window_spec(id).ok_or("未知工具。")?;
    let checks = app.state::<tool_close::ToolCloseChecks>();
    let _creation = checks.begin_creation()?;
    let (owner, label) = tool_window_owner_and_label(spec.id);
    let operations = app.state::<window_operations::WindowOperations>();
    let lock = operations.lock_for(&label).ok_or("工具窗口未注册。")?;
    let _lock = lock.lock().map_err(|_| "工具窗口状态不可用。")?;
    let reloaded = prepare_tool_window(app.clone(), owner.to_string())?;
    if let Some(window) = app.get_webview_window(&label) {
        if !operations.has_instance(&label)? {
            return Err("工具窗口正在关闭，请稍后重试。".into());
        }
        if spec.id == "json" && (reloaded || !window.is_visible().map_err(|error| error.to_string())?) {
            let _ = app.emit_to(&label, "app:json-cache-refreshed", ());
        }
        window.show().map_err(|error| error.to_string())?;
        window.unminimize().map_err(|error| error.to_string())?;
        return window.set_focus().map_err(|error| error.to_string());
    }
    let position = app.try_state::<WindowPositionStore>()
        .and_then(|store| store.0.lock().ok().and_then(|positions| positions.get(&label).copied()));
    let mut height = spec.height;
    if spec.id == "toto" {
        let monitor = app.get_webview_window("main")
            .and_then(|window| window.current_monitor().ok().flatten())
            .or_else(|| app.monitor_from_point(0.0, 0.0).ok().flatten());
        if let Some(monitor) = monitor {
            height = (monitor.work_area().size.height as f64 / monitor.scale_factor() - 24.0)
                .min(height).max(spec.min_height);
        }
    }
    let maximized = if let Some(position) = position {
        position.maximized
    } else if spec.id == "json" {
        settings::load_json_tool_settings(app)?.get("openMaximized").and_then(serde_json::Value::as_bool).unwrap_or(false)
    } else { false };
    let width = position.and_then(|p| p.width).unwrap_or(spec.width).max(spec.min_width);
    let height = position.and_then(|p| p.height).unwrap_or(height).max(spec.min_height);
    let ready_id = uuid::Uuid::new_v4().to_string();
    let mut builder = tauri::WebviewWindowBuilder::new(app, &label, tauri::WebviewUrl::App(format!("/?tool={}&instance={ready_id}", spec.id).into()))
        .title(spec.title).inner_size(width, height).min_inner_size(spec.min_width, spec.min_height)
        .resizable(spec.resizable).decorations(spec.decorations).maximized(maximized).visible(false);
    if let Some(position) = position { builder = builder.position(position.x, position.y); }
    else { builder = builder.center(); }
    if let Some(bytes) = spec.icon {
        builder = builder.icon(tauri::image::Image::from_bytes(bytes).map_err(|error| error.to_string())?)
            .map_err(|error| error.to_string())?;
    }
    let ready = app.state::<window_ready::WindowReady>();
    let receiver = ready.register(&ready_id, &label)?;
    let window = match builder.build() {
        Ok(window) => window,
        Err(error) => {
            ready.cancel(&ready_id);
            return Err(error.to_string());
        }
    };
    if let Err(error) = operations.activate(&label, &ready_id) {
        ready.cancel(&ready_id);
        if let Err(cleanup) = window.destroy() {
            log::error!("无法清理工具窗口 {label}：{cleanup}");
        }
        return Err(error);
    }
    if receiver.recv_timeout(Duration::from_secs(30)).is_err() {
        ready.cancel(&ready_id);
        if let Err(error) = window.destroy() {
            log::error!("无法清理未就绪的工具窗口 {label}：{error}");
        }
        let _ = operations.remove(&label, &ready_id);
        return Err(format!("等待工具窗口 {label} 就绪超时。"));
    }
    if let Err(error) = window.show() {
        if let Err(cleanup) = window.destroy() {
            log::error!("无法清理显示失败的工具窗口 {label}：{cleanup}");
        }
        let _ = operations.remove(&label, &ready_id);
        return Err(error.to_string());
    }
    if let Err(error) = window.unminimize().and_then(|_| window.set_focus()) {
        log::warn!("无法激活已显示的工具窗口 {label}：{error}");
    }
    log::debug!("工具窗口已就绪 工具={} 标签={label} 实例={ready_id}", spec.id);
    Ok(())
}

#[tauri::command]
async fn close_window_command(window: tauri::WebviewWindow, label: String, instance: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || close_window(window, label, instance))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
fn complete_window_ready(window: tauri::WebviewWindow, ready: State<'_, window_ready::WindowReady>, instance: String) -> Result<(), String> {
    ready.complete(&instance, window.label())
}

#[tauri::command]
async fn open_registered_tool_window(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || request_tool_window(&app, &id))
        .await.map_err(|error| error.to_string())?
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
        if let Err(error) = ensure_main_window(&app) {
            log::error!("无法打开主界面：{error}");
        }
    });
}

fn ensure_main_window(app: &AppHandle) -> Result<(), String> {
    ensure_main_window_with_policy(app, false)
}

fn remember_launcher_position(app: &AppHandle, position: PhysicalPosition<i32>, visible: bool, minimized: bool, maximized: bool) {
    if launcher_position::recordable(position, visible, minimized, maximized) {
        if let Ok(mut stored) = app.state::<LauncherPositionStore>().0.lock() {
            *stored = Some(position);
        }
    }
}

fn restored_launcher_position(app: &AppHandle) -> Option<PhysicalPosition<i32>> {
    let position = *app.state::<LauncherPositionStore>().0.lock().ok()?;
    let areas: Vec<_> = app.available_monitors().ok()?.iter().map(|monitor| {
        let area = monitor.work_area();
        launcher_position::WorkArea {
            x: area.position.x, y: area.position.y,
            width: area.size.width, height: area.size.height,
            scale: monitor.scale_factor(),
        }
    }).collect();
    launcher_position::restore(position?, &areas)
}

fn ensure_main_window_with_policy(app: &AppHandle, ignore_existing: bool) -> Result<(), String> {
    let checks = app.state::<tool_close::ToolCloseChecks>();
    let _admission = checks.begin_creation()?;
    let operations = app.state::<window_operations::WindowOperations>();
    let lock = operations.lock_for("main").ok_or("主界面未注册。")?;
    let _guard = lock.lock().map_err(|_| "主界面状态不可用。")?;
    if let Some(window) = app.get_webview_window("main") {
        if ignore_existing && window.is_visible().map_err(|error| error.to_string())? { return Ok(()); }
        if !operations.has_instance("main")? { return Err("主界面正在关闭，请稍后重试。".into()); }
        window.show().map_err(|error| error.to_string())?;
        window.unminimize().map_err(|error| error.to_string())?;
        window.set_focus().map_err(|error| error.to_string())?;
    } else {
        let instance = uuid::Uuid::new_v4().to_string();
        let builder = tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::App(format!("/?instance={instance}").into()))
            .title("JuJu").inner_size(750.0, 464.0).min_inner_size(750.0, 320.0)
            .decorations(false).resizable(false).visible(false).center();
        let position = restored_launcher_position(app);
        let window = build_managed_window(app, "main", &instance, || {
            let window = builder.build().map_err(|error| error.to_string())?;
            if let Some(position) = position {
                if let Err(error) = window.set_position(Position::Physical(position)) {
                    log::warn!("无法恢复主界面位置：{error}");
                }
            }
            Ok(window)
        })?;
        if let Err(error) = window.set_focus() { log::warn!("无法激活主界面：{error}"); }
    }
    Ok(())
}

fn valid_settings_section(section: &str) -> bool {
    matches!(section, "general" | "shortcuts" | "storage" | "display" | "holidays" | "updates" | "json" | "toto" | "echo" | "kairos")
}

fn open_main_from_tray(app: &AppHandle) {
    if app.get_webview_window("main").is_some_and(|window| window.is_visible().unwrap_or(false)) { return; }
    let gate = app.state::<Arc<tray_open_gate::TrayOpenGate>>().inner().clone();
    let Some(lease) = gate.try_begin() else { return };
    let app = app.clone();
    std::thread::spawn(move || {
        let _lease = lease;
        if let Err(error) = ensure_main_window_with_policy(&app, true) {
            log::error!("无法从托盘打开主界面：{error}");
        }
    });
}

fn request_settings_window(app: &AppHandle, section: Option<&str>) -> Result<(), String> {
    if section.is_some_and(|section| !valid_settings_section(section)) {
        return Err("未知设置页面。".into());
    }
    let checks = app.state::<tool_close::ToolCloseChecks>();
    let _admission = checks.begin_creation()?;
    let operations = app.state::<window_operations::WindowOperations>();
    let lock = operations.lock_for("settings").ok_or("设置窗口未注册。")?;
    let _lock = lock.lock().map_err(|_| "设置窗口状态不可用。")?;
    if let Some(window) = app.get_webview_window("settings") {
        if !operations.has_instance("settings")? {
            return Err("设置窗口正在关闭，请稍后重试。".into());
        }
        if let Some(section) = section {
            app.emit_to("settings", "app:navigate-settings", section).map_err(|error| error.to_string())?;
        }
        if !window.is_visible().map_err(|error| error.to_string())? {
            app.emit_to("settings", "app:settings-reopened", ()).map_err(|error| error.to_string())?;
        }
        window.show().map_err(|error| error.to_string())?;
        window.unminimize().map_err(|error| error.to_string())?;
        return window.set_focus().map_err(|error| error.to_string());
    }
    let instance = uuid::Uuid::new_v4().to_string();
    let url = format!("/?window=settings&instance={instance}{}", section.map(|section| format!("&section={section}")).unwrap_or_default());
    let position = app.try_state::<WindowPositionStore>()
        .and_then(|store| store.0.lock().ok().and_then(|positions| positions.get("settings").copied()));
    let mut builder = tauri::WebviewWindowBuilder::new(app, "settings", tauri::WebviewUrl::App(url.into()))
        .title("JuJu 设置")
        .inner_size(position.and_then(|p| p.width).unwrap_or(860.0).max(670.0), position.and_then(|p| p.height).unwrap_or(590.0).max(470.0))
        .min_inner_size(670.0, 470.0).decorations(false).visible(false)
        .maximized(position.is_some_and(|p| p.maximized));
    if let Some(position) = position { builder = builder.position(position.x, position.y); }
    else { builder = builder.center(); }
    let ready = app.state::<window_ready::WindowReady>();
    let receiver = ready.register(&instance, "settings")?;
    let window = match builder.build() {
        Ok(window) => window,
        Err(error) => { ready.cancel(&instance); return Err(error.to_string()); }
    };
    if let Err(error) = operations.activate("settings", &instance) {
        ready.cancel(&instance);
        if let Err(cleanup) = window.destroy() { log::error!("无法清理设置窗口：{cleanup}"); }
        return Err(error);
    }
    if receiver.recv_timeout(Duration::from_secs(30)).is_err() {
        ready.cancel(&instance);
        if let Err(error) = window.destroy() { log::error!("无法清理未就绪的设置窗口：{error}"); }
        let _ = operations.remove("settings", &instance);
        return Err("等待设置窗口就绪超时。".into());
    }
    if let Err(error) = window.show() {
        if let Err(cleanup) = window.destroy() { log::error!("无法清理设置窗口：{cleanup}"); }
        let _ = operations.remove("settings", &instance);
        return Err(error.to_string());
    }
    if let Err(error) = window.unminimize().and_then(|_| window.set_focus()) {
        log::warn!("无法激活设置窗口：{error}");
    }
    Ok(())
}

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let menu = tauri::menu::MenuBuilder::new(app)
        .text("show", "JuJu")
        .text("settings", "设置")
        .separator()
        .text("exit", "退出")
        .build()?;
    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip("JuJu");

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder
        .on_menu_event(|app, event| {
            match tray_action(event.id().as_ref()) {
                Some(TrayAction::Show) => show_main(app),
                Some(TrayAction::Settings) => {
                    let app = app.clone();
                    std::thread::spawn(move || {
                        if let Err(error) = request_settings_window(&app, None) {
                            log::error!("无法打开设置窗口：{error}");
                        }
                    });
                }
                Some(TrayAction::Exit) => exit_app(app),
                None => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                open_main_from_tray(tray.app_handle());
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
        .filter(|label| !matches!(label.as_str(), "main" | "settings"))
        .cloned().collect();
    labels.sort();
    labels
}

#[derive(Debug, PartialEq, Eq)]
enum TrayAction { Show, Settings, Exit }

fn tray_action(id: &str) -> Option<TrayAction> {
    match id {
        "show" => Some(TrayAction::Show),
        "settings" => Some(TrayAction::Settings),
        "exit" => Some(TrayAction::Exit),
        _ => None,
    }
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
        || Ok(()),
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
    use super::{active_tool_shortcuts, should_keep_running_without_windows, tool_window_spec, tray_action, validate_closable_window_label, TrayAction};
    use std::collections::BTreeMap;

    #[test]
    fn registered_tool_windows_have_valid_fixed_specs() {
        for registration in super::tool_registry::TOOLS {
            let spec = tool_window_spec(registration.id).expect("registered tool needs a window spec");
            assert_eq!(spec.id, registration.id);
            assert!(spec.width >= spec.min_width && spec.height >= spec.min_height);
            assert!(spec.min_width > 0.0 && spec.min_height > 0.0);
        }
        assert_eq!(tool_window_spec("echohttp").unwrap().id, "echo");
        assert!(tool_window_spec("../settings").is_none());
        assert!(tool_window_spec("unknown").is_none());
    }

    #[test]
    fn settings_section_is_restricted_to_known_pages() {
        for section in ["general", "shortcuts", "storage", "display", "holidays", "updates", "json", "toto", "echo", "kairos"] {
            assert!(super::valid_settings_section(section));
        }
        assert!(!super::valid_settings_section("../settings"));
        assert!(!super::valid_settings_section("json&instance=other"));
        assert!(!super::valid_settings_section(""));
    }

    #[test]
    fn toto_history_is_an_independent_window_owned_by_toto() {
        let spec = tool_window_spec("toto-history").unwrap();
        assert_eq!(super::tool_window_owner_and_label(spec.id), ("toto", "toto-history".to_string()));
        assert_eq!((spec.width, spec.height, spec.min_width, spec.min_height), (1360.0, 841.0, 1200.0, 425.0));
        assert!(!spec.resizable);
        assert!(!spec.decorations);
        assert!(spec.icon.is_some());
        let toto = super::tool_registry::get("toto").unwrap();
        assert!((toto.owns_extra_window)("toto-history"));
        assert!(!(toto.owns_extra_window)("settings"));
    }

    #[test]
    fn reminder_slots_reuse_the_first_available_position() {
        let mut slots = std::collections::HashMap::new();
        assert_eq!(super::next_reminder_slot(&slots), 0);
        slots.insert("one".to_string(), (0, "first".to_string()));
        slots.insert("two".to_string(), (2, "second".to_string()));
        assert_eq!(super::next_reminder_slot(&slots), 1);
        slots.insert("three".to_string(), (1, "third".to_string()));
        slots.insert("four".to_string(), (3, "fourth".to_string()));
        assert_eq!(super::next_reminder_slot(&slots), 3);
    }

    #[test]
    fn disabled_tools_do_not_register_shortcuts_and_others_default_enabled() {
        let shortcuts = BTreeMap::from([
            ("toto".to_string(), "Alt+T".to_string()),
            ("json".to_string(), "Alt+J".to_string()),
            ("future".to_string(), "invalid++".to_string()),
        ]);
        let enabled = BTreeMap::from([("toto".to_string(), false)]);
        let active = active_tool_shortcuts(&shortcuts, &enabled);
        assert!(!active.contains_key("toto"));
        assert!(!active.contains_key("future"));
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
    fn native_tray_actions_match_menu_ids() {
        assert_eq!(tray_action("show"), Some(TrayAction::Show));
        assert_eq!(tray_action("settings"), Some(TrayAction::Settings));
        assert_eq!(tray_action("exit"), Some(TrayAction::Exit));
        assert_eq!(tray_action("unknown"), None);
    }

}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label().starts_with("toto-reminder-") {
                    api.prevent_close();
                    if let Err(error) = window.app_handle().emit_to(window.label(), "app:request-reminder-close", ()) {
                        log::error!("无法请求提醒窗口安全关闭 {}：{error}", window.label());
                    }
                } else if matches!(window.label(), "main" | "settings" | "toto" | "toto-history") || window.label().starts_with("tool-") || window.label().starts_with("toto-daily-") {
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
                if window.label() != "main"
                    && let Some(store) = window.app_handle().try_state::<WindowPositionStore>() {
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
                if window.label() != "main" && !window.is_maximized().unwrap_or(false)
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
                            show_main(app);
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
                                if let Err(error) = request_tool_window(&app, &tool) {
                                    let message = format!("无法通过快捷键打开工具 {tool}：{error}");
                                    if let Err(reason) = update_check::notify_issue(app.clone(), message) {
                                        log::error!("无法显示工具启动错误：{reason}");
                                    }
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
        .manage(window_ready::WindowReady::default())
        .manage(LauncherPositionStore::default())
        .manage(Arc::new(tray_open_gate::TrayOpenGate::default()))
        .manage(window_operations::WindowOperations::new(tool_registry::TOOLS.iter().map(|tool| {
            if tool.id == "toto" { "toto".to_string() } else { format!("tool-{}", tool.id) }
        }).chain(["main".to_string(), "settings".to_string(), "toto-history".to_string()])))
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
            set_pending_data_root,
            set_tool_enabled,
            schedule_demo_task,
            cancel_scheduled_task,
            hide_main_window,
            show_main_window,
            open_settings_window_command,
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
            open_registered_tool_window,
            complete_window_ready,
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

            if !settings.start_minimized { show_main(app.handle()); }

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
