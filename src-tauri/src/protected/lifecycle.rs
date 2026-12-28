use super::*;
use std::sync::OnceLock;
use windows_sys::Win32::{
    Foundation::HWND,
    System::RemoteDesktop::*,
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::*,
    },
};

static APP: OnceLock<AppHandle> = OnceLock::new();

pub fn invalidate(app: &AppHandle, reason: &'static str) {
    let Some(state) = app.try_state::<Documents>() else {
        return;
    };
    let expired = state.epoch.fetch_add(1, Ordering::AcqRel);
    let _ = state.clear(app, None);
    if let Ok(mut lib) = state.library.try_lock() {
        state.close_inner(app, &mut lib, reason);
    } else {
        let app = app.clone();
        std::thread::spawn(move || {
            let state = app.state::<Documents>();
            if let Ok(mut lib) = state.library.lock()
                && lib.document.as_ref().is_none_or(|doc| doc.epoch <= expired)
            {
                state.close_inner(&app, &mut lib, reason)
            }
        });
    }
}

unsafe extern "system" fn events(
    hwnd: HWND,
    msg: u32,
    w: usize,
    l: isize,
    id: usize,
    _: usize,
) -> isize {
    unsafe {
        if let Some(app) = APP.get() {
            match msg {
                WM_WTSSESSION_CHANGE
                    if matches!(
                        w as u32,
                        WTS_SESSION_LOCK
                            | WTS_CONSOLE_DISCONNECT
                            | WTS_REMOTE_DISCONNECT
                            | WTS_SESSION_LOGOFF
                    ) =>
                {
                    invalidate(app, "systemLock")
                }
                WM_POWERBROADCAST if w as u32 == PBT_APMSUSPEND => invalidate(app, "sleep"),
                WM_NCDESTROY => {
                    WTSUnRegisterSessionNotification(hwnd);
                    RemoveWindowSubclass(hwnd, Some(events), id);
                }
                _ => {}
            }
        }
        DefSubclassProc(hwnd, msg, w, l)
    }
}

pub fn install(webview: &tauri::Webview) {
    if !owner(webview.label()) {
        return;
    }
    let app = webview.app_handle().clone();
    if let Ok(hwnd) = webview.window().hwnd() {
        unsafe {
            if SetWindowSubclass(hwnd.0, Some(events), 1, 0) == 0
                || WTSRegisterSessionNotification(hwnd.0, 0) == 0
            {
                log::error!("protected system notification unavailable")
            }
        }
    }
    let _ = webview.with_webview(move |view| unsafe {
        use webview2_com::{NavigationStartingEventHandler, ProcessFailedEventHandler};
        if let Ok(core) = view.controller().CoreWebView2() {
            let mut token = 0;
            let reload = app.clone();
            let _ = core.add_NavigationStarting(
                &NavigationStartingEventHandler::create(Box::new(move |_, _| {
                    invalidate(&reload, "reload");
                    Ok(())
                })),
                &mut token,
            );
            let _ = core.add_ProcessFailed(
                &ProcessFailedEventHandler::create(Box::new(move |_, _| {
                    invalidate(&app, "crash");
                    Ok(())
                })),
                &mut token,
            );
            if let Ok(settings) = core.Settings() {
                let _ = settings.SetAreDefaultContextMenusEnabled(false);
            }
        }
    });
}

pub fn start(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

pub fn watch(app: &AppHandle) {
    app.state::<Documents>().watcher.get_or_init(|| {
        let app = app.clone();
        std::thread::spawn(move || {
            loop {
                let state = app.state::<Documents>();
                let mut active = true;
                if let Ok(mut clip) = state.clip.try_lock() {
                    clip.tick(&app, false, None);
                    active = clip.active();
                }
                let Some(policy) = state.library.try_lock().ok().and_then(|lib| {
                    lib.document
                        .as_ref()
                        .map(|doc| doc.policy)
                        .filter(|p| p.lock_on_blur || p.lock_on_minimize)
                }) else {
                    if active {
                        std::thread::park_timeout(Duration::from_millis(100))
                    } else {
                        std::thread::park()
                    }
                    continue;
                };
                if let Some(window) = app.get_webview_window(&format!(
                    "builtin:{}:{}",
                    profile().tool,
                    profile().view
                )) {
                    if policy.lock_on_minimize && window.is_minimized().unwrap_or(false) {
                        invalidate(&app, "minimize")
                    } else if policy.lock_on_blur && !window.is_focused().unwrap_or(true) {
                        invalidate(&app, "blur")
                    }
                }
                std::thread::park_timeout(Duration::from_millis(if active { 100 } else { 500 }));
            }
        })
        .thread()
        .clone()
    });
}
