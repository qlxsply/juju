//! Window instance identity and lifecycle transitions.
//!
//! This model does not perform I/O or lock by itself: the future window manager
//! must hold its state lock across each transition, but never while waiting for
//! a WebView or a user's close confirmation.
use std::collections::HashMap;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Instance(u64);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Phase {
    Creating,
    Ready,
    Closing,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Entry {
    instance: Instance,
    phase: Phase,
}

#[derive(Debug, Eq, PartialEq)]
pub enum Begin {
    Create(Instance),
    Existing(Instance),
    InProgress(Instance),
    Closing(Instance),
}

#[derive(Default)]
pub struct WindowLifecycle {
    next: u64,
    windows: HashMap<String, Entry>,
}

impl WindowLifecycle {
    pub fn begin(&mut self, label: &str) -> Result<Begin, &'static str> {
        if let Some(entry) = self.windows.get(label) {
            return Ok(match entry.phase {
                Phase::Creating => Begin::InProgress(entry.instance),
                Phase::Ready => Begin::Existing(entry.instance),
                Phase::Closing => Begin::Closing(entry.instance),
            });
        }
        self.next = self.next.checked_add(1).ok_or("窗口实例代次溢出")?;
        let instance = Instance(self.next);
        self.windows.insert(
            label.to_owned(),
            Entry {
                instance,
                phase: Phase::Creating,
            },
        );
        Ok(Begin::Create(instance))
    }

    fn transition(&mut self, label: &str, instance: Instance, from: Phase, to: Phase) -> bool {
        match self.windows.get_mut(label) {
            Some(entry) if entry.instance == instance && entry.phase == from => {
                entry.phase = to;
                true
            }
            _ => false,
        }
    }

    pub fn ready(&mut self, label: &str, instance: Instance) -> bool {
        self.transition(label, instance, Phase::Creating, Phase::Ready)
    }

    pub fn close(&mut self, label: &str, instance: Instance) -> bool {
        self.transition(label, instance, Phase::Ready, Phase::Closing)
    }

    pub fn cancel_close(&mut self, label: &str, instance: Instance) -> bool {
        self.transition(label, instance, Phase::Closing, Phase::Ready)
    }

    /// Removes only the exact instance; an old timeout or destruction event
    /// must not remove a newly-created window with the same label.
    pub fn remove(&mut self, label: &str, instance: Instance) -> bool {
        if self
            .windows
            .get(label)
            .is_some_and(|entry| entry.instance == instance)
        {
            self.windows.remove(label);
            true
        } else {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Begin, WindowLifecycle};

    #[test]
    fn one_instance_per_label_and_independent_labels() {
        let mut state = WindowLifecycle::default();
        let Begin::Create(json) = state.begin("json").unwrap() else {
            panic!()
        };
        assert_eq!(state.begin("json").unwrap(), Begin::InProgress(json));
        let Begin::Create(toto) = state.begin("toto").unwrap() else {
            panic!()
        };
        assert_ne!(json, toto);
        assert!(state.ready("json", json));
        assert_eq!(state.begin("json").unwrap(), Begin::Existing(json));
        assert_eq!(state.begin("toto").unwrap(), Begin::InProgress(toto));
    }

    #[test]
    fn close_cancellation_and_old_events_cannot_change_new_instance() {
        let mut state = WindowLifecycle::default();
        let Begin::Create(old) = state.begin("json").unwrap() else {
            panic!()
        };
        assert!(!state.close("json", old));
        assert!(state.ready("json", old));
        assert!(state.close("json", old));
        assert_eq!(state.begin("json").unwrap(), Begin::Closing(old));
        assert!(state.cancel_close("json", old));
        assert!(state.close("json", old));
        assert!(state.remove("json", old));
        let Begin::Create(new) = state.begin("json").unwrap() else {
            panic!()
        };
        assert_ne!(old, new);
        assert!(!state.ready("json", old));
        assert!(!state.remove("json", old));
        assert!(state.ready("json", new));
    }

    #[test]
    fn failed_creation_can_be_removed_and_retried() {
        let mut state = WindowLifecycle::default();
        let Begin::Create(first) = state.begin("toto").unwrap() else {
            panic!()
        };
        assert!(state.remove("toto", first));
        let Begin::Create(second) = state.begin("toto").unwrap() else {
            panic!()
        };
        assert_ne!(first, second);
        assert!(!state.cancel_close("toto", second));
    }
}
