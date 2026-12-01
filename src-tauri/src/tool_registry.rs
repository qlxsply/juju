use tauri::AppHandle;

pub struct ToolRegistration {
    pub id: &'static str,
    pub start: Option<fn(&AppHandle, bool) -> Result<(), String>>,
    pub stop: Option<fn(&AppHandle) -> Result<(), String>>,
    pub owns_extra_window: fn(&str) -> bool,
}

fn no_extra_window(_: &str) -> bool { false }
fn toto_window(label: &str) -> bool {
    label == "toto" || label == "toto-history"
        || label.starts_with("toto-reminder-") || label.starts_with("toto-daily-")
}

pub static TOOLS: &[ToolRegistration] = &[
    ToolRegistration { id: "json", start: None, stop: None, owns_extra_window: no_extra_window },
    ToolRegistration { id: "toto", start: Some(crate::start_toto_background), stop: Some(crate::stop_toto_background), owns_extra_window: toto_window },
    ToolRegistration { id: "echo", start: None, stop: None, owns_extra_window: no_extra_window },
    ToolRegistration { id: "kairos", start: None, stop: None, owns_extra_window: no_extra_window },
    ToolRegistration { id: "mysqlschema", start: None, stop: None, owns_extra_window: no_extra_window },
    ToolRegistration { id: "design-system", start: None, stop: None, owns_extra_window: no_extra_window },
];

pub fn get(id: &str) -> Option<&'static ToolRegistration> {
    TOOLS.iter().find(|tool| tool.id == id)
}
