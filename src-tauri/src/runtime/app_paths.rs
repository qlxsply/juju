use crate::{
    filesystem::file_io,
    runtime::app_environment::{AppEnvironment, ENV},
};
use std::path::{Path, PathBuf};

pub const DATA_ROOT_POINTER: &str = "data-location.json";
pub const PENDING_DATA_ROOT_POINTER: &str = "data-location.pending.json";

pub struct AppPaths {
    root: PathBuf,
}

impl AppPaths {
    pub fn initialize() -> Result<Self, String> {
        let paths = match ENV {
            AppEnvironment::Development => {
                let exe =
                    std::env::current_exe().map_err(|e| format!("无法定位可执行文件：{e}"))?;
                Self::development(&exe)?
            }
            AppEnvironment::Production => Self::installed().map_err(|e| e.to_string())?,
        };
        paths.prepare()?;
        Ok(paths)
    }

    // Uninstall needs the same location without creating directories or probing writes.
    pub fn installed() -> std::io::Result<Self> {
        let local = dirs::data_local_dir()
            .ok_or_else(|| std::io::Error::other("找不到本机应用数据目录"))?;
        Ok(Self::production(&local))
    }

    pub(crate) fn development(exe: &Path) -> Result<Self, String> {
        Ok(Self {
            root: exe
                .parent()
                .ok_or("无法定位程序所在目录。")?
                .join("juju-dev"),
        })
    }

    pub fn production(local: &Path) -> Self {
        Self {
            root: local.join("juju"),
        }
    }

    fn prepare(&self) -> Result<(), String> {
        for dir in [
            self.root.clone(),
            self.logs_dir(),
            self.runtime_dir(),
            self.cache_dir(),
            self.webview_dir(),
        ] {
            let error = |e| format!("无法初始化应用目录 {}：{e}", dir.display());
            std::fs::create_dir_all(&dir).map_err(error)?;
            if file_io::redirected(&std::fs::symlink_metadata(&dir).map_err(error)?) {
                return Err(format!("应用目录不能重定向：{}", dir.display()));
            }
            let probe = dir.join(format!(".write-test-{}", uuid::Uuid::new_v4()));
            std::fs::File::create_new(&probe).map_err(error)?;
            std::fs::remove_file(probe).map_err(error)?;
        }
        Ok(())
    }

    pub fn app_root(&self) -> &Path {
        &self.root
    }
    pub fn data_location_file(&self) -> PathBuf {
        self.root.join(DATA_ROOT_POINTER)
    }
    pub fn pending_data_location_file(&self) -> PathBuf {
        self.root.join(PENDING_DATA_ROOT_POINTER)
    }
    pub fn default_data_root(&self) -> PathBuf {
        self.root.join("data")
    }
    pub fn logs_dir(&self) -> PathBuf {
        self.root.join("logs")
    }
    pub fn runtime_dir(&self) -> PathBuf {
        self.root.join("runtime")
    }
    pub fn cache_dir(&self) -> PathBuf {
        self.root.join("cache")
    }
    pub fn webview_dir(&self) -> PathBuf {
        self.root.join("webview")
    }
    pub fn updater_dir(&self) -> Result<PathBuf, String> {
        self.runtime_subdir(&["updater"])
    }

    pub fn tool_runtime_dir(
        &self,
        tool: &str,
        root: &crate::runtime::data_root::DataRoot,
    ) -> Result<PathBuf, String> {
        if crate::registry::builtin_tools::get(tool).is_none() {
            return Err("工具标识无效。".into());
        }
        self.runtime_subdir(&["tools", tool, &root.key])
    }

    fn runtime_subdir(&self, parts: &[&str]) -> Result<PathBuf, String> {
        let mut dir = self.root.clone();
        for part in std::iter::once("runtime").chain(parts.iter().copied()) {
            dir.push(part);
            file_io::create_dir_all(&dir).map_err(|e| e.to_string())?;
            if file_io::redirected(&file_io::symlink_metadata(&dir).map_err(|e| e.to_string())?) {
                return Err(format!("运行目录不能重定向：{}", dir.display()));
            }
        }
        Ok(dir)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moving_executable_changes_only_the_development_root() {
        let base = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let dev = AppPaths::development(&base.join("a/juju.exe")).unwrap();
        let moved = AppPaths::development(&base.join("b/juju.exe")).unwrap();
        let prod = AppPaths::production(&base);
        assert_eq!(dev.app_root(), base.join("a/juju-dev"));
        dev.prepare().unwrap();
        assert!(!moved.app_root().exists());
        assert!(!prod.app_root().exists());
        std::fs::write(moved.app_root().parent().unwrap(), b"blocked").unwrap();
        assert!(moved.prepare().is_err());
        assert!(!prod.app_root().exists());
        std::fs::remove_dir_all(base).unwrap();
    }
}
