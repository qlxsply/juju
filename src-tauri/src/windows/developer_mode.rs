use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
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
            || !self.opens_devtools(key, |code| unsafe { GetKeyState(code.into()) < 0 })
        {
            return Ok(());
        }
        unsafe {
            let mut status = COREWEBVIEW2_PHYSICAL_KEY_STATUS::default();
            args.PhysicalKeyStatus(&mut status)?;
            args.SetHandled(true)?;
            if !status.WasKeyDown.as_bool() {
                controller.CoreWebView2()?.OpenDevToolsWindow()?;
            }
        }
        Ok(())
    }

    fn opens_devtools(&self, key: u32, pressed: impl Fn(u16) -> bool) -> bool {
        key == u32::from(VK_F12)
            && self.enabled()
            && ![VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN]
                .into_iter()
                .any(pressed)
    }
}

pub(crate) fn apply(app: &AppHandle, enabled: bool) {
    let mode = app.state::<DeveloperMode>();
    mode.0.store(enabled, Ordering::Release);
    for window in app.webview_windows().into_values() {
        let mode = mode.inner().clone();
        if let Err(error) = window.with_webview(move |view| {
            if let Err(error) = mode.update_permissions(&view.controller()) {
                log::warn!("更新开发者工具权限失败：{error}");
            }
        }) {
            log::warn!("无法访问窗口 {}：{error}", window.label());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{VK_C, VK_I};

    #[test]
    fn only_unmodified_f12_opens_devtools_in_developer_mode() {
        let mode = DeveloperMode::new(true);
        let window = mode.clone();
        assert!(window.opens_devtools(VK_F12.into(), |_| false));
        for modifier in [VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN] {
            assert!(!window.opens_devtools(VK_F12.into(), |key| key == modifier));
        }
        for key in [VK_I, VK_C] {
            assert!(!window.opens_devtools(key.into(), |key| matches!(key, VK_CONTROL | VK_SHIFT)));
        }
        mode.0.store(false, Ordering::Release);
        assert!(!window.opens_devtools(VK_F12.into(), |_| false));
    }
}
