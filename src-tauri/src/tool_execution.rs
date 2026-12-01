//! Execution gate for a tool's background work.
//!
//! A callback captures an epoch when it is scheduled and must acquire a lease
//! before performing side effects. Disabling prevents new leases and waits for
//! existing ones; enabling advances the epoch so old callbacks cannot restart.
use std::sync::{Condvar, Mutex};

#[derive(Default)]
struct State {
    enabled: bool,
    stopping: bool,
    epoch: u64,
    running: usize,
}

#[derive(Default)]
pub struct ToolExecutionGate {
    state: Mutex<State>,
    idle: Condvar,
}

pub struct ExecutionLease<'a> {
    gate: &'a ToolExecutionGate,
}

impl ToolExecutionGate {
    pub fn enable(&self) -> Result<u64, String> {
        let mut state = self.state.lock().map_err(|_| "工具运行状态不可用。")?;
        while state.stopping {
            state = self.idle.wait(state).map_err(|_| "工具运行状态不可用。")?;
        }
        if !state.enabled {
            state.epoch = state.epoch.checked_add(1).ok_or("工具运行版本溢出。")?;
            state.enabled = true;
        }
        Ok(state.epoch)
    }

    pub fn epoch(&self) -> Result<Option<u64>, String> {
        let state = self.state.lock().map_err(|_| "工具运行状态不可用。")?;
        Ok(state.enabled.then_some(state.epoch))
    }

    pub fn enter(&self, epoch: u64) -> Result<Option<ExecutionLease<'_>>, String> {
        let mut state = self.state.lock().map_err(|_| "工具运行状态不可用。")?;
        if !state.enabled || state.epoch != epoch {
            return Ok(None);
        }
        state.running = state.running.checked_add(1).ok_or("工具运行任务数溢出。")?;
        Ok(Some(ExecutionLease { gate: self }))
    }

    pub fn disable(&self) -> Result<(), String> {
        let mut state = self.state.lock().map_err(|_| "工具运行状态不可用。")?;
        while state.stopping {
            state = self.idle.wait(state).map_err(|_| "工具运行状态不可用。")?;
        }
        state.stopping = true;
        state.enabled = false;
        while state.running > 0 {
            state = self.idle.wait(state).map_err(|_| "工具运行状态不可用。")?;
        }
        state.stopping = false;
        self.idle.notify_all();
        Ok(())
    }
}

impl Drop for ExecutionLease<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.gate.state.lock() {
            state.running -= 1;
            if state.running == 0 {
                self.gate.idle.notify_all();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::ToolExecutionGate;
    use std::sync::{Arc, mpsc};
    use std::thread;
    use std::time::Duration;

    #[test]
    fn old_callbacks_cannot_run_after_reenable() {
        let gate = ToolExecutionGate::default();
        assert_eq!(gate.epoch().unwrap(), None);
        let first = gate.enable().unwrap();
        assert!(gate.enter(first).unwrap().is_some());
        gate.disable().unwrap();
        let second = gate.enable().unwrap();
        assert_ne!(first, second);
        assert!(gate.enter(first).unwrap().is_none());
        assert!(gate.enter(second).unwrap().is_some());
    }

    #[test]
    fn disable_waits_for_running_work() {
        let gate = Arc::new(ToolExecutionGate::default());
        let epoch = gate.enable().unwrap();
        let lease = gate.enter(epoch).unwrap().unwrap();
        let (started_tx, started_rx) = mpsc::channel();
        let (done_tx, done_rx) = mpsc::channel();
        let worker_gate = Arc::clone(&gate);
        let worker = thread::spawn(move || {
            started_tx.send(()).unwrap();
            worker_gate.disable().unwrap();
            done_tx.send(()).unwrap();
        });
        started_rx.recv().unwrap();
        assert!(done_rx.recv_timeout(Duration::from_millis(50)).is_err());
        drop(lease);
        done_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        worker.join().unwrap();
        assert!(gate.enter(epoch).unwrap().is_none());
    }
}
