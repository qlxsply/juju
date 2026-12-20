//! One-shot readiness acknowledgements bound to a window label and creation ID.
use std::collections::HashMap;
use std::sync::{Mutex, mpsc};

type Pending = HashMap<String, (String, mpsc::Sender<()>)>;

#[derive(Default)]
pub struct WindowReady(Mutex<Pending>);

impl WindowReady {
    pub fn register(&self, id: &str, label: &str) -> Result<mpsc::Receiver<()>, String> {
        let (sender, receiver) = mpsc::channel();
        let mut pending = self.0.lock().map_err(|_| "窗口就绪状态不可用。")?;
        if pending.contains_key(id) {
            return Err("窗口创建标识重复。".into());
        }
        pending.insert(id.to_owned(), (label.to_owned(), sender));
        Ok(receiver)
    }

    pub fn complete(&self, id: &str, label: &str) -> Result<(), String> {
        let mut pending = self.0.lock().map_err(|_| "窗口就绪状态不可用。")?;
        match pending.get(id) {
            Some((expected, _)) if expected == label => {}
            _ => return Err("窗口就绪请求无效或已过期。".into()),
        }
        let (_, sender) = pending.remove(id).ok_or("窗口就绪请求已过期。")?;
        sender.send(()).map_err(|_| "窗口启动已结束。".into())
    }

    pub fn cancel(&self, id: &str) {
        if let Ok(mut pending) = self.0.lock() {
            pending.remove(id);
        }
    }

    pub fn is_pending(&self, id: &str, label: &str) -> Result<bool, String> {
        let pending = self.0.lock().map_err(|_| "窗口就绪状态不可用。")?;
        Ok(pending
            .get(id)
            .is_some_and(|(expected, _)| expected == label))
    }
}

#[cfg(test)]
mod tests {
    use super::WindowReady;
    use std::time::Duration;

    #[test]
    fn readiness_is_one_shot_and_bound_to_instance_and_label() {
        let ready = WindowReady::default();
        let first = ready.register("first", "tool-json").unwrap();
        assert!(ready.is_pending("first", "tool-json").unwrap());
        assert!(!ready.is_pending("first", "toto").unwrap());
        assert!(ready.register("first", "tool-json").is_err());
        assert!(ready.complete("first", "toto").is_err());
        assert!(first.try_recv().is_err());
        ready.complete("first", "tool-json").unwrap();
        assert!(!ready.is_pending("first", "tool-json").unwrap());
        assert!(first.recv_timeout(Duration::from_millis(10)).is_ok());
        assert!(ready.complete("first", "tool-json").is_err());
        let next = ready.register("second", "tool-json").unwrap();
        assert!(ready.complete("first", "tool-json").is_err());
        assert!(next.try_recv().is_err());
        ready.cancel("second");
        assert!(ready.complete("second", "tool-json").is_err());
        assert!(next.recv_timeout(Duration::from_millis(10)).is_err());
    }

    #[test]
    fn timed_out_instance_cannot_acknowledge_a_replacement() {
        let ready = WindowReady::default();
        let first = ready.register("first", "tool-json").unwrap();
        assert!(first.recv_timeout(Duration::from_millis(1)).is_err());
        ready.cancel("first");
        let next = ready.register("second", "tool-json").unwrap();
        assert!(ready.complete("first", "tool-json").is_err());
        assert!(ready.complete("second", "toto").is_err());
        assert!(next.try_recv().is_err());
        ready.complete("second", "tool-json").unwrap();
        assert!(next.recv_timeout(Duration::from_millis(10)).is_ok());
    }
}
