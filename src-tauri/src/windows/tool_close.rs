use std::collections::HashMap;
use std::sync::{Mutex, mpsc};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

type Pending = HashMap<String, (String, Option<String>, mpsc::Sender<bool>)>;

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

pub fn destroy_in_order(
    labels: &[String],
    mut destroy: impl FnMut(&str) -> Result<(), String>,
    mut restore: impl FnMut(&str) -> Result<(), String>,
) -> Result<(), String> {
    for label in labels {
        if let Err(error) = destroy(label) {
            return match restore(label) {
                Ok(()) => Err(format!("无法关闭工具窗口 {label}：{error}")),
                Err(restore_error) => Err(format!(
                    "无法关闭工具窗口 {label}：{error}；恢复窗口失败：{restore_error}"
                )),
            };
        }
    }
    Ok(())
}

#[derive(Default)]
pub struct ToolCloseChecks {
    pending: Mutex<Pending>,
    admission: Mutex<Admission>,
    idle: std::sync::Condvar,
}

#[derive(Default)]
struct Admission {
    exiting: bool,
    creating: usize,
}

pub struct CreationLease<'a> {
    checks: &'a ToolCloseChecks,
}

impl Drop for CreationLease<'_> {
    fn drop(&mut self) {
        if let Ok(mut admission) = self.checks.admission.lock() {
            admission.creating -= 1;
            if admission.creating == 0 {
                self.checks.idle.notify_all();
            }
        }
    }
}

impl ToolCloseChecks {
    pub fn wait_for_exit(&self) -> bool {
        let Ok(mut admission) = self.admission.lock() else {
            return false;
        };
        if admission.exiting {
            return false;
        }
        admission.exiting = true;
        while admission.creating != 0 {
            let Ok(next) = self.idle.wait(admission) else {
                return false;
            };
            admission = next;
        }
        true
    }

    pub fn begin_exit(&self) -> bool {
        let Ok(mut admission) = self.admission.lock() else {
            return false;
        };
        if admission.exiting || admission.creating != 0 {
            return false;
        }
        admission.exiting = true;
        true
    }

    pub fn end_exit(&self) {
        if let Ok(mut admission) = self.admission.lock() {
            admission.exiting = false;
        }
    }

    pub fn is_busy(&self) -> bool {
        self.admission
            .lock()
            .map(|admission| admission.exiting)
            .unwrap_or(true)
    }

    pub fn is_idle(&self) -> bool {
        self.admission
            .lock()
            .is_ok_and(|state| !state.exiting && state.creating == 0)
    }

    pub fn begin_creation(&self) -> Result<CreationLease<'_>, String> {
        let mut admission = self.admission.lock().map_err(|_| "窗口创建门禁不可用。")?;
        if admission.exiting {
            return Err("正在退出或停用工具，无法创建窗口。".into());
        }
        admission.creating = admission
            .creating
            .checked_add(1)
            .ok_or("窗口创建数量溢出。")?;
        Ok(CreationLease { checks: self })
    }

    fn insert(
        &self,
        request: &str,
        label: &str,
        instance: Option<&str>,
        sender: mpsc::Sender<bool>,
    ) -> Result<(), String> {
        self.pending.lock().map_err(|_| "关闭检测不可用。")?.insert(
            request.to_string(),
            (label.to_string(), instance.map(str::to_owned), sender),
        );
        Ok(())
    }

    pub fn respond(
        &self,
        request: &str,
        label: &str,
        instance: Option<&str>,
        allowed: bool,
    ) -> Result<(), String> {
        let mut pending = self.pending.lock().map_err(|_| "关闭检测不可用。")?;
        match pending.get(request) {
            Some((expected, expected_instance, _))
                if expected == label && expected_instance.as_deref() == instance => {}
            _ => return Err("关闭检测请求无效或已过期。".into()),
        }
        let (_, _, sender) = pending.remove(request).ok_or("关闭检测请求已过期。")?;
        sender.send(allowed).map_err(|_| "关闭检测已结束。".into())
    }

    pub fn check_window(&self, app: &AppHandle, label: &str, reason: &str) -> Result<bool, String> {
        let Some(window) = app.get_webview_window(label) else {
            return Ok(true);
        };
        super::resources::resume(&window)?;
        let operations = app.state::<crate::windows::window_operations::WindowOperations>();
        let instance = if operations.lock_for(label).is_some() {
            Some(
                operations
                    .current_instance(label)?
                    .ok_or_else(|| format!("窗口 {label} 的实例状态不可用。"))?,
            )
        } else {
            None
        };
        let request = uuid::Uuid::new_v4().to_string();
        let (sender, receiver) = mpsc::channel();
        self.insert(&request, label, instance.as_deref(), sender)?;
        let sent = app.emit_to(
            label,
            "app:prepare-tool-close",
            serde_json::json!({
                "requestId": request,
                "reason": reason,
                "instance": instance,
            }),
        );
        let result = match sent {
            Ok(()) => receiver
                .recv_timeout(if reason == "evict" {
                    Duration::from_secs(1)
                } else {
                    Duration::from_secs(300)
                })
                .map_err(|_| format!("等待窗口 {label} 的关闭检测超时。")),
            Err(error) => Err(format!("无法请求窗口 {label} 的关闭检测：{error}")),
        };
        if let Ok(mut pending) = self.pending.lock() {
            pending.remove(&request);
        }
        let allowed = result?;
        if let Some(instance) = instance.as_deref() {
            if app.get_webview_window(label).is_none() || !operations.is_current(label, instance)? {
                return Err(format!("窗口 {label} 在关闭检查期间发生变化。"));
            }
        }
        Ok(allowed)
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
        assert!(
            !apply_after_checks(
                || Ok(false),
                || {
                    applied.set(true);
                    Ok(())
                }
            )
            .unwrap()
        );
        assert!(!applied.get());
        assert!(
            apply_after_checks(
                || Err("检查失败".into()),
                || {
                    applied.set(true);
                    Ok(())
                }
            )
            .is_err()
        );
        assert!(!applied.get());
        assert!(
            apply_after_checks(
                || Ok(true),
                || {
                    applied.set(true);
                    Ok(())
                }
            )
            .unwrap()
        );
        assert!(applied.get());
        assert!(apply_after_checks(|| Ok(true), || Err("写入失败".into())).is_err());
    }

    #[test]
    fn responses_are_bound_to_the_expected_window_and_request() {
        let checks = ToolCloseChecks::default();
        let (sender, receiver) = mpsc::channel();
        checks
            .insert("request", "tool-json", Some("old"), sender)
            .unwrap();
        assert!(
            checks
                .respond("request", "toto", Some("old"), true)
                .is_err()
        );
        assert!(
            checks
                .respond("request", "tool-json", Some("new"), true)
                .is_err()
        );
        assert!(checks.respond("request", "tool-json", None, true).is_err());
        checks
            .respond("request", "tool-json", Some("old"), false)
            .unwrap();
        assert!(!receiver.recv().unwrap());
        assert!(
            checks
                .respond("request", "tool-json", Some("old"), true)
                .is_err()
        );
        let (sender, receiver) = mpsc::channel();
        checks
            .insert("legacy", "toto-history", None, sender)
            .unwrap();
        assert!(
            checks
                .respond("legacy", "toto-history", Some("old"), true)
                .is_err()
        );
        checks
            .respond("legacy", "toto-history", None, true)
            .unwrap();
        assert!(receiver.recv().unwrap());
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
    fn creation_and_exit_admission_are_mutually_exclusive() {
        let checks = ToolCloseChecks::default();
        let first = checks.begin_creation().unwrap();
        let second = checks.begin_creation().unwrap();
        assert!(!checks.begin_exit());
        drop(first);
        assert!(!checks.begin_exit());
        drop(second);
        assert!(checks.begin_exit());
        assert!(checks.begin_creation().is_err());
        checks.end_exit();
        assert!(checks.begin_creation().is_ok());
    }

    #[test]
    fn exit_waits_for_prewarm_and_prevents_another_creation() {
        let checks = ToolCloseChecks::default();
        let lease = checks.begin_creation().unwrap();
        std::thread::scope(|scope| {
            let exiting = scope.spawn(|| checks.wait_for_exit());
            while !checks.is_busy() {
                std::thread::yield_now();
            }
            assert!(checks.begin_creation().is_err());
            drop(lease);
            assert!(exiting.join().unwrap());
        });
        checks.end_exit();
        assert!(checks.is_idle());
    }

    #[test]
    fn concurrent_creation_and_exit_cannot_both_enter() {
        use std::sync::{Arc, Barrier};
        let checks = Arc::new(ToolCloseChecks::default());
        let start = Arc::new(Barrier::new(3));
        let finish = Arc::new(Barrier::new(3));
        let creation = {
            let (checks, start, finish) = (checks.clone(), start.clone(), finish.clone());
            std::thread::spawn(move || {
                start.wait();
                let lease = checks.begin_creation().ok();
                let admitted = lease.is_some();
                finish.wait();
                admitted
            })
        };
        let exit = {
            let (checks, start, finish) = (checks.clone(), start.clone(), finish.clone());
            std::thread::spawn(move || {
                start.wait();
                let admitted = checks.begin_exit();
                finish.wait();
                admitted
            })
        };
        start.wait();
        finish.wait();
        assert_ne!(creation.join().unwrap(), exit.join().unwrap());
    }

    #[test]
    fn close_check_stops_on_veto_or_error() {
        let labels = ["a", "b", "c"].map(String::from);
        let visited = RefCell::new(Vec::new());
        let result = check_in_order(
            &labels,
            |label| {
                visited.borrow_mut().push(label.to_owned());
                Ok(label != "b")
            },
            || panic!("veto must not inspect or close further windows"),
        );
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
                if label == "b" {
                    Err("测试失败".into())
                } else {
                    Ok(())
                }
            },
            |label| {
                restored.borrow_mut().push(label.to_string());
                Ok(())
            },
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
