use chrono::{SecondsFormat, Utc};
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TimeContextPayload {
    now: String,
    time_zone: String,
    locale: String,
}

#[tauri::command]
pub(crate) fn get_time_context() -> Result<TimeContextPayload, String> {
    let time_zone =
        iana_time_zone::get_timezone().map_err(|error| format!("无法读取系统时区：{error}"))?;
    Ok(TimeContextPayload {
        now: Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
        time_zone,
        locale: "zh-CN".into(),
    })
}
