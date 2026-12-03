use tauri::AppHandle;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

const CACHE_IDLE_LIMIT: Duration = Duration::from_secs(10 * 60);
static LIFECYCLE: LazyLock<Mutex<HashMap<&'static str, Option<Instant>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub struct ToolRegistration {
    pub id: &'static str,
    pub check: fn(&AppHandle) -> Result<(), String>,
    pub start: Option<fn(&AppHandle, bool) -> Result<(), String>>,
    pub stop: Option<fn(&AppHandle) -> Result<(), String>>,
    pub owns_extra_window: fn(&str) -> bool,
}

impl ToolRegistration {
    pub fn start_checked(&self, app: &AppHandle, strict: bool) -> Result<(), String> {
        check_then_start(
            || self.prepare(app).map(|_| ()),
            || match self.start {
                Some(start) => start(app, strict),
                None => Ok(()),
            },
        )
    }

    pub fn prepare(&self, app: &AppHandle) -> Result<bool, String> {
        let mut states = LIFECYCLE.lock().map_err(|_| "工具启动状态不可用。")?;
        let reload = needs_reload(states.get(self.id).copied(), Instant::now());
        log::debug!("工具缓存检查 工具={} 需要重载={reload}", self.id);
        if reload {
            log::debug!("工具缓存失效或首次加载 工具={}", self.id);
            (self.check)(app)?;
        }
        states.insert(self.id, None);
        log::debug!("工具缓存激活 工具={}", self.id);
        Ok(reload)
    }

    pub fn idle(&self) -> Result<(), String> {
        LIFECYCLE.lock().map_err(|_| "工具启动状态不可用。")?
            .insert(self.id, Some(Instant::now()));
        log::debug!("工具缓存进入闲置 工具={}", self.id);
        Ok(())
    }
}

fn needs_reload(state: Option<Option<Instant>>, now: Instant) -> bool {
    match state {
        None => true,
        Some(None) => false,
        Some(Some(last)) => now.saturating_duration_since(last) >= CACHE_IDLE_LIMIT,
    }
}

fn check_then_start(
    check: impl FnOnce() -> Result<(), String>,
    start: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    check()?;
    start()
}

fn startup_sequence<T>(
    tools: &[T],
    mut check: impl FnMut(&T) -> Result<(), String>,
    after_checks: impl FnOnce() -> Result<(), String>,
    mut start: impl FnMut(&T) -> Result<(), String>,
) -> Result<(), String> {
    for tool in tools { check(tool)?; }
    after_checks()?;
    for tool in tools { start(tool)?; }
    Ok(())
}

pub fn initialize_all(
    app: &AppHandle,
    enabled: &std::collections::BTreeMap<String, bool>,
    after_checks: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    startup_sequence(
        TOOLS,
        |tool| {
            (tool.check)(app).map_err(|error| format!("工具 {} 启动检测失败：{error}", tool.id))?;
            tool.idle()
        },
        after_checks,
        |tool| {
            if enabled.get(tool.id).copied().unwrap_or(true) && tool.start.is_some() {
                tool.start_checked(app, false)
                    .map_err(|error| format!("工具 {} 启动失败：{error}", tool.id))?;
            }
            Ok(())
        },
    )
}

#[cfg(test)]
mod tests {
    use super::{check_then_start, needs_reload, startup_sequence};
    use std::cell::RefCell;
    use std::time::{Duration, Instant};

    #[test]
    fn starts_only_after_a_successful_check() {
        let events = RefCell::new(Vec::new());
        check_then_start(
            || { events.borrow_mut().push("check"); Ok(()) },
            || { events.borrow_mut().push("start"); Ok(()) },
        ).unwrap();
        assert_eq!(*events.borrow(), ["check", "start"]);
        events.borrow_mut().clear();
        assert!(check_then_start(
            || { events.borrow_mut().push("check"); Err("invalid".into()) },
            || { events.borrow_mut().push("start"); Ok(()) },
        ).is_err());
        assert_eq!(*events.borrow(), ["check"]);
    }

    #[test]
    fn idle_cache_expires_after_ten_minutes_not_while_running() {
        let now = Instant::now();
        assert!(needs_reload(None, now));
        assert!(!needs_reload(Some(None), now + Duration::from_secs(3600)));
        assert!(!needs_reload(Some(Some(now)), now + Duration::from_secs(599)));
        assert!(needs_reload(Some(Some(now)), now + Duration::from_secs(600)));
    }

    #[test]
    fn startup_checks_all_tools_before_starting_any() {
        let events = RefCell::new(Vec::new());
        startup_sequence(
            &["json", "toto", "design-system"],
            |tool| { events.borrow_mut().push(format!("check:{tool}")); Ok(()) },
            || { events.borrow_mut().push("ready".into()); Ok(()) },
            |tool| { events.borrow_mut().push(format!("start:{tool}")); Ok(()) },
        ).unwrap();
        assert_eq!(*events.borrow(), [
            "check:json", "check:toto", "check:design-system", "ready",
            "start:json", "start:toto", "start:design-system",
        ]);
        events.borrow_mut().clear();
        assert!(startup_sequence(
            &["json", "toto", "design-system"],
            |tool| {
                events.borrow_mut().push(format!("check:{tool}"));
                if *tool == "toto" { Err("invalid".into()) } else { Ok(()) }
            },
            || { events.borrow_mut().push("ready".into()); Ok(()) },
            |tool| { events.borrow_mut().push(format!("start:{tool}")); Ok(()) },
        ).is_err());
        assert_eq!(*events.borrow(), ["check:json", "check:toto"]);
    }
}

fn no_extra_window(_: &str) -> bool { false }
fn no_check(_: &AppHandle) -> Result<(), String> { Ok(()) }
fn check_json(app: &AppHandle) -> Result<(), String> {
    crate::settings::refresh_json_tool_settings(app)?;
    crate::json_documents::startup_check(app)
}
fn toto_window(label: &str) -> bool {
    label == "toto" || label == "toto-history"
        || label.starts_with("toto-reminder-") || label.starts_with("toto-daily-")
}

pub static TOOLS: &[ToolRegistration] = &[
    ToolRegistration { id: "json", check: check_json, start: None, stop: None, owns_extra_window: no_extra_window },
    ToolRegistration { id: "toto", check: crate::toto::startup_check, start: Some(crate::start_toto_background), stop: Some(crate::stop_toto_background), owns_extra_window: toto_window },
    ToolRegistration { id: "echo", check: no_check, start: None, stop: None, owns_extra_window: no_extra_window },
    ToolRegistration { id: "kairos", check: no_check, start: None, stop: None, owns_extra_window: no_extra_window },
    ToolRegistration { id: "mysqlschema", check: no_check, start: None, stop: None, owns_extra_window: no_extra_window },
    ToolRegistration { id: "design-system", check: no_check, start: None, stop: None, owns_extra_window: no_extra_window },
];

pub fn get(id: &str) -> Option<&'static ToolRegistration> {
    TOOLS.iter().find(|tool| tool.id == id)
}
