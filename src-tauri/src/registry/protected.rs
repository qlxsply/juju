use super::builtin_tools;
use crate::config::{config_store::ConfigFile, unified_config::UnifiedConfig};
use crate::protected::{Error, Policy};
use serde_json::Value;
use std::sync::LazyLock;
use tauri::{AppHandle, Manager};

pub(crate) const TOOL: &str = "vault";
static OWNER: LazyLock<Option<String>> =
    LazyLock::new(|| builtin_tools::window_label(TOOL, "main", None).ok());

pub(crate) fn window_label() -> Option<&'static str> {
    OWNER.as_deref()
}

pub(crate) fn reserved(tool: &str) -> bool {
    tool == TOOL
}

pub(crate) fn owner(label: &str) -> bool {
    window_label() == Some(label)
}

pub(crate) fn allowed_ttl(seconds: u64) -> bool {
    matches!(seconds, 5 | 10 | 15 | 20)
}

pub(crate) fn settings(app: &AppHandle) -> Result<(Policy, u64), Error> {
    let (values, _) = app
        .state::<UnifiedConfig>()
        .read_tool(ConfigFile::Settings, TOOL)
        .map_err(|_| Error::Io)?;
    parse_settings(values)
}

pub(crate) fn parse_settings(values: Value) -> Result<(Policy, u64), Error> {
    if values["toolEnabled"] != true {
        return Err(Error::Denied);
    }
    let ttl = values["ttl"]
        .as_u64()
        .filter(|n| allowed_ttl(*n))
        .ok_or(Error::Input)?;
    let policy = serde_json::from_value(values).map_err(|_| Error::Input)?;
    Ok((policy, ttl))
}
