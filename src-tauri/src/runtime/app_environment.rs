use crate::runtime::app_paths::AppPaths;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, Wry};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AppEnvironment {
    Development,
    Production,
}

pub const ENV: AppEnvironment = if cfg!(feature = "production") {
    AppEnvironment::Production
} else {
    AppEnvironment::Development
};

impl AppEnvironment {
    pub fn production(self) -> bool {
        self == Self::Production
    }

    pub fn identifier(self) -> &'static str {
        match self {
            Self::Development => "com.qlxsply.juju.dev",
            Self::Production => "com.qlxsply.juju",
        }
    }

    pub fn title(self, title: &str) -> String {
        match self {
            Self::Development => format!("{title} [DEV]"),
            Self::Production => title.to_owned(),
        }
    }

    pub fn global_shortcuts(self) -> bool {
        self.production() || std::env::args_os().any(|arg| arg == "--dev-global-shortcuts")
    }
}

pub fn window<'a>(
    app: &'a AppHandle,
    label: &str,
    url: WebviewUrl,
    title: &str,
) -> WebviewWindowBuilder<'a, Wry, AppHandle> {
    #[cfg(windows)]
    let devtools = app
        .state::<crate::windows::developer_mode::DeveloperMode>()
        .enabled();
    #[cfg(not(windows))]
    let devtools = !ENV.production();
    let builder = WebviewWindowBuilder::new(app, label, url)
        .title(ENV.title(title))
        .data_directory(app.state::<AppPaths>().webview_dir())
        .devtools(devtools)
        .initialization_script(format!(
            "window.__JUJU_ENV__ = Object.freeze({{ development: {}, globalShortcuts: {} }});window.__JUJU_LOG__={};window.__JUJU_START__={};",
            !ENV.production(),
            ENV.global_shortcuts(),
            crate::logging::policy(),
            serde_json::to_string(&crate::logging::Trace::current()).unwrap_or_default()
        ));
    #[cfg(all(windows, any(debug_assertions, feature = "development-tools")))]
    let builder = builder.initialization_script(
        r#"window.addEventListener("keydown", function blockTauriDevtoolsShortcut(event) {
            if (event.ctrlKey && event.shiftKey && event.code === "KeyI") {
                event.stopPropagation();
            }
        }, true);"#,
    );
    builder
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_channels_have_distinct_matching_identities() {
        for (env, config) in [
            (
                AppEnvironment::Development,
                include_str!("../../tauri.conf.json"),
            ),
            (
                AppEnvironment::Production,
                include_str!("../../tauri.release.conf.json"),
            ),
        ] {
            let config: serde_json::Value = serde_json::from_str(config).unwrap();
            assert_eq!(config["identifier"], env.identifier());
            let features = config["build"]["features"].as_array().unwrap();
            assert_eq!(
                features.iter().any(|value| value == "production"),
                env.production()
            );
            assert_eq!(
                features.iter().any(|value| value == "development-tools"),
                !env.production()
            );
        }
    }
}
