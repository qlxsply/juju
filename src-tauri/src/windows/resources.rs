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
    needs_resume: bool,
    retry_at: Option<Instant>,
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

impl Policy {
    fn prewarm_limit(&self) -> usize {
        match self.mode {
            ResourceMode::Economy => 0,
            _ if !self.preload => 0,
            ResourceMode::Balanced => 1,
            ResourceMode::Performance => 2,
        }
    }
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
        for idle in pool.idle.values_mut() {
            idle.retry_at = None;
        }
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
                needs_resume: false,
                retry_at: None,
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
fn set_suspended(window: &WebviewWindow, suspend: bool) -> Result<(), String> {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL, ICoreWebView2_3, ICoreWebView2_19,
        },
        TrySuspendCompletedHandler,
    };
    use windows_core::Interface;
    let (send, receive) = std::sync::mpsc::channel();
    window
        .with_webview(move |view| {
            let apply = || unsafe {
                let controller = view.controller();
                let core = controller.CoreWebView2()?;
                let web = core.cast::<ICoreWebView2_3>()?;
                controller.SetIsVisible(!suspend)?;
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
                if !suspend {
                    web.Resume()?;
                    let mut suspended = Default::default();
                    web.IsSuspended(&mut suspended)?;
                    let _ = send.send(if suspended.as_bool() {
                        Err("WebView 仍处于挂起状态。".into())
                    } else {
                        Ok(())
                    });
                    return Ok(());
                }
                let done = send.clone();
                let callback =
                    TrySuspendCompletedHandler::create(Box::new(move |result, success| {
                        let _ = done.send(result.map_err(|e| e.to_string()).and_then(|_| {
                            success
                                .then_some(())
                                .ok_or_else(|| "WebView 拒绝挂起。".to_string())
                        }));
                        Ok(())
                    }));
                web.TrySuspend(&callback)
            };
            if let Err(error) = apply() {
                let _ = send.send(Err(error.to_string()));
            }
        })
        .map_err(|e| e.to_string())?;
    receive
        .recv_timeout(TICK)
        .map_err(|error| format!("等待 WebView 状态切换失败：{error}"))?
}

#[cfg(not(windows))]
fn set_suspended(_: &WebviewWindow, _: bool) -> Result<(), String> {
    Ok(())
}

pub fn resume(window: &WebviewWindow) -> Result<(), String> {
    let resources = window.state::<Resources>();
    resume_idle(&resources.pool, window.label(), || {
        set_suspended(window, false)
    })
}

fn resume_idle(
    pool: &Mutex<Pool>,
    label: &str,
    restore: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let state = pool.lock().map_err(|_| "资源状态不可用。")?;
    let Some(idle) = state.idle.get(label).filter(|w| w.needs_resume) else {
        return Ok(());
    };
    let candidate = idle.clone();
    drop(state);
    restore().map_err(|e| format!("无法恢复窗口，请重试：{e}"))?;
    let mut state = pool.lock().map_err(|_| "资源状态不可用。")?;
    state.current_idle(label, &candidate)?.needs_resume = false;
    log::debug!("已恢复闲置窗口 {label}");
    Ok(())
}

impl Pool {
    fn current_idle(
        &mut self,
        label: &str,
        candidate: &IdleWindow,
    ) -> Result<&mut IdleWindow, String> {
        self.idle
            .get_mut(label)
            .filter(|w| w.instance == candidate.instance && w.since == candidate.since)
            .ok_or_else(|| "窗口已恢复或发生变化。".into())
    }

    fn prewarmed(&self) -> usize {
        self.idle.values().filter(|w| w.prewarmed).count()
    }

    fn release(&self, window: &IdleWindow, pressure: Pressure) -> bool {
        self.policy.as_ref().is_some_and(|policy| {
            should_release(policy.mode, pressure, self.idle.len())
                || (window.prewarmed && self.prewarmed() > policy.prewarm_limit())
        })
    }

    fn next_prewarm(&self) -> Option<String> {
        let policy = self.policy.as_ref()?;
        if self.prewarmed() >= policy.prewarm_limit()
            || (policy.mode == ResourceMode::Balanced && self.idle.len() >= BALANCED_LIMIT)
        {
            return None;
        }
        policy
            .candidates
            .iter()
            .filter(|id| !self.attempted.contains(*id))
            .max_by_key(|id| self.uses.get(*id).copied().unwrap_or_default())
            .cloned()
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
        let resources = app.state::<Resources>();
        if !resources
            .pool
            .lock()
            .map_err(|_| "资源状态不可用。")?
            .release(candidate, pressure())
        {
            return Err("当前资源策略无需释放窗口。".into());
        }
        window.destroy().map_err(|e| e.to_string())?;
        operations.remove(label, &candidate.instance)?;
        forget(app, label, &candidate.instance);
        log::info!("释放闲置窗口 {label}");
    } else {
        let resources = app.state::<Resources>();
        resources
            .pool
            .lock()
            .map_err(|_| "资源状态不可用。")?
            .current_idle(label, candidate)?
            .needs_resume = true;
        if let Err(error) = set_suspended(&window, true) {
            resume(&window)?;
            return Err(error);
        }
        log::debug!("已挂起闲置窗口 {label}");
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
    let pool = resources.pool.lock().map_err(|_| "资源状态不可用。")?;
    let Some(policy) = &pool.policy else {
        return Ok(());
    };
    let suspend = pressure == Pressure::Limited || policy.mode == ResourceMode::Balanced;
    let now = Instant::now();
    let mut idle: Vec<_> = pool
        .idle
        .iter()
        .filter(|(_, w)| w.retry_at.is_none_or(|retry| now >= retry))
        .filter_map(|(label, w)| {
            let release = pool.release(w, pressure);
            (release || (suspend && !w.needs_resume && w.since.elapsed() >= IDLE))
                .then(|| (label.clone(), w.clone(), release))
        })
        .collect();
    drop(pool);
    idle.sort_by_key(|(_, w, release)| (!release, !w.prewarmed, w.since));
    for (label, window, release) in idle {
        if resources.stopped.load(Ordering::Acquire) {
            return Ok(());
        }
        match maintain(app, &label, &window, release) {
            Ok(()) => return Ok(()),
            Err(error) => {
                log::debug!("保留窗口 {label}：{error}");
                if let Ok(mut pool) = resources.pool.lock()
                    && let Ok(current) = pool.current_idle(&label, &window)
                {
                    current.retry_at = Some(Instant::now() + TICK * 2);
                }
            }
        }
    }
    let mut pool = resources.pool.lock().map_err(|_| "资源状态不可用。")?;
    if resources.stopped.load(Ordering::Acquire)
        || pressure != Pressure::Normal
        || Instant::now() < *cool_until
        || pool.last_open.is_some_and(|t| t.elapsed() < TICK)
    {
        return Ok(());
    }
    if let Some(id) = pool.next_prewarm() {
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
            if let Err(error) = save_usage(&resources.pool, |bytes| {
                file_io::write_atomic(&path, bytes).map_err(|e| e.to_string())
            }) {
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

fn save_usage(
    pool: &Mutex<Pool>,
    write: impl FnOnce(Vec<u8>) -> Result<(), String>,
) -> Result<(), String> {
    let uses = {
        let pool = pool.lock().map_err(|_| "资源状态不可用。")?;
        if !pool.dirty {
            return Ok(());
        }
        pool.uses.clone()
    };
    write(serde_json::to_vec(&uses).map_err(|e| e.to_string())?)?;
    let mut pool = pool.lock().map_err(|_| "资源状态不可用。")?;
    pool.dirty = pool.uses != uses;
    Ok(())
}

pub fn stop(app: &AppHandle) {
    app.state::<Resources>()
        .stopped
        .store(true, Ordering::Release);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn idle(prewarmed: bool) -> IdleWindow {
        IdleWindow {
            instance: "first".into(),
            since: Instant::now() - IDLE,
            prewarmed,
            needs_resume: false,
            retry_at: None,
        }
    }

    #[test]
    fn policy_changes_trim_only_surplus_prewarmed_windows() {
        let mut pool = Pool::default();
        pool.idle.insert("json".into(), idle(true));
        pool.idle.insert("toto".into(), idle(true));
        pool.policy = Some(Policy {
            mode: ResourceMode::Performance,
            preload: true,
            candidates: vec![],
        });
        assert!(!pool.release(&pool.idle["json"], Pressure::Normal));
        pool.policy.as_mut().unwrap().mode = ResourceMode::Balanced;
        assert!(pool.release(&pool.idle["json"], Pressure::Normal));
        pool.idle.insert("json".into(), idle(false));
        assert!(!pool.release(&pool.idle["toto"], Pressure::Normal));
        pool.policy.as_mut().unwrap().preload = false;
        assert!(pool.release(&pool.idle["toto"], Pressure::Normal));
        assert!(!pool.release(&pool.idle["json"], Pressure::Normal));
        pool.policy.as_mut().unwrap().mode = ResourceMode::Performance;
        assert!(pool.release(&pool.idle["toto"], Pressure::Normal));
        assert!(!pool.release(&pool.idle["json"], Pressure::Normal));
    }

    #[test]
    fn deferred_window_allows_prewarm_and_replacement_rejects_old_callback() {
        let mut pool = Pool::default();
        let mut busy = idle(false);
        busy.retry_at = Some(Instant::now() + TICK);
        pool.idle.insert("toto".into(), busy.clone());
        pool.policy = Some(Policy {
            mode: ResourceMode::Balanced,
            preload: true,
            candidates: vec!["json".into()],
        });
        assert_eq!(pool.next_prewarm().as_deref(), Some("json"));
        pool.current_idle("toto", &busy).unwrap().instance = "second".into();
        assert!(pool.current_idle("toto", &busy).is_err());
    }

    #[test]
    fn failed_resume_can_retry_and_cannot_clear_a_new_instance() {
        let pool = Mutex::new(Pool::default());
        let mut window = idle(false);
        window.needs_resume = true;
        pool.lock().unwrap().idle.insert("json".into(), window);
        assert!(resume_idle(&pool, "json", || Err("Resume failed".into())).is_err());
        assert!(pool.lock().unwrap().idle["json"].needs_resume);
        assert!(
            resume_idle(&pool, "json", || {
                pool.lock().unwrap().idle.get_mut("json").unwrap().instance = "new".into();
                Ok(())
            })
            .is_err()
        );
        assert!(pool.lock().unwrap().idle["json"].needs_resume);
        resume_idle(&pool, "json", || Ok(())).unwrap();
        assert!(!pool.lock().unwrap().idle["json"].needs_resume);
        resume_idle(&pool, "json", || panic!("already resumed")).unwrap();
    }

    #[test]
    fn usage_write_retries_failure_and_preserves_concurrent_updates() {
        let pool = Mutex::new(Pool {
            dirty: true,
            ..Pool::default()
        });
        assert!(save_usage(&pool, |_| Err("write failed".into())).is_err());
        assert!(pool.lock().unwrap().dirty);
        save_usage(&pool, |_| {
            pool.lock().unwrap().uses.insert("json".into(), 1);
            Ok(())
        })
        .unwrap();
        assert!(pool.lock().unwrap().dirty);
        save_usage(&pool, |bytes| {
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&bytes).unwrap()["json"],
                1
            );
            Ok(())
        })
        .unwrap();
        assert!(!pool.lock().unwrap().dirty);
    }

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
