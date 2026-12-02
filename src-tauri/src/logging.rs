use std::path::PathBuf;
use tauri::AppHandle;
use tauri_plugin_log::{RotationStrategy, Target, TargetKind};

fn log_directory(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::settings::app_data_directory(app)?.join("logs"))
}

pub fn initialize(app: &AppHandle) {
    let mut targets = vec![Target::new(TargetKind::Stderr)];
    match log_directory(app).and_then(|path| {
        std::fs::create_dir_all(&path)
            .map(|()| path)
            .map_err(|error| format!("无法创建日志目录：{error}"))
    }) {
        Ok(path) => targets.push(Target::new(TargetKind::Folder {
            path,
            file_name: Some("juju".into()),
        })),
        Err(error) => eprintln!("{error}；日志仅输出到标准错误。"),
    }

    let plugin = tauri_plugin_log::Builder::default()
        .targets(targets)
        .level(log::LevelFilter::Info)
        .max_file_size(5 * 1024 * 1024)
        .rotation_strategy(RotationStrategy::KeepSome(5))
        .build();
    match app.plugin(plugin) {
        Ok(()) => log::info!("juju {} started", app.package_info().version),
        Err(error) => eprintln!("日志初始化失败：{error}"),
    }
}

#[tauri::command]
pub fn open_log_directory(app: AppHandle) -> Result<(), String> {
    let path = log_directory(&app)?;
    std::fs::create_dir_all(&path).map_err(|error| format!("无法创建日志目录：{error}"))?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer.exe")
            .arg(path)
            .spawn()
            .map_err(|error| format!("无法打开日志目录：{error}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Err("当前系统不支持打开日志目录。".into())
    }
}
