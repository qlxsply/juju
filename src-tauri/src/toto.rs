use crate::settings::AppSettings;
use chrono::{Datelike, Duration, Local, NaiveDate, NaiveDateTime, NaiveTime, Weekday};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, HashSet};
use crate::file_io as fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use tauri::AppHandle;
use uuid::Uuid;

const ITEMS_FILE: &str = "toto_ing.csv";
const HISTORY_FILE: &str = "toto_end.csv";
const CSV_BOM: &[u8] = b"\xef\xbb\xbf";
// Serialize all in-process read/modify/write operations on Toto item files.
static ITEM_WRITE_LOCK: Mutex<()> = Mutex::new(());
struct CachedConfig {
    path: PathBuf,
    value: Value,
}
static CONFIG_CACHE: Mutex<Option<CachedConfig>> = Mutex::new(None);
static CONFIG_TRANSACTION: Mutex<()> = Mutex::new(());

fn lock_config() -> Result<MutexGuard<'static, ()>, String> {
    CONFIG_TRANSACTION.lock().map_err(|_| "ToTo 配置暂不可用。".into())
}

fn lock_item_writes() -> Result<MutexGuard<'static, ()>, String> {
    ITEM_WRITE_LOCK
        .lock()
        .map_err(|_| "Toto 事项存储暂不可用。".to_string())
}
const DEFAULT_SETTINGS: [(&str, &str); 11] = [
    ("hotkey", "None"),
    ("shortcut_add", "Alt+A"),
    ("shortcut_history", "Alt+Q"),
    ("shortcut_refresh", "Alt+R"),
    ("shortcut_detail", "Alt+D"),
    ("shortcut_edit", "Alt+E"),
    ("shortcut_complete", "Alt+F"),
    ("shortcut_cancel", "Alt+C"),
    ("default_remind_minutes", "5"),
    ("daily_review_start_time", ""),
    ("daily_review_end_time", ""),
];

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct TotoItem {
    #[serde(rename = "事项ID")]
    pub id: String,
    #[serde(rename = "事项内容")]
    pub content: String,
    #[serde(rename = "计划时间")]
    pub planned_at: Option<String>,
    #[serde(rename = "提醒时间")]
    pub reminder_at: Option<String>,
    #[serde(rename = "创建时间")]
    pub created_at: String,
    #[serde(rename = "创建序号")]
    pub created_order: u64,
    #[serde(rename = "提醒状态")]
    pub reminder_status: String,
    #[serde(rename = "响铃时间")]
    pub reminded_at: Option<String>,
    #[serde(rename = "备注")]
    pub notes: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct TotoHistoryItem {
    #[serde(rename = "事项ID")]
    pub id: String,
    #[serde(rename = "事项内容")]
    pub content: String,
    #[serde(rename = "计划时间")]
    pub planned_at: Option<String>,
    #[serde(rename = "提醒时间")]
    pub reminder_at: Option<String>,
    #[serde(rename = "创建时间")]
    pub created_at: String,
    #[serde(rename = "创建序号")]
    pub created_order: u64,
    #[serde(rename = "结束状态")]
    pub end_status: String,
    #[serde(rename = "结束时间")]
    pub ended_at: String,
    #[serde(rename = "备注")]
    pub notes: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TotoHoliday {
    pub name: String,
    pub date: String,
    pub is_off_day: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TotoQuickPreview {
    pub content: String,
    pub planned_at: Option<String>,
    pub reminder_at: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TotoDailyReview {
    pub kind: String,
    pub date: String,
    pub active_items: Vec<TotoItem>,
    pub finished_items: Vec<TotoHistoryItem>,
}

pub struct ScheduledDailyReview {
    pub kind: String,
    pub date: String,
}

pub fn load_items(app: &AppHandle) -> Result<Vec<TotoItem>, String> {
    let path = tool_path(app, ITEMS_FILE)?;
    if !fs::exists(&path) {
        save_items_at(&path, &[])?;
    }
    let mut items: Vec<TotoItem> = read_csv(&path)?;
    items.sort_by(|left, right| match (&left.planned_at, &right.planned_at) {
        (Some(left_time), Some(right_time)) => left_time
            .cmp(right_time)
            .then(left.created_order.cmp(&right.created_order)),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => left.created_order.cmp(&right.created_order),
    });
    log::debug!("后端查询 名称=ToTo事项 参数=无 结果={items:?}");
    Ok(items)
}

pub fn reconcile_active_history(app: &AppHandle) -> Result<(), String> {
    let _guard = lock_item_writes()?;
    let active: HashSet<String> = load_items(app)?.into_iter().map(|item| item.id).collect();
    if active.is_empty() {
        return Ok(());
    }
    let current = tool_path(app, HISTORY_FILE)?;
    let directory = current.parent().ok_or("无法定位 Toto 数据目录。")?;
    for entry in fs::read_dir(directory).map_err(|error| error.to_string())? {
        let path = entry.map_err(|error| error.to_string())?.path();
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if name != HISTORY_FILE
            && !(name.starts_with("toto_end_") && path.extension().is_some_and(|ext| ext == "csv"))
        {
            continue;
        }
        let mut history = load_history_at(&path)?;
        let count = history.len();
        history.retain(|item| !active.contains(&item.id));
        if history.len() != count {
            save_history_at(&path, &history)?;
        }
    }
    Ok(())
}

pub fn load_history(app: &AppHandle) -> Result<Vec<TotoHistoryItem>, String> {
    let current_path = tool_path(app, HISTORY_FILE)?;
    let mut items = load_history_at(&current_path)?;
    let directory = current_path
        .parent()
        .ok_or_else(|| "无法定位 Toto 数据目录。".to_string())?;
    for entry in fs::read_dir(directory).map_err(|error| error.to_string())? {
        let path = entry.map_err(|error| error.to_string())?.path();
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if name.starts_with("toto_end_") && path.extension().is_some_and(|ext| ext == "csv") {
            items.extend(read_csv::<TotoHistoryItem>(&path)?);
        }
    }
    let mut seen = HashSet::new();
    items.retain(|item| seen.insert(item.id.clone()));
    items.sort_by(|left, right| {
        right
            .ended_at
            .cmp(&left.ended_at)
            .then(right.created_order.cmp(&left.created_order))
    });
    log::debug!("后端查询 名称=ToTo历史 参数=无 结果={items:?}");
    Ok(items)
}

pub fn archive_history(app: &AppHandle) -> Result<(), String> {
    let _guard = lock_item_writes()?;
    let current_path = tool_path(app, HISTORY_FILE)?;
    let current_month = Local::now().format("%Y%m").to_string();
    let current = load_history_at(&current_path)?;
    let mut retained = Vec::new();
    let mut archived: BTreeMap<String, Vec<TotoHistoryItem>> = BTreeMap::new();
    for item in current {
        let month = item.ended_at.get(..7).unwrap_or_default().replace('-', "");
        if month.len() == 6 && month < current_month {
            archived.entry(month).or_default().push(item);
        } else {
            retained.push(item);
        }
    }
    for (month, mut moved) in archived {
        let archive_path = tool_path(app, &format!("toto_end_{month}.csv"))?;
        if fs::exists(&archive_path) {
            moved.extend(read_csv::<TotoHistoryItem>(&archive_path)?);
        }
        let mut seen = HashSet::new();
        moved.retain(|item| seen.insert(item.id.clone()));
        save_history_at(&archive_path, &moved)?;
    }
    save_history_at(&current_path, &retained)
}

pub fn load_calendar(app: &AppHandle, year: i32) -> Result<Vec<TotoHoliday>, String> {
    let path = tool_path(app, &format!("{year}.json"))?;
    if !fs::exists(&path) {
        write_json_atomic(&path, &Value::Array(Vec::new()))?;
    }
    let contents = fs::read_to_string(path).map_err(|error| error.to_string())?;
    let mut days: Vec<TotoHoliday> =
        serde_json::from_str(&contents).map_err(|error| error.to_string())?;
    validate_calendar(year, &mut days)?;
    log::debug!("后端查询 名称=ToTo日历 年份={year} 结果={days:?}");
    Ok(days)
}

pub async fn ensure_calendar(app: &AppHandle, year: i32) -> Result<Vec<TotoHoliday>, String> {
    let path = tool_path(app, &format!("{year}.json"))?;
    if fs::exists(&path) {
        return load_calendar(app, year);
    }
    download_calendar(app, year).await
}

pub async fn download_calendar(app: &AppHandle, year: i32) -> Result<Vec<TotoHoliday>, String> {
    let current_year = Local::now().year();
    if !(2020..=current_year + 1).contains(&year) {
        return Err("节假日年份不在支持范围内。".into());
    }
    let url =
        format!("https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/{year}.json");
    let response = reqwest::get(url)
        .await
        .map_err(|error| format!("下载节假日数据失败：{error}"))?
        .error_for_status()
        .map_err(|error| format!("下载节假日数据失败：{error}"))?;
    let mut days: Vec<TotoHoliday> = response
        .json()
        .await
        .map_err(|error| format!("解析节假日数据失败：{error}"))?;
    validate_calendar(year, &mut days)?;
    write_json_atomic(
        &tool_path(app, &format!("{year}.json"))?,
        &serde_json::to_value(&days).map_err(|error| error.to_string())?,
    )?;
    Ok(days)
}

pub fn save_calendar(app: &AppHandle, year: i32, mut days: Vec<TotoHoliday>) -> Result<(), String> {
    validate_calendar(year, &mut days)?;
    let value = serde_json::to_value(days).map_err(|error| error.to_string())?;
    write_json_atomic(&tool_path(app, &format!("{year}.json"))?, &value)
}

fn validate_calendar(year: i32, days: &mut Vec<TotoHoliday>) -> Result<(), String> {
    let mut seen = HashSet::new();
    for day in days.iter_mut() {
        day.name = day.name.trim().to_string();
        let date = chrono::NaiveDate::parse_from_str(&day.date, "%Y-%m-%d")
            .map_err(|_| format!("节假日日期无效：{}", day.date))?;
        if date.year() != year {
            return Err(format!("节假日日期必须属于 {year} 年。"));
        }
        if day.name.is_empty() {
            return Err("节假日名称不能为空。".into());
        }
        if !seen.insert(day.date.clone()) {
            return Err(format!("日期重复：{}", day.date));
        }
    }
    days.sort_by(|left, right| left.date.cmp(&right.date));
    Ok(())
}

pub fn load_default_remind_minutes(app: &AppHandle) -> Result<i64, String> {
    let config = read_config(app)?;
    let value = config
        .get("settings")
        .and_then(Value::as_object)
        .and_then(|settings| settings.get("default_remind_minutes"))
        .and_then(Value::as_str)
        .unwrap_or("5");
    value
        .parse::<i64>()
        .ok()
        .filter(|minutes| *minutes >= 0)
        .ok_or_else(|| "Toto 默认提醒分钟数配置无效。".into())
}

pub fn load_settings(app: &AppHandle) -> Result<BTreeMap<String, String>, String> {
    let config = read_config(app)?;
    let saved = config.get("settings").and_then(Value::as_object);
    let mut settings: BTreeMap<String, String> = DEFAULT_SETTINGS
        .iter()
        .map(|(key, default)| {
            let value = saved
                .and_then(|values| values.get(*key))
                .and_then(Value::as_str)
                .unwrap_or(default);
            ((*key).to_string(), value.to_string())
        })
        .collect();
    settings.insert(
        "daily_review_workdays".into(),
        saved
            .and_then(|values| values.get("daily_review_workdays"))
            .and_then(Value::as_str)
            .unwrap_or("0")
            .to_string(),
    );
    let is_normalized = saved.is_some_and(|values| {
        settings
                .keys()
                .all(|key| values.get(key).and_then(Value::as_str).is_some())
    });
    if !is_normalized {
        save_settings(app, settings.clone())?;
    }
    Ok(settings)
}

pub fn load_settings_for_settings(app: &AppHandle) -> Result<BTreeMap<String, String>, String> {
    let _guard = lock_config()?;
    let path = tool_path(app, "config.json")?;
    let config = read_config_from_disk(&path)?;
    let values = known_settings(config.get("settings")
        .and_then(Value::as_object)
        .ok_or("ToTo 配置格式无效。")?)?;
    normalize_settings(values)
}

pub fn save_settings(app: &AppHandle, settings: BTreeMap<String, String>) -> Result<(), String> {
    let _guard = lock_config()?;
    let normalized = normalize_settings(settings)?;
    let path = tool_path(app, "config.json")?;
    let mut config = read_config_from_disk(&path)?;
    if !config.is_object() {
        config = json!({});
    }
    let root = config
        .as_object_mut()
        .ok_or_else(|| "Toto 配置格式无效。".to_string())?;
    let values = root.entry("settings").or_insert_with(|| json!({}));
    let values = values.as_object_mut().ok_or("ToTo 配置格式无效。")?;
    for (key, value) in normalized { values.insert(key, Value::String(value)); }
    write_config(&path, &config)
}

fn known_settings(values: &Map<String, Value>) -> Result<BTreeMap<String, String>, String> {
    values.iter().filter(|(key, _)| key.as_str() == "daily_review_workdays"
        || DEFAULT_SETTINGS.iter().any(|(known, _)| *known == key.as_str()))
        .map(|(key, value)| value.as_str()
            .map(|value| (key.clone(), value.to_string()))
            .ok_or_else(|| format!("ToTo 配置项 {key} 格式无效。")))
        .collect()
}

fn normalize_settings(settings: BTreeMap<String, String>) -> Result<BTreeMap<String, String>, String> {
    let mut normalized: BTreeMap<String, String> = DEFAULT_SETTINGS
        .iter()
        .map(|(key, default)| {
            (
                (*key).to_string(),
                settings
                    .get(*key)
                    .cloned()
                    .unwrap_or_else(|| (*default).to_string()),
            )
        })
        .collect();
    let workdays = settings
        .get("daily_review_workdays")
        .map(String::as_str)
        .unwrap_or("0");
    if workdays != "0" && workdays != "1" {
        return Err("每日盘点工作日设置无效。".into());
    }
    normalized.insert("daily_review_workdays".into(), workdays.to_string());

    let local_shortcuts = [
        "shortcut_add",
        "shortcut_history",
        "shortcut_refresh",
        "shortcut_detail",
        "shortcut_edit",
        "shortcut_complete",
        "shortcut_cancel",
    ];
    let mut seen_shortcuts = HashSet::new();
    for key in local_shortcuts {
        let shortcut = normalized.get(key).expect("default shortcut exists");
        if shortcut.trim().is_empty() || shortcut.eq_ignore_ascii_case("None") {
            return Err("Toto 窗口快捷键不能为空。".into());
        }
        let canonical = shortcut
            .chars()
            .filter(|character| !character.is_whitespace())
            .collect::<String>()
            .to_lowercase();
        if !seen_shortcuts.insert(canonical) {
            return Err("Toto 窗口快捷键不能重复。".into());
        }
    }

    let minutes = normalized["default_remind_minutes"]
        .parse::<i64>()
        .ok()
        .filter(|minutes| *minutes >= 0)
        .ok_or_else(|| "默认提醒提前分钟数必须为非负整数。".to_string())?;
    normalized.insert("default_remind_minutes".into(), minutes.to_string());
    for key in ["daily_review_start_time", "daily_review_end_time"] {
        let time = normalized.get(key).expect("default time setting exists");
        if !time.is_empty() && chrono::NaiveTime::parse_from_str(time, "%H:%M").is_err() {
            return Err(format!("{key} 必须使用 HH:mm 格式。"));
        }
    }

    Ok(normalized)
}

pub fn startup_check(app: &AppHandle) -> Result<(), String> {
    let _guard = lock_config()?;
    let path = tool_path(app, "config.json")?;
    initialize_config(&path)?;
    let persisted = fs::read(&path).map_err(|error| error.to_string())?;
    let value = serde_json::from_slice(&persisted).map_err(|error| error.to_string())?;
    // Validate business records without replacing them when they cannot be read.
    load_items(app)?;
    load_history(app)?;
    log::debug!("缓存刷新 名称=ToTo配置 路径={} 值={value}", path.display());
    *CONFIG_CACHE.lock().map_err(|_| "ToTo 配置缓存不可用。")? = Some(CachedConfig { path, value });
    Ok(())
}

fn initialize_config(path: &Path) -> Result<(), String> {
    let contents = match fs::read(path) {
        Ok(contents) => Some(contents),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(format!("无法读取 ToTo 配置 {}：{error}", path.display())),
    };
    let config = contents.as_deref()
        .and_then(|bytes| serde_json::from_slice::<Value>(bytes).ok())
        .filter(Value::is_object);
    let original = config.clone();
    let mut config = config.unwrap_or_else(|| json!({}));
    let parsed = config.get("settings")
        .and_then(Value::as_object)
        .and_then(|values| known_settings(values).ok())
        .and_then(|settings| normalize_settings(settings).ok());
    let normalized = parsed.unwrap_or_else(|| normalize_settings(BTreeMap::new()).expect("valid defaults"));
    let root = config.as_object_mut().expect("object");
    let values = root.entry("settings").or_insert_with(|| json!({}));
    if !values.is_object() { *values = json!({}); }
    let values = values.as_object_mut().expect("object");
    for (key, value) in normalized { values.insert(key, Value::String(value)); }
    if original.as_ref() != Some(&config) {
        write_json_atomic(path, &config)?;
    }
    Ok(())
}

#[cfg(test)]
mod startup_recovery_tests {
    use super::*;

    #[test]
    fn unknown_settings_do_not_reset_known_values_or_runtime_state() {
        let root = std::env::temp_dir().join(format!("juju-toto-unknown-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("config.json");
        let value = json!({"settings":{"default_remind_minutes":"13","future":{"x":1}},
            "scheduledPopups":{"2026-12-03":{"work_start":"done"}},"futureRoot":[1,2]});
        fs::write(&path, serde_json::to_vec(&value).unwrap()).unwrap();
        initialize_config(&path).unwrap();
        let saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved["settings"]["default_remind_minutes"], "13");
        assert_eq!(saved["settings"]["future"], value["settings"]["future"]);
        assert_eq!(saved["scheduledPopups"], value["scheduledPopups"]);
        assert_eq!(saved["futureRoot"], value["futureRoot"]);
        assert_eq!(known_settings(saved["settings"].as_object().unwrap()).unwrap()["default_remind_minutes"], "13");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn repairs_config_without_touching_business_records() {
        let root = std::env::temp_dir().join(format!("juju-toto-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("config.json");
        let records = root.join("toto_ing.csv");
        fs::write(&records, b"existing business records").unwrap();
        for input in [None, Some("{bad"), Some(r#"{"settings":{"default_remind_minutes":"-1"}}"#)] {
            if let Some(text) = input { fs::write(&path, text).unwrap(); }
            initialize_config(&path).unwrap();
            let config: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            assert_eq!(config["settings"]["default_remind_minutes"], "5");
            assert_eq!(fs::read(&records).unwrap(), b"existing business records");
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn config_cache_preserves_runtime_state_and_last_write_wins() {
        let _guard = lock_config().unwrap();
        let root = std::env::temp_dir().join(format!("juju-toto-cache-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("config.json");
        let value = json!({"settings":{"default_remind_minutes":"5"}, "scheduledPopups":{"2026-12-03":{}}});
        fs::write(&path, serde_json::to_vec_pretty(&value).unwrap()).unwrap();
        *CONFIG_CACHE.lock().unwrap() = Some(CachedConfig {
            path: path.clone(), value: value.clone(),
        });
        let mut next = value.clone();
        next["settings"]["default_remind_minutes"] = json!("10");
        write_config(&path, &next).unwrap();
        assert_eq!(CONFIG_CACHE.lock().unwrap().as_ref().unwrap().value["scheduledPopups"], value["scheduledPopups"]);
        let mut disk = next.clone();
        disk["settings"]["default_remind_minutes"] = json!("12");
        fs::write(&path, serde_json::to_vec_pretty(&disk).unwrap()).unwrap();
        assert_eq!(read_config_from_disk(&path).unwrap()["settings"]["default_remind_minutes"], "12");
        assert_eq!(CONFIG_CACHE.lock().unwrap().as_ref().unwrap().value["settings"]["default_remind_minutes"], "10");
        fs::write(&path, b"external").unwrap();
        write_config(&path, &value).unwrap();
        let saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved["settings"]["default_remind_minutes"], "5");
        assert_eq!(saved["scheduledPopups"], value["scheduledPopups"]);
        assert_eq!(CONFIG_CACHE.lock().unwrap().as_ref().unwrap().value, saved);
        *CONFIG_CACHE.lock().unwrap() = None;
        fs::remove_dir_all(root).unwrap();
    }
}

pub fn save_default_remind_minutes(app: &AppHandle, minutes: i64) -> Result<(), String> {
    let _guard = lock_config()?;
    let path = tool_path(app, "config.json")?;
    let mut config = read_config_from_disk(&path)?;
    set_default_remind_minutes(&mut config, minutes)?;
    write_config(&path, &config)
}

fn set_default_remind_minutes(config: &mut Value, minutes: i64) -> Result<(), String> {
    if minutes < 0 {
        return Err("默认提醒提前分钟数必须为非负整数。".into());
    }
    if !config.is_object() {
        *config = json!({});
    }
    let root = config
        .as_object_mut()
        .ok_or_else(|| "Toto 配置格式无效。".to_string())?;
    let settings = root
        .entry("settings")
        .or_insert_with(|| Value::Object(Map::new()));
    if !settings.is_object() {
        *settings = Value::Object(Map::new());
    }
    settings
        .as_object_mut()
        .ok_or_else(|| "Toto 设置格式无效。".to_string())?
        .insert(
            "default_remind_minutes".into(),
            Value::String(minutes.to_string()),
        );
    Ok(())
}

pub fn mark_due_reminder(
    app: &AppHandle,
    id: &str,
    expected: &str,
) -> Result<Option<TotoItem>, String> {
    let _guard = lock_item_writes()?;
    let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    let mut items = load_items(app)?;
    let Some(item) = items.iter_mut().find(|item| item.id == id) else {
        return Ok(None);
    };
    if !mark_item_due(item, expected, &now) {
        return Ok(None);
    }
    let due = item.clone();
    save_items_at(&tool_path(app, ITEMS_FILE)?, &items)?;
    Ok(Some(due))
}

fn mark_item_due(item: &mut TotoItem, expected: &str, now: &str) -> bool {
    if item.reminder_status != "未提醒"
        || item.reminder_at.as_deref() != Some(expected)
        || expected > now
    {
        return false;
    }
    item.reminder_status = "待确认".into();
    item.reminded_at = Some(now.to_owned());
    true
}

fn apply_reminder_action(
    item: &mut TotoItem,
    expected: &str,
    snooze: bool,
    now: NaiveDateTime,
    minutes: i64,
) -> Result<(), String> {
    if item.reminder_status != "待确认" || item.reminder_at.as_deref() != Some(expected) {
        return Err("提醒状态已改变，请刷新事项。".into());
    }
    if snooze {
        let deadline = crate::reminder_queue::snooze_deadline(now, minutes)
            .ok_or_else(|| "稍等时间超出有效范围。".to_string())?;
        item.reminder_at = Some(deadline.format("%Y-%m-%d %H:%M:%S").to_string());
        item.reminder_status = "未提醒".into();
        item.reminded_at = None;
    } else {
        item.reminder_status = "已提醒".into();
    }
    Ok(())
}

pub fn resolve_reminder(
    app: &AppHandle,
    id: &str,
    expected: &str,
    snooze: bool,
) -> Result<Option<TotoItem>, String> {
    let _guard = lock_item_writes()?;
    let mut items = load_items(app)?;
    let item = items
        .iter_mut()
        .find(|item| item.id == id)
        .ok_or_else(|| "事项已结束或不存在。".to_string())?;
    let minutes = if snooze {
        load_default_remind_minutes(app)?
    } else {
        0
    };
    apply_reminder_action(item, expected, snooze, Local::now().naive_local(), minutes)?;
    let updated = item.clone();
    save_items_at(&tool_path(app, ITEMS_FILE)?, &items)?;
    Ok(Some(updated))
}

pub fn check_daily_reviews(app: &AppHandle) -> Result<Vec<ScheduledDailyReview>, String> {
    let settings = load_settings(app)?;
    let now = Local::now();
    let workdays_only = settings
        .get("daily_review_workdays")
        .is_some_and(|value| value == "1");
    let date = now.format("%Y-%m-%d").to_string();
    // Prune even on non-workdays and when holiday lookup fails.
    {
        let _guard = lock_config()?;
        let path = tool_path(app, "config.json")?;
        let mut config = read_config(app)?;
        if retain_today_scheduled_popups(&mut config, &date)? {
            write_config(&path, &config)?;
        }
    }
    if should_skip_daily_review(workdays_only, || crate::holidays::is_workday(app, &date))? {
        return Ok(Vec::new());
    }
    let now_time = now.format("%H:%M").to_string();
    let _guard = lock_config()?;
    let config_path = tool_path(app, "config.json")?;
    let mut config = read_config(app)?;
    let root = config
        .as_object_mut()
        .ok_or_else(|| "Toto 配置格式无效。".to_string())?;
    let scheduled = root
        .entry("scheduledPopups")
        .or_insert_with(|| Value::Object(Map::new()));
    if !scheduled.is_object() {
        *scheduled = Value::Object(Map::new());
    }
    let date_status = scheduled
        .as_object_mut()
        .and_then(|dates| {
            dates
                .entry(date.clone())
                .or_insert_with(|| Value::Object(Map::new()))
                .as_object_mut()
        })
        .ok_or_else(|| "Toto 盘点状态格式无效。".to_string())?;

    let kinds = record_due_daily_reviews(date_status, &settings, &now_time,
        &now.format("%Y-%m-%d %H:%M:%S").to_string());
    if kinds.is_empty() {
        return Ok(Vec::new());
    }
    write_config(&config_path, &config)?;

    Ok(kinds
        .into_iter()
        .map(|kind| ScheduledDailyReview {
            kind,
            date: date.clone(),
        })
        .collect())
}

fn record_due_daily_reviews(
    date_status: &mut Map<String, Value>,
    settings: &BTreeMap<String, String>,
    now_time: &str,
    now_timestamp: &str,
) -> Vec<String> {
    let mut kinds = Vec::new();
    for (setting_key, kind) in [
        ("daily_review_start_time", "work_start"),
        ("daily_review_end_time", "work_end"),
    ] {
        let scheduled_time = settings.get(setting_key).map(String::as_str).unwrap_or("");
        let pending = daily_review_pending(date_status.get(kind));
        if pending {
            kinds.push(kind.to_string());
        } else if !scheduled_time.is_empty()
            && now_time >= scheduled_time
            && !date_status.contains_key(kind)
        {
            date_status.insert(
                kind.into(),
                json!({"state": "pending", "at": now_timestamp}),
            );
            kinds.push(kind.to_string());
        }
    }
    kinds
}

fn retain_today_scheduled_popups(config: &mut Value, date: &str) -> Result<bool, String> {
    let root = config.as_object_mut().ok_or("Toto 配置格式无效。")?;
    let Some(scheduled) = root.get_mut("scheduledPopups") else { return Ok(false); };
    if let Some(dates) = scheduled.as_object_mut() {
        let before = dates.len();
        dates.retain(|key, _| key == date);
        Ok(before != dates.len())
    } else {
        *scheduled = json!({});
        Ok(true)
    }
}

fn daily_review_pending(value: Option<&Value>) -> bool {
    value
        .and_then(Value::as_object)
        .and_then(|value| value.get("state"))
        .and_then(Value::as_str)
        == Some("pending")
}

#[cfg(test)]
mod daily_review_state_tests {
    use super::*;

    #[test]
    fn retains_only_today_and_preserves_pending_and_completed_reviews() {
        let mut config = json!({
            "settings": {"x": "unchanged"},
            "scheduledPopups": {
                "2026-12-06": {"work_end": "old"},
                "2026-12-07": {"work_start": "done", "work_end": {"state": "pending", "at": "now"}},
                "2026-12-08": {"work_start": "future"}
            }
        });
        assert!(retain_today_scheduled_popups(&mut config, "2026-12-07").unwrap());
        assert_eq!(config["scheduledPopups"], json!({
            "2026-12-07": {"work_start": "done", "work_end": {"state": "pending", "at": "now"}}
        }));
        assert!(daily_review_pending(config["scheduledPopups"]["2026-12-07"].get("work_end")));
        assert!(!retain_today_scheduled_popups(&mut config, "2026-12-07").unwrap());
        assert!(retain_today_scheduled_popups(&mut config, "2026-12-08").unwrap());
        assert_eq!(config["scheduledPopups"], json!({}));
        assert_eq!(config["settings"]["x"], "unchanged");
    }

    #[test]
    fn missing_and_invalid_schedule_are_handled() {
        let mut missing = json!({});
        assert!(!retain_today_scheduled_popups(&mut missing, "2026-12-07").unwrap());
        let mut invalid = json!({"scheduledPopups": []});
        assert!(retain_today_scheduled_popups(&mut invalid, "2026-12-07").unwrap());
        assert_eq!(invalid["scheduledPopups"], json!({}));
    }

    #[test]
    fn both_due_reviews_are_pending_and_completed_reviews_are_not_repeated() {
        let settings = BTreeMap::from([
            ("daily_review_start_time".into(), "09:00".into()),
            ("daily_review_end_time".into(), "09:00".into()),
        ]);
        let mut status = Map::new();
        assert!(record_due_daily_reviews(&mut status, &settings, "08:59", "before").is_empty());
        assert_eq!(record_due_daily_reviews(&mut status, &settings, "09:00", "now"),
            ["work_start", "work_end"]);
        status.insert("work_start".into(), json!("done"));
        assert_eq!(record_due_daily_reviews(&mut status, &settings, "09:01", "later"), ["work_end"]);
        assert_eq!(status["work_end"]["at"], "now");
    }
}

pub fn is_daily_review_pending(app: &AppHandle, date: &str, kind: &str) -> Result<bool, String> {
    if date != Local::now().format("%Y-%m-%d").to_string()
        || !matches!(kind, "work_start" | "work_end")
    {
        return Ok(false);
    }
    let _guard = lock_config()?;
    let config = read_config(app)?;
    Ok(daily_review_pending(config.get("scheduledPopups")
        .and_then(|dates| dates.get(date))
        .and_then(|day| day.get(kind))))
}

pub fn acknowledge_daily_review(app: &AppHandle, date: &str, kind: &str) -> Result<(), String> {
    if date != Local::now().format("%Y-%m-%d").to_string()
        || !matches!(kind, "work_start" | "work_end")
    {
        return Err("盘点已过期。".into());
    }
    let _guard = lock_config()?;
    let mut config = read_config(app)?;
    let status = config
        .get_mut("scheduledPopups")
        .and_then(|dates| dates.get_mut(date))
        .and_then(|day| day.get_mut(kind))
        .ok_or("盘点不存在。")?;
    if status.get("state").and_then(Value::as_str) == Some("pending") {
        *status = Value::String(Local::now().format("%Y-%m-%d %H:%M:%S").to_string());
        write_config(&tool_path(app, "config.json")?, &config)?;
    }
    Ok(())
}

pub fn daily_review_snapshot(
    app: &AppHandle,
    date: &str,
    kind: &str,
) -> Result<TotoDailyReview, String> {
    if date != Local::now().format("%Y-%m-%d").to_string()
        || !matches!(kind, "work_start" | "work_end")
    {
        return Err("盘点已过期。".into());
    }
    Ok(TotoDailyReview {
        kind: kind.to_string(),
        date: date.to_string(),
        active_items: load_items(app)?,
        finished_items: load_history(app)?
            .into_iter()
            .filter(|item| item.ended_at.starts_with(date) && item.end_status == "已完成")
            .collect(),
    })
}

fn should_skip_daily_review(
    workdays_only: bool,
    lookup: impl FnOnce() -> Result<bool, String>,
) -> Result<bool, String> {
    if workdays_only {
        lookup().map(|is_workday| !is_workday)
    } else {
        Ok(false)
    }
}

pub fn add_item(
    app: &AppHandle,
    content: String,
    planned_at: Option<String>,
    notes: String,
) -> Result<TotoItem, String> {
    let reminder_minutes = load_default_remind_minutes(app)?;
    add_item_with_reminder(app, content, planned_at, notes, reminder_minutes)
}

pub fn add_quick_item(app: &AppHandle, input: &str) -> Result<TotoItem, String> {
    let parsed = parse_quick_text(
        input,
        Local::now().naive_local(),
        load_default_remind_minutes(app)?,
    )?;
    let mut item = add_item_with_reminder(
        app,
        parsed.content,
        parsed.planned_at,
        String::new(),
        parsed.reminder_lead_minutes,
    )?;
    if item.planned_at.is_none() {
        item.reminder_status = "无提醒".into();
    }
    Ok(item)
}

pub fn add_quick_item_command(app: &AppHandle, input: &str) -> Result<TotoItem, String> {
    add_quick_item(app, input)
}

pub fn preview_quick_item(app: &AppHandle, input: &str) -> Result<TotoQuickPreview, String> {
    let parsed = parse_quick_text(
        input,
        Local::now().naive_local(),
        load_default_remind_minutes(app)?,
    )?;
    let reminder_at = parsed
        .planned_at
        .as_deref()
        .map(|planned| shift_time(planned, -parsed.reminder_lead_minutes))
        .transpose()?;
    Ok(TotoQuickPreview {
        content: parsed.content,
        planned_at: parsed.planned_at,
        reminder_at,
    })
}

fn add_item_with_reminder(
    app: &AppHandle,
    content: String,
    planned_at: Option<String>,
    notes: String,
    reminder_lead_minutes: i64,
) -> Result<TotoItem, String> {
    let _guard = lock_item_writes()?;
    let content = validate_content(content)?;
    let planned_at = normalize_planned_time(planned_at)?;
    let mut items = load_items(app)?;
    let created_order = items
        .iter()
        .map(|item| item.created_order)
        .chain(load_history(app)?.iter().map(|item| item.created_order))
        .max()
        .unwrap_or(0)
        + 1;
    let item = TotoItem {
        id: Uuid::new_v4().to_string(),
        content,
        reminder_at: planned_at
            .as_deref()
            .map(|value| shift_time(value, -reminder_lead_minutes))
            .transpose()?,
        reminder_status: if planned_at.is_some() {
            "未提醒".into()
        } else {
            "无提醒".into()
        },
        planned_at,
        created_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        created_order,
        reminded_at: None,
        notes,
    };
    items.push(item.clone());
    save_items_at(&tool_path(app, ITEMS_FILE)?, &items)?;
    Ok(item)
}

struct ParsedQuickText {
    content: String,
    planned_at: Option<String>,
    reminder_lead_minutes: i64,
}

fn parse_quick_text(
    input: &str,
    now: NaiveDateTime,
    default_remind_minutes: i64,
) -> Result<ParsedQuickText, String> {
    let input = input.trim_start();
    let (content, suffix) = if let Some(bracketed) = input.strip_prefix('[') {
        let end = bracketed
            .rfind(']')
            .ok_or_else(|| "以 [ 开头的事项内容必须以 ] 结束。".to_string())?;
        let suffix = bracketed[end + 1..].trim_start();
        if !suffix.is_empty() && !suffix.starts_with('@') {
            return Err("事项内容后的计划时间必须以 @ 开头。".into());
        }
        (&bracketed[..end], suffix)
    } else {
        let end = input.find('@').unwrap_or(input.len());
        (&input[..end], &input[end..])
    };
    let content = validate_content(content.to_string())?;
    let parts: Vec<&str> = suffix
        .strip_prefix('@')
        .map(|text| text.split('@').collect())
        .unwrap_or_default();
    if parts.len() > 2 {
        return Err("快速新增最多只能包含计划时间和提前提醒分钟两个分段。".into());
    }
    let planned_at = if let Some(value) = parts.first() {
        let value = value.trim();
        if value.is_empty() {
            return Err("计划时间不能为空。".into());
        }
        Some(
            parse_planned_time(value, now)?
                .format("%Y-%m-%d %H:%M:%S")
                .to_string(),
        )
    } else {
        None
    };
    let reminder_lead_minutes = if let Some(value) = parts
        .get(1)
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
    {
        let minutes = value
            .parse::<i64>()
            .map_err(|_| "提醒提前分钟数必须是非负整数。".to_string())?;
        if minutes < 0 {
            return Err("提醒提前分钟数必须是非负整数。".into());
        }
        minutes
    } else {
        default_remind_minutes
    };

    Ok(ParsedQuickText {
        content,
        planned_at,
        reminder_lead_minutes,
    })
}

fn parse_planned_time(value: &str, now: NaiveDateTime) -> Result<NaiveDateTime, String> {
    let value = value.to_ascii_uppercase();
    if !value.is_ascii() {
        return Err("计划时间格式无效。".into());
    }
    if value.starts_with('+') {
        let days = value
            .chars()
            .take_while(|character| *character == '+')
            .count() as i64;
        let clock = parse_clock(&value[days as usize..])?;
        let date = now
            .date()
            .checked_add_signed(Duration::days(days))
            .ok_or_else(|| "计划时间超出有效范围。".to_string())?;
        return Ok(date.and_time(clock));
    }

    if value.starts_with('W') {
        let weeks = value
            .chars()
            .take_while(|character| *character == 'W')
            .count() as i64;
        let suffix = &value[weeks as usize..];
        let (weekday, clock_text) = if suffix.len() == 5 {
            let day = suffix[..1]
                .parse::<u32>()
                .map_err(|_| "周计划时间格式无效。".to_string())?;
            if !(1..=7).contains(&day) {
                return Err("星期必须为 1 到 7。".into());
            }
            (weekday_from_monday(day), &suffix[1..])
        } else if suffix.len() == 4 {
            (now.weekday(), suffix)
        } else {
            return Err("周计划时间格式无效。".into());
        };
        let current_monday =
            now.date() - Duration::days(i64::from(now.weekday().number_from_monday() - 1));
        let target_date = current_monday
            .checked_add_signed(Duration::days(
                weeks * 7 + i64::from(weekday.number_from_monday() - 1),
            ))
            .ok_or_else(|| "计划时间超出有效范围。".to_string())?;
        return Ok(target_date.and_time(parse_clock(clock_text)?));
    }

    if value.starts_with('H') || value.starts_with('M') {
        return parse_relative_time(&value, now);
    }

    let clock = match value.len() {
        4 => parse_clock(&value)?,
        6 => {
            let day = value[..2]
                .parse::<u32>()
                .map_err(|_| "日期格式无效。".to_string())?;
            date_with_time(now.year(), now.month(), day, &value[2..])?
        }
        8 => {
            let month = value[..2]
                .parse::<u32>()
                .map_err(|_| "日期格式无效。".to_string())?;
            let day = value[2..4]
                .parse::<u32>()
                .map_err(|_| "日期格式无效。".to_string())?;
            date_with_time(now.year(), month, day, &value[4..])?
        }
        12 => {
            let year = value[..4]
                .parse::<i32>()
                .map_err(|_| "日期格式无效。".to_string())?;
            let month = value[4..6]
                .parse::<u32>()
                .map_err(|_| "日期格式无效。".to_string())?;
            let day = value[6..8]
                .parse::<u32>()
                .map_err(|_| "日期格式无效。".to_string())?;
            date_with_time(year, month, day, &value[8..])?
        }
        _ => return Err("计划时间格式无效。".into()),
    };

    let date = match value.len() {
        4 => Some(now.date()),
        6 => NaiveDate::from_ymd_opt(
            now.year(),
            now.month(),
            value[..2]
                .parse::<u32>()
                .map_err(|_| "日期格式无效。".to_string())?,
        ),
        8 => NaiveDate::from_ymd_opt(
            now.year(),
            value[..2]
                .parse::<u32>()
                .map_err(|_| "日期格式无效。".to_string())?,
            value[2..4]
                .parse::<u32>()
                .map_err(|_| "日期格式无效。".to_string())?,
        ),
        12 => NaiveDate::from_ymd_opt(
            value[..4]
                .parse::<i32>()
                .map_err(|_| "日期格式无效。".to_string())?,
            value[4..6]
                .parse::<u32>()
                .map_err(|_| "日期格式无效。".to_string())?,
            value[6..8]
                .parse::<u32>()
                .map_err(|_| "日期格式无效。".to_string())?,
        ),
        _ => unreachable!(),
    }
    .ok_or_else(|| "计划日期无效。".to_string())?;
    Ok(date.and_time(clock))
}

fn date_with_time(year: i32, month: u32, day: u32, clock: &str) -> Result<NaiveTime, String> {
    NaiveDate::from_ymd_opt(year, month, day).ok_or_else(|| "计划日期无效。".to_string())?;
    parse_clock(clock)
}

fn parse_clock(value: &str) -> Result<NaiveTime, String> {
    if value.len() != 4 || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err("时间格式应为 HHmm。".into());
    }
    let hour = value[..2]
        .parse::<u32>()
        .map_err(|_| "时间格式无效。".to_string())?;
    let minute = value[2..]
        .parse::<u32>()
        .map_err(|_| "时间格式无效。".to_string())?;
    NaiveTime::from_hms_opt(hour, minute, 0).ok_or_else(|| "计划时间无效。".into())
}

fn weekday_from_monday(day: u32) -> Weekday {
    match day {
        1 => Weekday::Mon,
        2 => Weekday::Tue,
        3 => Weekday::Wed,
        4 => Weekday::Thu,
        5 => Weekday::Fri,
        6 => Weekday::Sat,
        _ => Weekday::Sun,
    }
}

fn parse_relative_time(value: &str, now: NaiveDateTime) -> Result<NaiveDateTime, String> {
    let (hours, minutes) = if let Some(minutes) = value.strip_prefix('M') {
        (
            0_i64,
            minutes
                .parse::<i64>()
                .map_err(|_| "相对时间格式无效。".to_string())?,
        )
    } else {
        let body = value
            .strip_prefix('H')
            .ok_or_else(|| "相对时间格式无效。".to_string())?;
        let mut parts = body.split('M');
        let hours = parts
            .next()
            .unwrap_or_default()
            .parse::<i64>()
            .map_err(|_| "相对时间格式无效。".to_string())?;
        let minutes = parts
            .next()
            .unwrap_or("0")
            .parse::<i64>()
            .map_err(|_| "相对时间格式无效。".to_string())?;
        if parts.next().is_some() {
            return Err("相对时间格式无效。".into());
        }
        (hours, minutes)
    };
    if hours < 0 || minutes < 0 || (hours == 0 && minutes == 0) {
        return Err("相对时间必须大于零。".into());
    }
    let total_minutes = hours
        .checked_mul(60)
        .and_then(|hours| hours.checked_add(minutes))
        .ok_or_else(|| "计划时间超出有效范围。".to_string())?;
    let duration =
        Duration::try_minutes(total_minutes).ok_or_else(|| "计划时间超出有效范围。".to_string())?;
    now.checked_add_signed(duration)
        .ok_or_else(|| "计划时间超出有效范围。".into())
}

pub fn update_item(
    app: &AppHandle,
    id: &str,
    content: String,
    planned_at: Option<String>,
    notes: String,
) -> Result<TotoItem, String> {
    let planned = normalize_planned_time(planned_at)?;
    let reminder_minutes = load_default_remind_minutes(app)?;
    let reminder = planned
        .as_deref()
        .map(|value| shift_time(value, -reminder_minutes))
        .transpose()?;
    update_item_full(app, id, content, planned, reminder, notes)
}

pub fn update_item_full(
    app: &AppHandle,
    id: &str,
    content: String,
    planned_at: Option<String>,
    reminder_at: Option<String>,
    notes: String,
) -> Result<TotoItem, String> {
    let _guard = lock_item_writes()?;
    let content = validate_content(content)?;
    let planned_at = normalize_planned_time(planned_at)?;
    let reminder_at = normalize_planned_time(reminder_at)?;
    let mut items = load_items(app)?;
    let item = items
        .iter_mut()
        .find(|item| item.id == id)
        .ok_or_else(|| "事项不存在或已被外部修改。".to_string())?;

    if item.reminder_at != reminder_at {
        item.reminder_at = reminder_at;
        item.reminder_status = if item.reminder_at.is_some() {
            "未提醒".into()
        } else {
            "无提醒".into()
        };
        item.reminded_at = None;
    }
    item.content = content;
    item.planned_at = planned_at;
    item.notes = notes;
    let updated = item.clone();
    save_items_at(&tool_path(app, ITEMS_FILE)?, &items)?;
    Ok(updated)
}

pub fn finish_item(app: &AppHandle, id: &str, completed: bool) -> Result<(), String> {
    finish_item_with_note(app, id, completed, None)
}

pub fn finish_item_with_note(
    app: &AppHandle,
    id: &str,
    completed: bool,
    note: Option<String>,
) -> Result<(), String> {
    let _guard = lock_item_writes()?;
    let mut items = load_items(app)?;
    let index = items
        .iter()
        .position(|item| item.id == id)
        .ok_or_else(|| "事项不存在或已被外部修改。".to_string())?;
    let item = items.remove(index);
    log::debug!("ToTo 结束前详情={item:?} 完成={completed} 备注={note:?}");
    let mut history = load_history_at(&tool_path(app, HISTORY_FILE)?)?;
    history.push(TotoHistoryItem {
        id: item.id,
        content: item.content,
        planned_at: item.planned_at,
        reminder_at: item.reminder_at,
        created_at: item.created_at,
        created_order: item.created_order,
        end_status: if completed {
            "已完成".into()
        } else {
            "已取消".into()
        },
        ended_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        notes: note.unwrap_or(item.notes),
    });

    save_history_at(&tool_path(app, HISTORY_FILE)?, &history)?;
    save_items_at(&tool_path(app, ITEMS_FILE)?, &items)?;
    log::debug!("ToTo 结束后详情={:?}", history.last());
    Ok(())
}

fn validate_content(content: String) -> Result<String, String> {
    let content = content.trim().to_string();
    if content.is_empty() {
        return Err("事项内容不能为空。".into());
    }
    if content.contains(['\r', '\n']) {
        return Err("事项内容不能包含换行。".into());
    }
    Ok(content)
}

fn normalize_planned_time(value: Option<String>) -> Result<Option<String>, String> {
    value
        .filter(|value| !value.trim().is_empty())
        .map(|value| {
            let parsed = NaiveDateTime::parse_from_str(&value, "%Y-%m-%d %H:%M")
                .or_else(|_| NaiveDateTime::parse_from_str(&value, "%Y-%m-%d %H:%M:%S"))
                .map_err(|_| "计划时间格式无效。".to_string())?;
            Ok(parsed.format("%Y-%m-%d %H:%M:%S").to_string())
        })
        .transpose()
}

fn shift_time(value: &str, minutes: i64) -> Result<String, String> {
    let parsed = NaiveDateTime::parse_from_str(value, "%Y-%m-%d %H:%M:%S")
        .map_err(|_| "事项中的时间格式无效。".to_string())?;
    let duration =
        Duration::try_minutes(minutes).ok_or_else(|| "提醒时间超出有效范围。".to_string())?;
    let shifted = parsed
        .checked_add_signed(duration)
        .ok_or_else(|| "提醒时间超出有效范围。".to_string())?;
    Ok(shifted.format("%Y-%m-%d %H:%M:%S").to_string())
}

fn tool_path(app: &AppHandle, file_name: &str) -> Result<PathBuf, String> {
    let settings = AppSettings::load(app)?;
    let directory = PathBuf::from(settings.data_root).join("tools").join("toto");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory.join(file_name))
}

pub fn items_path(app: &AppHandle) -> Result<PathBuf, String> {
    tool_path(app, ITEMS_FILE)
}

fn read_config(app: &AppHandle) -> Result<Value, String> {
    let path = tool_path(app, "config.json")?;
    let mut cache = CONFIG_CACHE.lock().map_err(|_| "ToTo 配置缓存不可用。")?;
    if let Some(cached) = cache.as_ref().filter(|cached| cached.path == path) {
        log::debug!("缓存命中 名称=ToTo配置 路径={} 值={}", path.display(), cached.value);
        return Ok(cached.value.clone());
    }
    if !fs::exists(&path) {
        write_json_atomic(
            &path,
            &json!({ "settings": { "default_remind_minutes": "5" } }),
        )?;
    }
    let persisted = fs::read(&path).map_err(|error| error.to_string())?;
    let value: Value = serde_json::from_slice(&persisted).map_err(|error| error.to_string())?;
    log::debug!("缓存添加 名称=ToTo配置 路径={} 值={value}", path.display());
    *cache = Some(CachedConfig { path, value: value.clone() });
    Ok(value)
}

fn read_config_from_disk(path: &Path) -> Result<Value, String> {
    initialize_config(path)?;
    let contents = fs::read(path).map_err(|error| error.to_string())?;
    serde_json::from_slice(&contents).map_err(|error| error.to_string())
}

fn write_config(path: &Path, value: &Value) -> Result<(), String> {
    let mut cache = CONFIG_CACHE.lock().map_err(|_| "ToTo 配置缓存不可用。")?;
    write_json_atomic(path, value)?;
    log::debug!("缓存失效 名称=ToTo配置 路径={}", path.display());
    *cache = None;
    let value = read_config_from_disk(path)?;
    log::debug!("缓存更新 名称=ToTo配置 路径={} 值={value}", path.display());
    *cache = Some(CachedConfig { path: path.to_path_buf(), value });
    Ok(())
}

fn write_json_atomic(path: &Path, value: &Value) -> Result<(), String> {
    let contents = serde_json::to_vec_pretty(value).map_err(|error| error.to_string())?;
    fs::write_atomic(path, contents).map_err(|error| error.to_string())
}

fn load_history_at(path: &Path) -> Result<Vec<TotoHistoryItem>, String> {
    if !fs::exists(path) {
        save_history_at(path, &[])?;
    }
    read_csv(path)
}

fn read_csv<T: for<'de> Deserialize<'de>>(path: &Path) -> Result<Vec<T>, String> {
    let mut bytes = fs::read(path)
        .map_err(|error| format!("无法读取业务数据 {}：{error}", path.display()))?;
    if bytes.starts_with(CSV_BOM) {
        bytes.drain(..CSV_BOM.len());
    }
    csv::ReaderBuilder::new()
        .has_headers(true)
        .from_reader(bytes.as_slice())
        .deserialize()
        .collect::<Result<Vec<T>, csv::Error>>()
        .map_err(|error| format!("无法解析业务数据 {}：{error}", path.display()))
}

fn save_items_at(path: &Path, items: &[TotoItem]) -> Result<(), String> {
    write_csv(
        path,
        items,
        &[
            "事项ID",
            "事项内容",
            "计划时间",
            "提醒时间",
            "创建时间",
            "创建序号",
            "提醒状态",
            "响铃时间",
            "备注",
        ],
    )
}

fn save_history_at(path: &Path, items: &[TotoHistoryItem]) -> Result<(), String> {
    write_csv(
        path,
        items,
        &[
            "事项ID",
            "事项内容",
            "计划时间",
            "提醒时间",
            "创建时间",
            "创建序号",
            "结束状态",
            "结束时间",
            "备注",
        ],
    )
}

fn write_csv<T: Serialize>(path: &Path, rows: &[T], headers: &[&str]) -> Result<(), String> {
    let mut writer = csv::WriterBuilder::new()
        .has_headers(false)
        .from_writer(Vec::new());
    writer
        .write_record(headers)
        .map_err(|error| error.to_string())?;
    for row in rows {
        writer.serialize(row).map_err(|error| error.to_string())?;
    }
    let body = writer.into_inner().map_err(|error| error.to_string())?;
    let mut contents = Vec::with_capacity(CSV_BOM.len() + body.len());
    contents.extend_from_slice(CSV_BOM);
    contents.extend_from_slice(&body);

    fs::write_atomic(path, contents).map_err(|error| error.to_string())
}
