//! Synchronization and instance identity for registered tool windows.
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

pub struct WindowOperations {
    locks: HashMap<String, Arc<Mutex<()>>>,
    instances: Mutex<HashMap<String, String>>,
    reminders: Arc<Mutex<()>>,
    reviews: Arc<Mutex<()>>,
}

impl WindowOperations {
    pub fn new(labels: impl IntoIterator<Item = String>) -> Self {
        Self {
            locks: labels.into_iter().map(|label| (label, Arc::new(Mutex::new(())))).collect(),
            instances: Mutex::new(HashMap::new()),
            reminders: Arc::new(Mutex::new(())),
            reviews: Arc::new(Mutex::new(())),
        }
    }

    pub fn lock_for(&self, label: &str) -> Option<Arc<Mutex<()>>> {
        self.locks.get(label).cloned().or_else(|| {
            if label.starts_with("toto-reminder-") { Some(self.reminders.clone()) }
            else if label.starts_with("toto-daily-") { Some(self.reviews.clone()) }
            else { None }
        })
    }

    /// Call while holding the corresponding window lock.
    pub fn activate(&self, label: &str, instance: &str) -> Result<(), String> {
        self.instances.lock().map_err(|_| "窗口实例状态不可用。")?
            .insert(label.to_owned(), instance.to_owned());
        Ok(())
    }

    /// Call while holding the corresponding window lock.
    pub fn is_current(&self, label: &str, instance: &str) -> Result<bool, String> {
        Ok(self.instances.lock().map_err(|_| "窗口实例状态不可用。")?
            .get(label).is_some_and(|current| current == instance))
    }

    pub fn has_instance(&self, label: &str) -> Result<bool, String> {
        Ok(self.instances.lock().map_err(|_| "窗口实例状态不可用。")?.contains_key(label))
    }

    pub fn current_instance(&self, label: &str) -> Result<Option<String>, String> {
        Ok(self.instances.lock().map_err(|_| "窗口实例状态不可用。")?.get(label).cloned())
    }

    /// Used after disabling a tool while the application-wide admission gate is closed.
    pub fn clear(&self, label: &str) -> Result<(), String> {
        self.instances.lock().map_err(|_| "窗口实例状态不可用。")?.remove(label);
        Ok(())
    }

    /// Call while holding the corresponding window lock.
    pub fn remove(&self, label: &str, instance: &str) -> Result<bool, String> {
        let mut instances = self.instances.lock().map_err(|_| "窗口实例状态不可用。")?;
        if instances.get(label).is_some_and(|current| current == instance) {
            instances.remove(label);
            Ok(true)
        } else {
            Ok(false)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::WindowOperations;
    use std::sync::{Arc, mpsc};
    use std::time::Duration;

    #[test]
    fn distinct_window_operations_are_independent() {
        let operations = Arc::new(WindowOperations::new(["tool-json".into(), "toto".into()]));
        let json = operations.lock_for("tool-json").unwrap();
        let guard = json.lock().unwrap();
        let (tx, rx) = mpsc::channel();
        let other = operations.clone();
        let worker = std::thread::spawn(move || {
            let toto = other.lock_for("toto").unwrap();
            let _guard = toto.lock().unwrap();
            tx.send(()).unwrap();
        });
        assert!(rx.recv_timeout(Duration::from_secs(1)).is_ok());
        drop(guard);
        worker.join().unwrap();
        assert!(operations.lock_for("unknown").is_none());
    }

    #[test]
    fn same_label_shares_one_operation_lock() {
        let operations = WindowOperations::new(["tool-json".into()]);
        let first = operations.lock_for("tool-json").unwrap();
        let second = operations.lock_for("tool-json").unwrap();
        let guard = first.lock().unwrap();
        assert!(second.try_lock().is_err());
        drop(guard);
        assert!(second.try_lock().is_ok());
    }

    #[test]
    fn dynamic_toto_windows_use_bounded_shared_locks() {
        let operations = WindowOperations::new(["main".into()]);
        let reminder = operations.lock_for("toto-reminder-a").unwrap();
        let another = operations.lock_for("toto-reminder-b").unwrap();
        let review = operations.lock_for("toto-daily-work-start-2026-01-01").unwrap();
        let _guard = reminder.lock().unwrap();
        assert!(another.try_lock().is_err());
        assert!(review.try_lock().is_ok());
        assert!(operations.lock_for("unregistered").is_none());
    }

    #[test]
    fn stale_close_cannot_remove_or_match_a_new_instance() {
        let operations = WindowOperations::new(["tool-json".into()]);
        let lock = operations.lock_for("tool-json").unwrap();
        let _guard = lock.lock().unwrap();
        operations.activate("tool-json", "first").unwrap();
        assert!(operations.has_instance("tool-json").unwrap());
        assert!(operations.is_current("tool-json", "first").unwrap());
        operations.activate("tool-json", "second").unwrap();
        assert!(!operations.is_current("tool-json", "first").unwrap());
        assert!(!operations.remove("tool-json", "first").unwrap());
        assert!(operations.is_current("tool-json", "second").unwrap());
        assert!(operations.remove("tool-json", "second").unwrap());
        assert!(!operations.has_instance("tool-json").unwrap());
    }
}
