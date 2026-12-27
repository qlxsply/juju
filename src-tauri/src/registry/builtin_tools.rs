use serde::Deserialize;
use std::collections::BTreeMap;
use std::sync::LazyLock;

type EmbeddedTool = (&'static str, &'static [u8], Option<&'static str>);
#[derive(Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum BackgroundStart {
    #[default]
    Startup,
    OnDemand,
}
const EMBEDDED: &[EmbeddedTool] = include!(concat!(env!("OUT_DIR"), "/builtin_tools.rs"));

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub aliases: Vec<String>,
    pub default_key: String,
    #[serde(default)]
    pub settings: bool,
    #[serde(default)]
    pub shortcut_settings: bool,
    pub windows: BTreeMap<String, WindowSpec>,
    #[serde(default)]
    pub background_start: BackgroundStart,
    #[serde(skip)]
    pub icon: &'static [u8],
    #[serde(skip)]
    pub background: Option<&'static str>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowSpec {
    pub title: String,
    pub width: f64,
    pub height: f64,
    pub min_width: Option<f64>,
    pub min_height: Option<f64>,
    pub maximize_on_first_open: Option<String>,
    #[serde(default = "yes")]
    pub resizable: bool,
    #[serde(default)]
    pub temporary: bool,
    #[serde(default)]
    pub prewarm: bool,
    #[serde(default)]
    pub evictable: bool,
    #[serde(default)]
    pub keyed: bool,
    #[serde(default)]
    pub cascade: bool,
    #[serde(default)]
    pub fit_height: bool,
    #[serde(default)]
    pub return_to_launcher: bool,
}

fn yes() -> bool {
    true
}

pub static TOOLS: LazyLock<Vec<Manifest>> = LazyLock::new(|| {
    EMBEDDED
        .iter()
        .map(|(json, icon, background)| {
            let mut spec: Manifest =
                serde_json::from_str(json).expect("validated built-in manifest");
            spec.icon = icon;
            spec.background = *background;
            spec
        })
        .collect()
});

pub fn get(id: &str) -> Option<&'static Manifest> {
    TOOLS.iter().find(|tool| tool.id == id)
}

pub fn resolve(id: &str) -> Option<&'static Manifest> {
    get(id).or_else(|| {
        TOOLS
            .iter()
            .find(|tool| tool.aliases.iter().any(|alias| alias == id))
    })
}

pub fn window_label(tool: &str, window: &str, key: Option<&str>) -> Result<String, String> {
    let spec = get(tool)
        .and_then(|tool| tool.windows.get(window))
        .ok_or("未知工具窗口。")?;
    match key {
        None if !spec.keyed => Ok(format!("builtin:{tool}:{window}")),
        Some(key)
            if spec.keyed
                && !key.is_empty()
                && key.len() <= 96
                && key
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_')) =>
        {
            Ok(format!("builtin:{tool}:{window}:{key}"))
        }
        _ => Err("工具窗口实例键无效。".into()),
    }
}

pub fn window_identity(label: &str) -> Option<(&str, &str)> {
    let mut parts = label.strip_prefix("builtin:")?.split(':');
    let (tool, window, key) = (parts.next()?, parts.next()?, parts.next());
    if parts.next().is_some() || window_label(tool, window, key).ok()?.as_str() != label {
        return None;
    }
    Some((tool, window))
}

pub fn window_spec(label: &str) -> Option<&'static WindowSpec> {
    let (tool, window) = window_identity(label)?;
    get(tool)?.windows.get(window)
}

#[cfg(test)]
#[test]
fn tauri_consumes_the_generated_window_capabilities() {
    let capabilities: serde_json::Value =
        serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/capabilities.json"))).unwrap();
    let generated = &capabilities["builtin-json_main"];
    assert_eq!(
        generated["windows"],
        serde_json::json!(["builtin:json:main"])
    );
    assert!(
        generated["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|permission| permission == "core:window:allow-start-resize-dragging")
    );
    assert!(
        !capabilities["tool-window"]["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|permission| permission == "core:window:allow-start-resize-dragging")
    );
}
