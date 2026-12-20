//! Coalesces tray open requests while the Launcher is starting.
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Default)]
pub struct TrayOpenGate(AtomicBool);

pub struct TrayOpenLease(Arc<TrayOpenGate>);

impl TrayOpenGate {
    pub fn try_begin(self: &Arc<Self>) -> Option<TrayOpenLease> {
        self.0
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| TrayOpenLease(Arc::clone(self)))
    }
}

impl Drop for TrayOpenLease {
    fn drop(&mut self) {
        self.0.0.store(false, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::TrayOpenGate;
    use std::sync::{Arc, Barrier};

    #[test]
    fn repeated_requests_are_coalesced_and_failure_allows_retry() {
        let gate = Arc::new(TrayOpenGate::default());
        let first = gate.try_begin().unwrap();
        for _ in 0..100 {
            assert!(gate.try_begin().is_none());
        }
        drop(first);
        assert!(gate.try_begin().is_some());
    }

    #[test]
    fn concurrent_requests_admit_only_one() {
        let gate = Arc::new(TrayOpenGate::default());
        let start = Arc::new(Barrier::new(9));
        let finish = Arc::new(Barrier::new(9));
        let threads: Vec<_> = (0..8)
            .map(|_| {
                let (gate, start, finish) = (gate.clone(), start.clone(), finish.clone());
                std::thread::spawn(move || {
                    start.wait();
                    let lease = gate.try_begin();
                    let admitted = lease.is_some();
                    finish.wait();
                    admitted
                })
            })
            .collect();
        start.wait();
        finish.wait();
        assert_eq!(
            threads
                .into_iter()
                .map(|thread| thread.join().unwrap())
                .filter(|admitted| *admitted)
                .count(),
            1
        );
    }
}
