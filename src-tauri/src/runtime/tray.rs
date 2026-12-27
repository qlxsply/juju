use super::{shutdown::exit_app, tray_open_gate};
use crate::{
    runtime::app_environment::ENV,
    windows::management::{
        ensure_main_window_with_policy, request_settings_window, show_main_from,
    },
};
use std::sync::Arc;
use tauri::AppHandle;
use tauri::Manager;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

fn open_main_from_tray(app: &AppHandle) {
    let gate = app
        .state::<Arc<tray_open_gate::TrayOpenGate>>()
        .inner()
        .clone();
    let Some(lease) = gate.try_begin() else {
        return;
    };
    let app = app.clone();
    std::thread::spawn(move || {
        let _lease = lease;
        let started = std::time::Instant::now();
        if let Err(error) = ensure_main_window_with_policy(&app, false) {
            log::error!("无法从托盘打开主界面：{error}");
            return;
        }
        crate::logging::Trace::root("launcher", "launcher.show", "tray").event(
            log::Level::Info,
            "windows",
            "launcher.tray",
            "托盘唤醒",
            serde_json::json!({"totalMs": started.elapsed().as_millis()}),
        );
    });
}

pub(crate) fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let menu = tauri::menu::MenuBuilder::new(app)
        .text("show", ENV.title("JuJu"))
        .text("settings", "设置")
        .separator()
        .text("exit", "退出")
        .build()?;
    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip(ENV.title("JuJu"));

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder
        .on_menu_event(|app, event| match tray_action(event.id().as_ref()) {
            Some(TrayAction::Show) => show_main_from(app, "user"),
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

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum TrayAction {
    Show,
    Settings,
    Exit,
}

pub(crate) fn tray_action(id: &str) -> Option<TrayAction> {
    match id {
        "show" => Some(TrayAction::Show),
        "settings" => Some(TrayAction::Settings),
        "exit" => Some(TrayAction::Exit),
        _ => None,
    }
}
