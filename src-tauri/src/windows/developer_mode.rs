use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
    mpsc,
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use webview2_com::{
    AcceleratorKeyPressedEventHandler,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, COREWEBVIEW2_PHYSICAL_KEY_STATUS,
        ICoreWebView2AcceleratorKeyPressedEventArgs, ICoreWebView2Controller,
    },
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyState, VK_CONTROL, VK_F12, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
};

#[derive(Clone)]
pub(crate) struct DeveloperMode(Arc<AtomicBool>);

impl DeveloperMode {
    pub fn new(enabled: bool) -> Self {
        Self(Arc::new(AtomicBool::new(enabled)))
    }

    pub fn enabled(&self) -> bool {
        self.0.load(Ordering::Acquire)
    }

    fn update_permissions(&self, controller: &ICoreWebView2Controller) -> windows_core::Result<()> {
        unsafe {
            controller
                .CoreWebView2()?
                .Settings()?
                .SetAreDevToolsEnabled(self.enabled())
        }
    }

    pub fn configure(&self, controller: &ICoreWebView2Controller) -> windows_core::Result<()> {
        self.update_permissions(controller)?;
        let mode = self.clone();
        let handler =
            AcceleratorKeyPressedEventHandler::create(Box::new(move |controller, args| {
                if let (Some(controller), Some(args)) = (controller, args)
                    && let Err(error) = mode.handle_key(&controller, &args)
                {
                    log::warn!("处理开发者工具快捷键失败：{error}");
                }
                Ok(())
            }));
        let mut token = 0;
        unsafe { controller.add_AcceleratorKeyPressed(&handler, &mut token) }
    }

    fn handle_key(
        &self,
        controller: &ICoreWebView2Controller,
        args: &ICoreWebView2AcceleratorKeyPressedEventArgs,
    ) -> windows_core::Result<()> {
        let mut key = 0;
        let mut kind = Default::default();
        unsafe {
            args.VirtualKey(&mut key)?;
            args.KeyEventKind(&mut kind)?;
        }
        if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
            || !is_reserved_f12(key, |code| unsafe { GetKeyState(code.into()) < 0 })
        {
            return Ok(());
        }
        unsafe {
            args.SetHandled(true)?;
            let mut status = COREWEBVIEW2_PHYSICAL_KEY_STATUS::default();
            args.PhysicalKeyStatus(&mut status)?;
            if self.opens_devtools(status.WasKeyDown.as_bool()) {
                controller.CoreWebView2()?.OpenDevToolsWindow()?;
            }
        }
        Ok(())
    }

    fn opens_devtools(&self, repeated: bool) -> bool {
        self.enabled() && !repeated
    }
}

fn is_reserved_f12(key: u32, pressed: impl Fn(u16) -> bool) -> bool {
    key == u32::from(VK_F12)
        && ![VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN]
            .into_iter()
            .any(pressed)
}

const PERMISSION_SYNC_TIMEOUT: Duration = Duration::from_secs(2);

pub(crate) fn apply(app: &AppHandle, enabled: bool) -> Vec<String> {
    let mode = app.state::<DeveloperMode>();
    mode.0.store(enabled, Ordering::Release);
    let mut pending = Vec::new();
    for window in app.webview_windows().into_values() {
        let mode = mode.inner().clone();
        let (sender, receiver) = mpsc::channel();
        pending.push((window.label().to_owned(), receiver));
        if let Err(error) = window.with_webview(move |view| {
            let result = mode
                .update_permissions(&view.controller())
                .map_err(|error| error.to_string());
            let _ = sender.send(result);
        }) {
            log::warn!("无法访问窗口 {}：{error}", window.label());
        }
    }
    unsynced_windows(pending, PERMISSION_SYNC_TIMEOUT)
}

fn unsynced_windows(
    pending: Vec<(String, mpsc::Receiver<Result<(), String>>)>,
    timeout: Duration,
) -> Vec<String> {
    let deadline = Instant::now() + timeout;
    let mut failed = Vec::new();
    for (label, receiver) in pending {
        let result = receiver.recv_timeout(deadline.saturating_duration_since(Instant::now()));
        let error = match result {
            Ok(Ok(())) => continue,
            Ok(Err(error)) => error,
            Err(error) => error.to_string(),
        };
        log::warn!("窗口 {label} 未确认开发者工具权限：{error}");
        failed.push(label);
    }
    failed
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{VK_C, VK_I};

    #[test]
    fn permission_sync_reports_failures_and_timeouts() {
        let (ok, first) = mpsc::channel();
        let (error, second) = mpsc::channel();
        let (_busy, third) = mpsc::channel();
        let (closed, fourth) = mpsc::channel();
        ok.send(Ok(())).unwrap();
        error.send(Err("failed".to_string())).unwrap();
        drop(closed);
        let pending = vec![
            ("ok".into(), first),
            ("error".into(), second),
            ("busy".into(), third),
            ("closed".into(), fourth),
        ];
        assert_eq!(
            unsynced_windows(pending, Duration::ZERO),
            ["error", "busy", "closed"]
        );
    }

    #[test]
    fn only_unmodified_f12_opens_devtools_in_developer_mode() {
        let mode = DeveloperMode::new(true);
        let window = mode.clone();
        assert!(is_reserved_f12(VK_F12.into(), |_| false));
        assert!(window.opens_devtools(false));
        assert!(!window.opens_devtools(true));
        for modifier in [VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN] {
            assert!(!is_reserved_f12(VK_F12.into(), |key| key == modifier));
        }
        for key in [VK_I, VK_C] {
            assert!(!is_reserved_f12(key.into(), |key| matches!(
                key,
                VK_CONTROL | VK_SHIFT
            )));
        }
        mode.0.store(false, Ordering::Release);
        assert!(!window.opens_devtools(false));
        assert!(is_reserved_f12(VK_F12.into(), |_| false));
    }
}
