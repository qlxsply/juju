use super::{tool_close::ToolCloseChecks, tool_windows, window_operations::WindowOperations};
use crate::{
    config::settings::{AppSettings, ResourceMode},
    filesystem::file_io,
    registry::builtin_tools,
    runtime::app_paths::AppPaths,
};
use std::{
    collections::{HashMap, HashSet},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, WebviewWindow};

const TICK: Duration = Duration::from_secs(5);
const IDLE: Duration = Duration::from_secs(60);
const BALANCED_LIMIT: usize = 2;

#[derive(Clone)]
struct IdleWindow {
    instance: String,
    since: Instant,
    prewarmed: bool,
    suspended: bool,
}

#[derive(Default)]
struct Pool {
    idle: HashMap<String, IdleWindow>,
    policy: Option<Policy>,
    attempted: HashSet<String>,
    uses: HashMap<String, u32>,
    dirty: bool,
    last_open: Option<Instant>,
}

#[derive(PartialEq)]
struct Policy {
    mode: ResourceMode,
    preload: bool,
    candidates: Vec<String>,
}

#[derive(Default)]
pub(crate) struct Resources {
    pool: Mutex<Pool>,
    stopped: AtomicBool,
}

pub fn configure(app: &AppHandle, settings: &AppSettings) {
    let policy = Policy {
        mode: settings.resource_mode,
        preload: settings.prewarm_tools,
        candidates: builtin_tools::TOOLS
            .iter()
            .filter(|tool| {
                settings.tool_enabled.get(&tool.id) != Some(&false)
                    && tool
                        .windows
                        .get("main")
                        .is_some_and(|spec| spec.prewarm && spec.evictable)
            })
            .map(|tool| tool.id.clone())
            .collect(),
    };
    let resources = app.state::<Resources>();
    if let Ok(mut pool) = resources.pool.lock()
        && pool.policy.as_ref() != Some(&policy)
    {
        pool.attempted.clear();
        pool.policy = Some(policy);
    }
}

pub fn retained(window: &WebviewWindow, instance: &str, prewarmed: bool) {
    if !builtin_tools::window_spec(window.label())
        .is_some_and(|spec| spec.evictable && !spec.temporary)
    {
        return;
    }
    if let Ok(mut pool) = window.state::<Resources>().pool.lock() {
        pool.idle.insert(
            window.label().into(),
            IdleWindow {
                instance: instance.into(),
                since: Instant::now(),
                prewarmed,
                suspended: false,
            },
        );
    }
}

pub fn forget(app: &AppHandle, label: &str, instance: &str) {
    if let Ok(mut pool) = app.state::<Resources>().pool.lock()
        && pool.idle.get(label).is_some_and(|w| w.instance == instance)
    {
        pool.idle.remove(label);
    }
}

pub fn activated(window: &WebviewWindow) {
    if let Ok(mut pool) = window.state::<Resources>().pool.lock() {
        pool.idle.remove(window.label());
        pool.last_open = Some(Instant::now());
        if let Some((id, "main")) = builtin_tools::window_identity(window.label()) {
            let count = pool.uses.entry(id.into()).or_default();
            *count = count.saturating_add(1);
            pool.dirty = true;
            pool.attempted.insert(id.into());
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Pressure {
    Normal,
    Limited,
    Low,
    Unknown,
}

fn pressure_for(total: u64, available: u64, commit: u64) -> Pressure {
    let reserve = (total / 20).clamp(512 << 20, 2 << 30);
    let headroom = available.min(commit);
    if headroom < reserve {
        Pressure::Low
    } else if headroom < reserve * 2 {
        Pressure::Limited
    } else {
        Pressure::Normal
    }
}

#[cfg(windows)]
fn pressure() -> Pressure {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status = MEMORYSTATUSEX {
        dwLength: size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    if unsafe { GlobalMemoryStatusEx(&mut status) } == 0 {
        return Pressure::Unknown;
    }
    pressure_for(
        status.ullTotalPhys,
        status.ullAvailPhys,
        status.ullAvailPageFile,
    )
}

#[cfg(not(windows))]
fn pressure() -> Pressure {
    Pressure::Unknown
}

#[cfg(windows)]
fn set_suspended(window: &WebviewWindow, target: Option<IdleWindow>) {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL, ICoreWebView2_3, ICoreWebView2_19,
        },
        TrySuspendCompletedHandler,
    };
    use windows_core::Interface;
    let app = window.app_handle().clone();
    let label = window.label().to_owned();
    if let Err(error) = window.with_webview(move |view| unsafe {
        let suspend = target.is_some();
        if let Err(error) = view.controller().SetIsVisible(!suspend) {
            log::warn!("调整 WebView 可见状态失败：{error}");
        }
        let Ok(core) = view.controller().CoreWebView2() else {
            return;
        };
        if let Ok(memory) = core.cast::<ICoreWebView2_19>() {
            let level = if suspend {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
            } else {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
            };
            if let Err(error) = memory.SetMemoryUsageTargetLevel(level) {
                log::debug!("调整窗口内存目标失败：{error}");
            }
        }
        let Ok(web) = core.cast::<ICoreWebView2_3>() else {
            return;
        };
        let Some(target) = target else {
            if let Err(error) = web.Resume() {
                log::warn!("恢复窗口失败：{error}");
            }
            return;
        };
        let restore = web.clone();
        let callback = TrySuspendCompletedHandler::create(Box::new(move |result, success| {
            if result.is_ok() && success {
                let resources = app.state::<Resources>();
                let mut pool = resources.pool.lock().ok();
                if let Some(idle) = pool.as_mut().and_then(|pool| pool.idle.get_mut(&label))
                    && idle.instance == target.instance
                    && idle.since == target.since
                    && !app.state::<ToolCloseChecks>().is_busy()
                {
                    idle.suspended = true;
                } else {
                    drop(pool);
                    restore.Resume()?;
                }
            }
            Ok(())
        }));
        if let Err(error) = web.TrySuspend(&callback) {
            log::debug!("挂起窗口失败：{error}");
        }
    }) {
        log::warn!("无法调度窗口资源操作：{error}");
    }
}

#[cfg(not(windows))]
fn set_suspended(_: &WebviewWindow, _: Option<IdleWindow>) {}

pub fn resume(window: &WebviewWindow) {
    let resources = window.state::<Resources>();
    if let Ok(mut pool) = resources.pool.lock()
        && let Some(idle) = pool.idle.get_mut(window.label())
    {
        idle.suspended = false;
        drop(pool);
        set_suspended(window, None);
    }
}

fn maintain(
    app: &AppHandle,
    label: &str,
    candidate: &IdleWindow,
    release: bool,
) -> Result<(), String> {
    let checks = app.state::<ToolCloseChecks>();
    let _lease = checks.begin_creation()?;
    let operations = app.state::<WindowOperations>();
    let lock = operations.lock_for(label).ok_or("未知窗口。")?;
    let _guard = lock.try_lock().map_err(|_| "窗口正在切换。")?;
    let window = app.get_webview_window(label).ok_or("窗口已关闭。")?;
    let idle = || -> Result<bool, String> {
        Ok(operations.is_current(label, &candidate.instance)?
            && !window.is_visible().map_err(|e| e.to_string())?
            && app
                .state::<Resources>()
                .pool
                .lock()
                .map_err(|_| "资源状态不可用。")?
                .idle
                .get(label)
                .is_some_and(|w| w.since == candidate.since && w.instance == candidate.instance))
    };
    if !idle()? {
        return Err("窗口已恢复或发生变化。".into());
    }
    if !checks.check_window(app, label, "evict")? || !idle()? {
        return Err("窗口有未保存内容或正在执行任务，已保留。".into());
    }
    if release {
        window.destroy().map_err(|e| e.to_string())?;
        operations.remove(label, &candidate.instance)?;
        forget(app, label, &candidate.instance);
        log::info!("释放闲置窗口 {label}");
    } else {
        set_suspended(&window, Some(candidate.clone()));
    }
    Ok(())
}

fn should_release(mode: ResourceMode, pressure: Pressure, count: usize) -> bool {
    mode == ResourceMode::Economy
        || pressure == Pressure::Low
        || (mode == ResourceMode::Balanced && count > BALANCED_LIMIT)
}

fn tick(app: &AppHandle, cool_until: &mut Instant) -> Result<(), String> {
    if !app.state::<ToolCloseChecks>().is_idle() {
        return Ok(());
    }
    let pressure = pressure();
    if pressure != Pressure::Normal {
        *cool_until = Instant::now() + IDLE;
    }
    let resources = app.state::<Resources>();
    let mut pool = resources.pool.lock().map_err(|_| "资源状态不可用。")?;
    let Some(policy) = &pool.policy else {
        return Ok(());
    };
    let count = pool.idle.len();
    let release = should_release(policy.mode, pressure, count);
    let suspend = pressure == Pressure::Limited || policy.mode == ResourceMode::Balanced;
    let mut idle: Vec<_> = pool
        .idle
        .iter()
        .filter(|(_, w)| release || (suspend && !w.suspended && w.since.elapsed() >= IDLE))
        .map(|(label, w)| (label.clone(), w.clone()))
        .collect();
    if !idle.is_empty() {
        drop(pool);
        idle.sort_by_key(|(_, w)| (!w.prewarmed, w.since));
        for (label, window) in idle {
            if resources.stopped.load(Ordering::Acquire) {
                break;
            }
            match maintain(app, &label, &window, release) {
                Ok(()) => break,
                Err(error) => log::debug!("保留窗口 {label}：{error}"),
            }
        }
        return Ok(());
    }
    if !policy.preload
        || policy.mode == ResourceMode::Economy
        || Instant::now() < *cool_until
        || pool.last_open.is_some_and(|t| t.elapsed() < TICK)
    {
        return Ok(());
    }
    let limit = if policy.mode == ResourceMode::Performance {
        BALANCED_LIMIT
    } else {
        1
    };
    if pool.idle.values().filter(|window| window.prewarmed).count() >= limit
        || (policy.mode == ResourceMode::Balanced && count >= BALANCED_LIMIT)
    {
        return Ok(());
    }
    let next = policy
        .candidates
        .iter()
        .filter(|id| !pool.attempted.contains(*id))
        .max_by_key(|id| pool.uses.get(*id).copied().unwrap_or_default())
        .cloned();
    if let Some(id) = next {
        pool.attempted.insert(id.clone());
        drop(pool);
        tool_windows::open(
            app,
            &id,
            "main",
            None,
            None,
            None,
            tool_windows::OpenIntent::Prewarm,
        )?;
    }
    Ok(())
}

pub fn start(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let resources = app.state::<Resources>();
        let path = app.state::<AppPaths>().cache_dir().join("tool-usage.json");
        if let Ok(Some(bytes)) = file_io::read_regular_limited(&path, 64 * 1024)
            && let Ok(uses) = serde_json::from_slice::<HashMap<String, u32>>(&bytes)
            && let Ok(mut pool) = resources.pool.lock()
        {
            for (id, count) in uses {
                if builtin_tools::get(&id).is_some() {
                    let current = pool.uses.entry(id).or_default();
                    *current = current.saturating_add(count.div_ceil(2));
                }
            }
        }
        let mut cool_until = Instant::now();
        loop {
            std::thread::sleep(TICK);
            if resources.stopped.load(Ordering::Acquire) {
                break;
            }
            let snapshot =
                resources.pool.lock().ok().and_then(|mut pool| {
                    std::mem::take(&mut pool.dirty).then(|| pool.uses.clone())
                });
            if let Some(uses) = snapshot
                && let Ok(bytes) = serde_json::to_vec(&uses)
                && let Err(error) = file_io::write_atomic(&path, bytes)
            {
                log::warn!("保存工具使用计数失败：{error}");
            }
            if app.get_webview_window("main").is_some()
                && let Err(error) = tick(&app, &mut cool_until)
            {
                log::debug!("资源调度跳过本轮：{error}");
            }
        }
    });
}

pub fn stop(app: &AppHandle) {
    app.state::<Resources>()
        .stopped
        .store(true, Ordering::Release);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn performance_only_reclaims_under_pressure() {
        for pressure in [Pressure::Normal, Pressure::Limited, Pressure::Unknown] {
            assert!(!should_release(ResourceMode::Performance, pressure, 100));
        }
        assert!(should_release(ResourceMode::Performance, Pressure::Low, 1));
        assert!(should_release(ResourceMode::Economy, Pressure::Normal, 1));
        assert!(!should_release(
            ResourceMode::Balanced,
            Pressure::Normal,
            BALANCED_LIMIT
        ));
        assert!(should_release(
            ResourceMode::Balanced,
            Pressure::Normal,
            BALANCED_LIMIT + 1
        ));
    }

    #[test]
    fn memory_reserve_accounts_for_commit_and_physical_headroom() {
        let gb = 1 << 30;
        assert_eq!(pressure_for(8 * gb, gb / 4, gb), Pressure::Low);
        assert_eq!(pressure_for(64 * gb, 10 * gb, gb), Pressure::Low);
        assert_eq!(pressure_for(64 * gb, 3 * gb, 8 * gb), Pressure::Limited);
        assert_eq!(pressure_for(128 * gb, 5 * gb, 8 * gb), Pressure::Normal);
    }
}
