// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(windows)]
    if std::env::args_os().nth(1).as_deref()
        == Some(std::ffi::OsStr::new("--clear-local-data-on-uninstall"))
    {
        if let Err(error) = juju_desktop_lib::clear_local_data_on_uninstall() {
            eprintln!("无法清理 JuJu 本机数据：{error}");
            std::process::exit(1);
        }
        return;
    }
    juju_desktop_lib::run();
}
