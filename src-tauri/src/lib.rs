mod background;
mod config;
mod database;
mod filesystem;
mod logging;
#[cfg(windows)]
mod protected;
mod registry;
mod runtime;
mod service_error;
mod system;
mod windows;

use config::{
    SETTINGS_TRANSACTION_LOCK, commands, config_reconcile::Owner, settings::AppSettings, shortcuts,
    unified_config,
};
use database::mysql;
use filesystem::{external_files, tool_directories, tool_documents, tool_file_transfer};
use registry::builtin_tools;
#[cfg(windows)]
pub use runtime::uninstall_data::clear_local_data_on_uninstall;
use runtime::{
    activation, app_environment::ENV, app_paths, shutdown, tray, tray_open_gate, update_check,
};
use system::clock;
pub use system::holidays;
use windows::{management, tool_close, tool_windows, window_operations, window_ready};

#[cfg(windows)]
use management::configure_webview2;
use management::{
    LauncherPositionStore, WindowPosition, WindowPositionStore, request_tool_window, show_main,
    show_main_from,
};
#[cfg(test)]
use management::{valid_settings_section, validate_closable_window_label};
use shortcuts::{LauncherShortcutStatus, ShortcutCapture, shortcut_policy, shortcuts_match};
#[cfg(test)]
use shortcuts::{filter_conflicting_globals, reconcile_registrations, update_shortcut_capture};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, WindowEvent};
use tauri_plugin_autostart::ManagerExt as AutostartManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tray::build_tray;
#[cfg(test)]
use tray::{TrayAction, tray_action};

#[cfg(test)]
mod tool_activation_tests {
    use super::{
        Owner, TrayAction, should_keep_running_without_windows, tray_action,
        validate_closable_window_label,
    };
    use std::collections::BTreeMap;

    #[test]
    fn global_conflicts_are_filtered_without_changing_configuration() {
        let tools = BTreeMap::from([
            ("json".to_string(), "Alt+Q".to_string()),
            ("toto".to_string(), "Alt+Q".to_string()),
        ]);
        let enabled = BTreeMap::new();
        let active = super::filter_conflicting_globals("Ctrl+Shift+L", &tools, &enabled, &[]);
        assert_eq!(
            active,
            BTreeMap::from([(Owner::App, "Ctrl+Shift+L".into())])
        );
        let tools = BTreeMap::from([
            ("json".to_string(), "Alt+Q".to_string()),
            ("toto".to_string(), "Alt+T".to_string()),
        ]);
        let active =
            super::filter_conflicting_globals("Ctrl+Shift+L", &tools, &enabled, &["Alt+Q".into()]);
        assert!(active.contains_key(&Owner::App));
        assert!(!active.contains_key(&Owner::Tool("json".into())));
        assert_eq!(
            active.get(&Owner::Tool("toto".into())).map(String::as_str),
            Some("Alt+T")
        );
        assert_eq!(tools.get("json").map(String::as_str), Some("Alt+Q"));
    }

    #[test]
    fn stale_capture_session_cannot_cancel_a_new_one() {
        let mut current = None;
        super::update_shortcut_capture(&mut current, true, "old".into());
        super::update_shortcut_capture(&mut current, true, "new".into());
        super::update_shortcut_capture(&mut current, false, "old".into());
        assert_eq!(current.as_deref(), Some("new"));
        super::update_shortcut_capture(&mut current, false, "new".into());
        assert_eq!(current, None);
    }

    #[test]
    fn settings_section_is_restricted_to_known_pages() {
        for section in [
            "general",
            "resources",
            "shortcuts",
            "storage",
            "display",
            "holidays",
            "updates",
            "toto",
            "json",
            "mysql",
            "design-system",
        ] {
            assert!(super::valid_settings_section(section));
        }
        assert!(!super::valid_settings_section("../settings"));
        assert!(!super::valid_settings_section("json&instance=other"));
        assert!(!super::valid_settings_section(""));
    }

    #[test]
    fn disabled_tools_do_not_register_shortcuts_and_others_default_enabled() {
        let shortcuts = BTreeMap::from([
            ("toto".to_string(), "Alt+T".to_string()),
            ("json".to_string(), "Alt+J".to_string()),
            ("future".to_string(), "invalid++".to_string()),
        ]);
        let enabled = BTreeMap::from([("toto".to_string(), false)]);
        let active = super::filter_conflicting_globals("Ctrl+Alt+Space", &shortcuts, &enabled, &[]);
        assert!(!active.contains_key(&Owner::Tool("toto".into())));
        assert!(!active.contains_key(&Owner::Tool("future".into())));
        assert_eq!(
            active.get(&Owner::Tool("json".into())).map(String::as_str),
            Some("Alt+J")
        );
    }

    #[test]
    fn failed_registration_tracks_actual_state_and_restores_previous_binding() {
        let previous = BTreeMap::from([(Owner::App, "Ctrl+Alt+Space".into())]);
        let desired = BTreeMap::from([(Owner::App, "Ctrl+Alt+Y".into())]);
        let mut actual = previous.clone();
        let mut operations = Vec::new();
        assert!(
            super::reconcile_registrations(&mut actual, &desired, |value, enable| {
                operations.push((value.to_owned(), enable));
                if enable {
                    Err("occupied".into())
                } else {
                    Ok(())
                }
            })
            .is_err()
        );
        assert!(actual.is_empty());
        super::reconcile_registrations(&mut actual, &previous, |value, enable| {
            operations.push((value.to_owned(), enable));
            Ok(())
        })
        .unwrap();
        assert_eq!(actual, previous);
        assert_eq!(
            operations,
            [
                ("Ctrl+Alt+Space".into(), false),
                ("Ctrl+Alt+Y".into(), true),
                ("Ctrl+Alt+Space".into(), true)
            ]
        );
        assert!(
            super::reconcile_registrations(&mut actual, &desired, |_, _| Err(
                "cannot unregister".into()
            ))
            .is_err()
        );
        assert_eq!(actual, previous);
    }

    #[test]
    fn tool_close_command_cannot_destroy_main_window() {
        assert!(validate_closable_window_label("main").is_err());
        for label in [
            "builtin:design-system:main",
            "builtin:json:main",
            "builtin:toto:main",
            "settings",
        ] {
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
    let context = tauri::generate_context!();
    assert_eq!(
        context.config().identifier,
        ENV.identifier(),
        "构建渠道与应用标识不匹配"
    );
    let mut builder = tauri::Builder::default()
        .on_window_event(|window, event| {
            #[cfg(windows)]
            if protected::owner(window.label()) && matches!(event, WindowEvent::Destroyed) {
                protected::invalidate(window.app_handle(), "destroy");
            }
            // Wry routes drops on a WebviewWindow's main webview to its window.
            if let WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                tool_file_transfer::record_drop(window, paths);
            }
            if matches!(event, WindowEvent::Destroyed)
                && let Some(readers) = window.app_handle().try_state::<mysql::MysqlSessions>()
            {
                readers.release_window(window.label());
            }
            if window.label() == "settings" && matches!(event, WindowEvent::Destroyed) {
                if let Some(capture) = window.app_handle().try_state::<ShortcutCapture>() {
                    if let Ok(mut current) = capture.0.lock() {
                        *current = None;
                    }
                }
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                if matches!(window.label(), "main" | "settings")
                    || builtin_tools::window_identity(window.label()).is_some()
                {
                    api.prevent_close();
                    if let Err(error) = window.app_handle().emit_to(
                        window.label(),
                        "app:request-tool-window-close",
                        (),
                    ) {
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
                    && !builtin_tools::window_spec(window.label())
                        .is_some_and(|spec| spec.temporary)
                    && let Some(store) = window.app_handle().try_state::<WindowPositionStore>()
                {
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
                if window.label() != "main"
                    && !window.is_maximized().unwrap_or(false)
                    && !window.is_minimized().unwrap_or(false)
                    && !builtin_tools::window_spec(window.label())
                        .is_some_and(|spec| spec.temporary)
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
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("webview-settings")
                .on_webview_ready(|_webview| {
                    #[cfg(windows)]
                    protected::install(&_webview);
                    #[cfg(windows)]
                    configure_webview2(_webview);
                })
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init());
    if ENV.production() {
        builder = builder
            .plugin(
                tauri_plugin_updater::Builder::new()
                    .pubkey(update_check::public_key())
                    .build(),
            )
            .plugin(tauri_plugin_autostart::init(
                tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                None,
            ));
    }
    builder
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if app.state::<tool_close::ToolCloseChecks>().is_busy() {
                        return;
                    }
                    if event.state() == ShortcutState::Pressed {
                        let shortcut = shortcut.to_string();
                        let Some(status) = app.try_state::<LauncherShortcutStatus>() else {
                            return;
                        };
                        let Ok(registered) = status.snapshot() else {
                            return;
                        };
                        let Some((owner, value)) = registered
                            .iter()
                            .find(|(_, value)| shortcuts_match(value, &shortcut))
                        else {
                            return;
                        };
                        let recording = app
                            .state::<ShortcutCapture>()
                            .0
                            .lock()
                            .map(|current| current.is_some())
                            .unwrap_or(false)
                            && app
                                .get_webview_window("settings")
                                .is_some_and(|window| window.is_focused().unwrap_or(false));
                        if recording {
                            if let Err(error) =
                                app.emit_to("settings", "app:shortcut-captured", value)
                            {
                                log::error!("无法发送录入的快捷键：{error}");
                            }
                            return;
                        }
                        if SETTINGS_TRANSACTION_LOCK.try_lock().is_err() {
                            return;
                        }
                        if let Owner::Tool(tool) = owner.clone() {
                            let app = app.clone();
                            std::thread::spawn(move || {
                                if let Err(error) = request_tool_window(&app, &tool) {
                                    let message = format!("无法通过快捷键打开工具 {tool}：{error}");
                                    if let Err(reason) =
                                        update_check::notify_issue(app.clone(), message)
                                    {
                                        log::error!("无法显示工具启动错误：{reason}");
                                    }
                                }
                            });
                        } else {
                            show_main_from(app, "shortcut");
                        }
                    }
                })
                .build(),
        )
        .manage(ShortcutCapture::default())
        .manage(tool_close::ToolCloseChecks::default())
        .manage(window_ready::WindowReady::default())
        .manage(LauncherPositionStore::default())
        .manage(Arc::new(tray_open_gate::TrayOpenGate::default()))
        .manage(window_operations::WindowOperations::new([
            "main".into(),
            "settings".into(),
        ]))
        .manage(background::Backgrounds::default())
        .manage(windows::resources::Resources::default())
        .manage(mysql::MysqlSessions::default())
        .manage(protected::Documents::default())
        .manage(tool_file_transfer::ToolFileDrops::default())
        .manage(update_check::UpdateOperation::default())
        .manage(update_check::UpdateCheckState::default())
        .invoke_handler(tauri::generate_handler![
            protected::protected_document,
            update_check::check_for_updates,
            update_check::get_update_status,
            update_check::notify_issue,
            update_check::install_update,
            background::run_tool_request,
            tool_windows::read_builtin_window_data,
            mysql::sessions::open_mysql_session,
            mysql::sessions::run_mysql_statement,
            mysql::certificates::validate_mysql_tls,
            tool_documents::commit_tool_documents,
            tool_directories::choose_tool_directory,
            tool_directories::tool_directory_operation,
            mysql::metadata::read_mysql_metadata,
            mysql::sessions::close_mysql_session,
            external_files::choose_external_file,
            tool_documents::read_tool_document,
            tool_documents::write_tool_document,
            tool_documents::delete_tool_document,
            unified_config::read_tool_config,
            unified_config::update_tool_config,
            tool_documents::list_tool_files,
            tool_documents::move_tool_file,
            tool_file_transfer::choose_tool_import_files,
            tool_file_transfer::export_tool_text,
            tool_file_transfer::read_tool_file_drop,
            tool_file_transfer::copy_tool_file,
            tool_windows::open_builtin_window,
            logging::open_log_directory,
            logging::log_frontend_error,
            logging::log_frontend_events,
            logging::diagnostics,
            logging::log_directory_path,
            holidays::holiday_snapshot,
            holidays::holiday_set_overrides,
            holidays::holiday_toggle_overrides,
            holidays::holiday_fetch,
            clock::get_time_context,
            shutdown::restart_for_data_root,
            commands::open_data_directory,
            commands::load_app_settings,
            commands::load_settings_page_settings,
            commands::save_app_settings,
            shortcuts::get_window_shortcuts,
            shortcuts::get_registered_shortcuts,
            shortcuts::set_shortcut_capture,
            commands::set_pending_data_root,
            activation::set_tool_enabled,
            management::hide_main_window,
            management::show_main_window,
            management::open_settings_window_command,
            management::close_window_command,
            management::complete_tool_close_check,
            management::remember_window_position,
            management::open_registered_tool_window,
            management::complete_window_ready,
            management::report_window_readiness,
        ])
        .setup(|app| {
            protected::start(app.handle());
            use tauri_plugin_dialog::DialogExt;
            let startup_error = |message: String| {
                app.dialog()
                    .message(&message)
                    .title(ENV.title("JuJu 启动失败"))
                    .kind(tauri_plugin_dialog::MessageDialogKind::Error)
                    .blocking_show();
                std::io::Error::other(message)
            };
            app.manage(app_paths::AppPaths::initialize().map_err(startup_error)?);
            logging::initialize(app.handle());
            app.manage(WindowPositionStore::default());
            let settings = AppSettings::startup_check(app.handle()).map_err(startup_error)?;
            #[cfg(windows)]
            app.manage(windows::developer_mode::DeveloperMode::new(
                settings.developer_mode,
            ));
            build_tray(app)?;
            logging::configure(&settings);
            windows::resources::configure(app.handle(), &settings);
            let handle = app.handle().clone();
            let hidden = settings.start_minimized;
            let check_updates = ENV.production() && settings.auto_check_updates;
            std::thread::spawn(move || {
                if let Err(error) = management::ensure_main_window_with_policy(&handle, hidden) {
                    log::error!("初始化启动器失败：{error}");
                }
                holidays::start_background(&handle);
                if check_updates {
                    update_check::start_automatic_check(handle);
                }
            });
            if ENV.production() {
                let autostart = app.autolaunch();
                let autostart_enabled = autostart.is_enabled().map_err(std::io::Error::other)?;
                if settings.start_at_login && !autostart_enabled {
                    autostart.enable().map_err(std::io::Error::other)?;
                } else if !settings.start_at_login && autostart_enabled {
                    autostart.disable().map_err(std::io::Error::other)?;
                }
            }
            let desired = shortcut_policy(app.handle(), &settings).unwrap_or_else(|error| {
                log::warn!("无法安全检查快捷键，跳过全局快捷键注册：{error}");
                BTreeMap::new()
            });
            let registered = desired
                .into_iter()
                .filter(
                    |(_, shortcut)| match app.global_shortcut().register(shortcut.as_str()) {
                        Ok(()) => true,
                        Err(error) => {
                            log::warn!("系统无法注册快捷键 {shortcut}：{error}");
                            false
                        }
                    },
                )
                .collect();
            app.manage(LauncherShortcutStatus(Mutex::new(registered)));
            for tool in builtin_tools::TOOLS.iter().filter(|tool| {
                tool.background.is_some()
                    && tool.background_start == builtin_tools::BackgroundStart::Startup
                    && settings.tool_enabled.get(&tool.id) != Some(&false)
            }) {
                if let Err(error) = app
                    .state::<background::Backgrounds>()
                    .start_initial(app.handle(), tool)
                {
                    log::error!("工具后台启动失败 工具={} 错误={error}", tool.id);
                }
            }

            windows::resources::start(app.handle());

            Ok(())
        })
        .build(context)
        .expect("error while building juju desktop application")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                protected::invalidate(app, "exit");
                windows::resources::stop(app);
                logging::shutdown();
            }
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
