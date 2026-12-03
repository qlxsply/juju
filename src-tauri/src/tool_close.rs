use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, mpsc};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

type Pending = HashMap<String, (String, mpsc::Sender<bool>)>;

/// All windows must agree and the observed window set must remain stable.
pub fn check_in_order(
    labels: &[String],
    mut check: impl FnMut(&str) -> Result<bool, String>,
    current_labels: impl FnOnce() -> Vec<String>,
) -> Result<bool, String> {
    for label in labels {
        if !check(label)? {
            return Ok(false);
        }
    }
    if current_labels() != labels {
        return Err("退出检查期间工具窗口发生变化，请重新退出。".into());
    }
    Ok(true)
}

/// Apply pending exit changes only after every window has agreed to close.
pub fn apply_after_checks(
    check: impl FnOnce() -> Result<bool, String>,
    apply: impl FnOnce() -> Result<(), String>,
) -> Result<bool, String> {
    if !check()? {
        return Ok(false);
    }
    apply()?;
    Ok(true)
}

/// Stop at the first failure; only the window whose destruction failed is restored.
pub fn destroy_in_order(
    labels: &[String],
    mut destroy: impl FnMut(&str) -> Result<(), String>,
    mut restore: impl FnMut(&str) -> Result<(), String>,
) -> Result<(), String> {
    for label in labels {
        if let Err(error) = destroy(label) {
            return match restore(label) {
                Ok(()) => Err(format!("无法关闭工具窗口 {label}：{error}")),
                Err(restore_error) => Err(format!("无法关闭工具窗口 {label}：{error}；恢复窗口失败：{restore_error}")),
            };
        }
    }
    Ok(())
}

#[derive(Default)]
pub struct ToolCloseChecks {
    pending: Mutex<Pending>,
    exiting: AtomicBool,
}

impl ToolCloseChecks {
    pub fn begin_exit(&self) -> bool {
        self.exiting.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_ok()
    }

    pub fn end_exit(&self) {
        self.exiting.store(false, Ordering::Release);
    }

    pub fn is_busy(&self) -> bool {
        self.exiting.load(Ordering::Acquire)
    }

    fn insert(&self, request: &str, label: &str, sender: mpsc::Sender<bool>) -> Result<(), String> {
        self.pending.lock().map_err(|_| "关闭检测不可用。")?
            .insert(request.to_string(), (label.to_string(), sender));
        Ok(())
    }

    pub fn respond(&self, request: &str, label: &str, allowed: bool) -> Result<(), String> {
        let mut pending = self.pending.lock().map_err(|_| "关闭检测不可用。")?;
        match pending.get(request) {
            Some((expected, _)) if expected == label => {}
            _ => return Err("关闭检测请求无效或已过期。".into()),
        }
        let (_, sender) = pending.remove(request).ok_or("关闭检测请求已过期。")?;
        sender.send(allowed).map_err(|_| "关闭检测已结束。".into())
    }

    pub fn check_window(&self, app: &AppHandle, label: &str, reason: &str) -> Result<bool, String> {
        if app.get_webview_window(label).is_none() {
            return Ok(true);
        }
        let request = uuid::Uuid::new_v4().to_string();
        let (sender, receiver) = mpsc::channel();
        self.insert(&request, label, sender)?;
        let sent = app.emit_to(label, "app:prepare-tool-close", serde_json::json!({
            "requestId": request,
            "reason": reason,
        }));
        let result = match sent {
            Ok(()) => receiver.recv_timeout(Duration::from_secs(300))
                .map_err(|_| format!("等待窗口 {label} 的关闭检测超时。")),
            Err(error) => Err(format!("无法请求窗口 {label} 的关闭检测：{error}")),
        };
        if let Ok(mut pending) = self.pending.lock() {
            pending.remove(&request);
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::{ToolCloseChecks, apply_after_checks, check_in_order, destroy_in_order};
    use std::cell::RefCell;
    use std::sync::mpsc;

    #[test]
    fn pending_exit_changes_are_applied_only_after_successful_checks() {
        let applied = std::cell::Cell::new(false);
        assert!(!apply_after_checks(
            || Ok(false),
            || {
                applied.set(true);
                Ok(())
            }
        ).unwrap());
        assert!(!applied.get());
        assert!(apply_after_checks(
            || Err("检查失败".into()),
            || {
                applied.set(true);
                Ok(())
            }
        ).is_err());
        assert!(!applied.get());
        assert!(apply_after_checks(
            || Ok(true),
            || {
                applied.set(true);
                Ok(())
            }
        ).unwrap());
        assert!(applied.get());
        assert!(apply_after_checks(|| Ok(true), || Err("写入失败".into())).is_err());
    }

    #[test]
    fn responses_are_bound_to_the_expected_window_and_request() {
        let checks = ToolCloseChecks::default();
        let (sender, receiver) = mpsc::channel();
        checks.insert("request", "tool-json", sender).unwrap();
        assert!(checks.respond("request", "toto", true).is_err());
        checks.respond("request", "tool-json", false).unwrap();
        assert!(!receiver.recv().unwrap());
        assert!(checks.respond("request", "tool-json", true).is_err());
    }

    #[test]
    fn exit_attempts_are_serialized() {
        let checks = ToolCloseChecks::default();
        assert!(checks.begin_exit());
        assert!(!checks.begin_exit());
        checks.end_exit();
        assert!(checks.begin_exit());
    }

    #[test]
    fn close_check_stops_on_veto_or_error() {
        let labels = ["a", "b", "c"].map(String::from);
        let visited = RefCell::new(Vec::new());
        let result = check_in_order(&labels, |label| {
            visited.borrow_mut().push(label.to_owned());
            Ok(label != "b")
        }, || panic!("veto must not inspect or close further windows"));
        assert_eq!(result.unwrap(), false);
        assert_eq!(*visited.borrow(), ["a", "b"]);
        assert!(check_in_order(&labels, |_| Err("检查失败".into()), || Vec::new()).is_err());
    }

    #[test]
    fn close_check_rejects_window_set_changes() {
        let labels = ["a", "b"].map(String::from);
        assert!(check_in_order(&labels, |_| Ok(true), || vec!["a".into()]).is_err());
        assert!(check_in_order(&labels, |_| Ok(true), || labels.to_vec()).unwrap());
    }

    #[test]
    fn destruction_stops_on_failure_and_only_restores_failed_window() {
        let labels = ["a", "b", "c"].map(String::from);
        let destroyed = RefCell::new(Vec::new());
        let restored = RefCell::new(Vec::new());
        let result = destroy_in_order(
            &labels,
            |label| {
                destroyed.borrow_mut().push(label.to_string());
                if label == "b" { Err("测试失败".into()) } else { Ok(()) }
            },
            |label| { restored.borrow_mut().push(label.to_string()); Ok(()) },
        );
        assert!(result.unwrap_err().contains("无法关闭工具窗口 b"));
        assert_eq!(*destroyed.borrow(), ["a", "b"]);
        assert_eq!(*restored.borrow(), ["b"]);
    }

    #[test]
    fn restoration_error_is_reported() {
        let result = destroy_in_order(
            &["a".into()],
            |_| Err("销毁失败".into()),
            |_| Err("恢复失败".into()),
        );
        assert!(result.unwrap_err().contains("恢复窗口失败：恢复失败"));
    }
}
