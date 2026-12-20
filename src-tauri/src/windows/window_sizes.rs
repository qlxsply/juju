use serde::Deserialize;
use std::sync::LazyLock;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Size {
    pub width: f64,
    pub height: f64,
    pub min_width: f64,
    pub min_height: f64,
}

#[derive(Deserialize)]
pub struct Shell {
    pub launcher: Size,
    pub settings: Size,
}

pub static SHELL: LazyLock<Shell> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../src/app/window-sizes.json"))
        .expect("invalid shell window sizes")
});

pub const GRID: f64 = 4.0;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::registry::builtin_tools;

    #[test]
    fn declared_window_sizes_fit_the_layout_grid() {
        let check = |name: &str, width: f64, height: f64, min_width: f64, min_height: f64| {
            for value in [width, height, min_width, min_height] {
                assert!(value > 0.0 && value % GRID == 0.0, "{name}: {value}");
            }
            assert!(width >= min_width && height >= min_height, "{name}");
        };
        for size in [&SHELL.launcher, &SHELL.settings] {
            check(
                "shell",
                size.width,
                size.height,
                size.min_width,
                size.min_height,
            );
        }
        for tool in builtin_tools::TOOLS.iter() {
            for (name, size) in &tool.windows {
                check(
                    &format!("{}:{name}", tool.id),
                    size.width,
                    size.height,
                    size.min_width.unwrap_or(size.width),
                    size.min_height.unwrap_or(size.height),
                );
            }
        }
    }

    #[test]
    fn golden_windows_use_the_nearest_grid_point() {
        let phi = (1.0 + 5.0_f64.sqrt()) / 2.0;
        let snap = |x: f64| (x / GRID).round() * GRID;
        assert_eq!(SHELL.launcher.width, snap(SHELL.launcher.height * phi));
        let toto = builtin_tools::get("toto").unwrap();
        for name in ["main", "history", "reminder"] {
            let size = &toto.windows[name];
            assert_eq!(size.height, snap(size.width / phi), "{name}");
        }
    }
}
