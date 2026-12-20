//! Launcher coordinates are physical pixels, independent of per-monitor DPI.
use tauri::PhysicalPosition;

#[derive(Clone, Copy)]
pub struct WorkArea {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
}

pub fn recordable(
    position: PhysicalPosition<i32>,
    visible: bool,
    minimized: bool,
    maximized: bool,
) -> bool {
    visible && !minimized && !maximized && !(position.x <= -32000 && position.y <= -32000)
}

/// Restore only when the old window overlaps a current work area; otherwise center.
pub fn restore(
    position: PhysicalPosition<i32>,
    areas: &[WorkArea],
) -> Option<PhysicalPosition<i32>> {
    let mut best: Option<(i64, PhysicalPosition<i32>)> = None;
    for area in areas {
        if !area.scale.is_finite() || area.scale <= 0.0 || area.width == 0 || area.height == 0 {
            continue;
        }
        let left = i64::from(area.x);
        let top = i64::from(area.y);
        let right = left + i64::from(area.width);
        let bottom = top + i64::from(area.height);
        let size = &crate::windows::window_sizes::SHELL.launcher;
        let width = (size.width * area.scale).round() as i64;
        let height = (size.height * area.scale).round() as i64;
        let x = i64::from(position.x);
        let y = i64::from(position.y);
        let overlap_width = (right.min(x + width) - left.max(x)).max(0);
        let overlap_height = (bottom.min(y + height) - top.max(y)).max(0);
        let overlap = overlap_width.saturating_mul(overlap_height);
        if overlap == 0 {
            continue;
        }
        let restored = PhysicalPosition::new(
            x.clamp(left, (right - width).max(left)) as i32,
            y.clamp(top, (bottom - height).max(top)) as i32,
        );
        if best.as_ref().is_none_or(|(current, _)| overlap > *current) {
            best = Some((overlap, restored));
        }
    }
    best.map(|(_, position)| position)
}

#[cfg(test)]
mod tests {
    use super::{WorkArea, recordable, restore};
    use tauri::PhysicalPosition as P;

    #[test]
    fn ignores_minimized_hidden_and_sentinel_positions() {
        assert!(recordable(P::new(150, 100), true, false, false));
        assert!(!recordable(P::new(-32000, -32000), true, false, false));
        assert!(!recordable(P::new(150, 100), true, true, false));
        assert!(!recordable(P::new(150, 100), false, false, false));
        assert!(!recordable(P::new(150, 100), true, false, true));
    }

    #[test]
    fn restores_negative_monitor_and_clamps_to_work_area() {
        let areas = [
            WorkArea {
                x: -1920,
                y: 0,
                width: 1920,
                height: 1040,
                scale: 1.0,
            },
            WorkArea {
                x: 0,
                y: 0,
                width: 2560,
                height: 1400,
                scale: 1.5,
            },
        ];
        assert_eq!(
            restore(P::new(-1500, 100), &areas),
            Some(P::new(-1500, 100))
        );
        assert_eq!(
            restore(P::new(-1850, 900), &areas),
            Some(P::new(-1850, 576))
        );
        assert_eq!(restore(P::new(2300, 1200), &areas), Some(P::new(1432, 704)));
        assert_eq!(restore(P::new(5000, 5000), &areas), None);
        assert_eq!(restore(P::new(-32000, -32000), &areas), None);
    }
}
