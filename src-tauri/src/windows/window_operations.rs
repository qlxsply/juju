//! Synchronization and instance identity for registered tool windows.
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};

struct Instance {
    id: String,
    data: Option<Value>,
}

pub struct WindowOperations {
    locks: HashMap<String, Arc<Mutex<()>>>,
    instances: Mutex<HashMap<String, Instance>>,
    dynamic: Mutex<HashMap<String, Weak<Mutex<()>>>>,
    cascade_slots: Mutex<HashMap<String, (String, usize)>>,
}

impl WindowOperations {
    pub fn new(labels: impl IntoIterator<Item = String>) -> Self {
        Self {
            locks: labels
                .into_iter()
                .map(|label| (label, Arc::new(Mutex::new(()))))
                .collect(),
            instances: Mutex::new(HashMap::new()),
            dynamic: Mutex::new(HashMap::new()),
            cascade_slots: Mutex::new(HashMap::new()),
        }
    }

    pub fn lock_for(&self, label: &str) -> Option<Arc<Mutex<()>>> {
        self.locks.get(label).cloned().or_else(|| {
            crate::registry::builtin_tools::window_identity(label)?;
            let mut dynamic = self.dynamic.lock().ok()?;
            dynamic.retain(|_, lock| lock.strong_count() > 0);
            if let Some(lock) = dynamic.get(label).and_then(Weak::upgrade) {
                return Some(lock);
            }
            let lock = Arc::new(Mutex::new(()));
            dynamic.insert(label.to_owned(), Arc::downgrade(&lock));
            Some(lock)
        })
    }

    /// Call while holding the corresponding window lock.
    pub fn activate(&self, label: &str, instance: &str) -> Result<(), String> {
        self.activate_with_data(label, instance, None)
    }

    pub fn activate_with_data(
        &self,
        label: &str,
        instance: &str,
        data: Option<Value>,
    ) -> Result<(), String> {
        self.instances
            .lock()
            .map_err(|_| "窗口实例状态不可用。")?
            .insert(
                label.to_owned(),
                Instance {
                    id: instance.to_owned(),
                    data,
                },
            );
        Ok(())
    }

    pub fn window_data(&self, label: &str, instance: &str) -> Result<Option<Value>, String> {
        let instances = self.instances.lock().map_err(|_| "窗口实例状态不可用。")?;
        let current = instances
            .get(label)
            .filter(|current| current.id == instance)
            .ok_or("窗口实例已经变化。")?;
        Ok(current.data.clone())
    }

    pub fn update_window_data(&self, label: &str, data: Value) -> Result<String, String> {
        let mut instances = self.instances.lock().map_err(|_| "窗口实例状态不可用。")?;
        let current = instances.get_mut(label).ok_or("窗口实例已经变化。")?;
        current.data = Some(data);
        Ok(current.id.clone())
    }

    /// Call while holding the corresponding window lock.
    pub fn is_current(&self, label: &str, instance: &str) -> Result<bool, String> {
        Ok(self
            .instances
            .lock()
            .map_err(|_| "窗口实例状态不可用。")?
            .get(label)
            .is_some_and(|current| current.id == instance))
    }

    pub fn has_instance(&self, label: &str) -> Result<bool, String> {
        Ok(self
            .instances
            .lock()
            .map_err(|_| "窗口实例状态不可用。")?
            .contains_key(label))
    }

    pub fn current_instance(&self, label: &str) -> Result<Option<String>, String> {
        Ok(self
            .instances
            .lock()
            .map_err(|_| "窗口实例状态不可用。")?
            .get(label)
            .map(|current| current.id.clone()))
    }

    /// Used after disabling a tool while the application-wide admission gate is closed.
    pub fn clear(&self, label: &str) -> Result<(), String> {
        self.instances
            .lock()
            .map_err(|_| "窗口实例状态不可用。")?
            .remove(label);
        self.cascade_slots
            .lock()
            .map_err(|_| "窗口位置状态不可用。")?
            .remove(label);
        Ok(())
    }

    pub fn reserve_cascade_slot(
        &self,
        label: &str,
        prefix: &str,
        instance: &str,
    ) -> Result<usize, String> {
        let mut slots = self
            .cascade_slots
            .lock()
            .map_err(|_| "窗口位置状态不可用。")?;
        let index = (0..4)
            .find(|index| {
                !slots
                    .iter()
                    .any(|(label, (_, used))| label.starts_with(prefix) && index == used)
            })
            .unwrap_or(3);
        slots.insert(label.to_owned(), (instance.to_owned(), index));
        Ok(index)
    }

    pub fn release_cascade_slot(&self, label: &str, instance: &str) -> Result<(), String> {
        let mut slots = self
            .cascade_slots
            .lock()
            .map_err(|_| "窗口位置状态不可用。")?;
        if slots
            .get(label)
            .is_some_and(|(current, _)| current == instance)
        {
            slots.remove(label);
        }
        Ok(())
    }

    /// Call while holding the corresponding window lock.
    pub fn remove(&self, label: &str, instance: &str) -> Result<bool, String> {
        self.release_cascade_slot(label, instance)?;
        let mut instances = self.instances.lock().map_err(|_| "窗口实例状态不可用。")?;
        if instances
            .get(label)
            .is_some_and(|current| current.id == instance)
        {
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
    fn dynamic_window_locks_are_keyed_by_instance_identity() {
        let operations = WindowOperations::new(["main".into()]);
        let reminder = operations.lock_for("builtin:toto:reminder:a").unwrap();
        let same = operations.lock_for("builtin:toto:reminder:a").unwrap();
        let another = operations.lock_for("builtin:toto:reminder:b").unwrap();
        let review = operations
            .lock_for("builtin:toto:daily-review:work_start_2026-01-01")
            .unwrap();
        let _guard = reminder.lock().unwrap();
        assert!(same.try_lock().is_err());
        assert!(another.try_lock().is_ok());
        assert!(review.try_lock().is_ok());
        assert!(operations.lock_for("unregistered").is_none());
    }

    #[test]
    fn cascade_slots_are_reserved_before_window_creation_and_reused() {
        let operations = WindowOperations::new(Vec::new());
        assert_eq!(
            operations
                .reserve_cascade_slot("tool:alert:a", "tool:alert:", "old")
                .unwrap(),
            0
        );
        assert_eq!(
            operations
                .reserve_cascade_slot("tool:alert:b", "tool:alert:", "second")
                .unwrap(),
            1
        );
        operations
            .release_cascade_slot("tool:alert:a", "old")
            .unwrap();
        assert_eq!(
            operations
                .reserve_cascade_slot("tool:alert:a", "tool:alert:", "new")
                .unwrap(),
            0
        );
        operations
            .release_cascade_slot("tool:alert:a", "old")
            .unwrap();
        assert_eq!(
            operations
                .reserve_cascade_slot("tool:alert:c", "tool:alert:", "third")
                .unwrap(),
            2
        );
    }

    #[test]
    fn stale_close_cannot_remove_or_match_a_new_instance() {
        let operations = WindowOperations::new(["tool-json".into()]);
        let lock = operations.lock_for("tool-json").unwrap();
        let _guard = lock.lock().unwrap();
        operations
            .activate_with_data("tool-json", "first", Some(serde_json::json!("stale")))
            .unwrap();
        assert!(operations.has_instance("tool-json").unwrap());
        assert!(operations.is_current("tool-json", "first").unwrap());
        operations.activate("tool-json", "second").unwrap();
        assert!(operations.window_data("tool-json", "first").is_err());
        assert_eq!(operations.window_data("tool-json", "second").unwrap(), None);
        assert_eq!(
            operations
                .update_window_data("tool-json", serde_json::json!("current"))
                .unwrap(),
            "second"
        );
        assert_eq!(
            operations.window_data("tool-json", "second").unwrap(),
            Some(serde_json::json!("current"))
        );
        assert!(!operations.is_current("tool-json", "first").unwrap());
        assert!(!operations.remove("tool-json", "first").unwrap());
        assert!(operations.is_current("tool-json", "second").unwrap());
        assert!(operations.remove("tool-json", "second").unwrap());
        assert!(!operations.has_instance("tool-json").unwrap());
    }
}
