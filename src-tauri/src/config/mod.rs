pub(crate) mod commands;
pub(crate) mod config_reconcile;
pub(crate) mod config_store;
pub(crate) mod settings;
pub(crate) mod shortcuts;
pub(crate) mod unified_config;

pub(crate) static SETTINGS_TRANSACTION_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
