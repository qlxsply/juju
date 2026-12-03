//! In-memory, one-shot deadline scheduling. Business data remains with callers.
use chrono::{DateTime, Utc};
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::Duration;

type Key = (String, String);
type Callback = Arc<dyn Fn(String) + Send + Sync + 'static>;

#[derive(Clone, Eq, Ord, PartialEq, PartialOrd)]
struct Deadline {
    at: DateTime<Utc>,
    generation: u64,
    key: Key,
}

struct Task {
    generation: u64,
    callback: Callback,
}

#[derive(Default)]
struct Queue {
    heap: BinaryHeap<Reverse<Deadline>>,
    tasks: HashMap<Key, Task>,
    generation: u64,
    shutdown: bool,
}

impl Queue {
    fn discard_stale(&mut self) {
        while self.heap.peek().is_some_and(|Reverse(entry)| {
            !self
                .tasks
                .get(&entry.key)
                .is_some_and(|task| task.generation == entry.generation)
        }) {
            self.heap.pop();
        }
    }
}

/// Tasks are keyed by namespace and business ID. Re-registering replaces a task.
pub struct DeadlineScheduler {
    shared: Arc<(Mutex<Queue>, Condvar)>,
}

impl DeadlineScheduler {
    pub fn new() -> Self {
        let shared = Arc::new((Mutex::new(Queue::default()), Condvar::new()));
        let worker = Arc::clone(&shared);
        thread::spawn(move || run(worker));
        Self { shared }
    }

    pub fn schedule<F>(
        &self,
        at: DateTime<Utc>,
        namespace: &str,
        id: &str,
        callback: F,
    ) -> Result<(), String>
    where
        F: Fn(String) + Send + Sync + 'static,
    {
        let (lock, wake) = &*self.shared;
        let mut queue = lock.lock().map_err(|_| "定时调度器不可用。".to_string())?;
        queue.generation = queue
            .generation
            .checked_add(1)
            .ok_or("定时调度器版本溢出。")?;
        let generation = queue.generation;
        let key = (namespace.to_owned(), id.to_owned());
        let replaced = queue.tasks.insert(
            key.clone(),
            Task {
                generation,
                callback: Arc::new(callback),
            },
        );
        log::debug!("调度缓存写入 命名空间={namespace} ID={id} 时间={at} 替换={}", replaced.is_some());
        queue.heap.push(Reverse(Deadline {
            at,
            generation,
            key,
        }));
        wake.notify_one();
        Ok(())
    }

    pub fn cancel(&self, namespace: &str, id: &str) -> Result<bool, String> {
        let (lock, wake) = &*self.shared;
        let mut queue = lock.lock().map_err(|_| "定时调度器不可用。".to_string())?;
        let removed = queue
            .tasks
            .remove(&(namespace.to_owned(), id.to_owned()))
            .is_some();
        log::debug!("调度缓存删除 命名空间={namespace} ID={id} 存在={removed}");
        wake.notify_one();
        Ok(removed)
    }

    /// Remove every pending task owned by an exact namespace.
    #[allow(dead_code)]
    pub fn cancel_namespace(&self, namespace: &str) -> Result<usize, String> {
        let (lock, wake) = &*self.shared;
        let mut queue = lock.lock().map_err(|_| "定时调度器不可用。".to_string())?;
        let before = queue.tasks.len();
        queue.tasks.retain(|(owner, _), _| owner != namespace);
        let removed = before - queue.tasks.len();
        log::debug!("调度缓存批量删除 命名空间={namespace} 数量={removed}");
        wake.notify_one();
        Ok(removed)
    }
}

#[cfg(test)]
mod tests {
    use super::DeadlineScheduler;
    use chrono::{Duration, Utc};

    #[test]
    fn cancel_namespace_only_removes_exact_owner_tasks() {
        let scheduler = DeadlineScheduler::new();
        let future = Utc::now() + Duration::hours(1);
        scheduler.schedule(future, "toto.item", "1", |_| {}).unwrap();
        scheduler.schedule(future, "toto.item", "2", |_| {}).unwrap();
        scheduler.schedule(future, "toto.retry", "1", |_| {}).unwrap();
        assert_eq!(scheduler.cancel_namespace("toto.item").unwrap(), 2);
        assert!(!scheduler.cancel("toto.item", "1").unwrap());
        assert!(scheduler.cancel("toto.retry", "1").unwrap());
        assert_eq!(scheduler.cancel_namespace("toto.item").unwrap(), 0);
    }
}

fn run(shared: Arc<(Mutex<Queue>, Condvar)>) {
    let (lock, wake) = &*shared;
    let Ok(mut queue) = lock.lock() else { log::error!("定时调度线程获取锁失败"); return };
    loop {
        if queue.shutdown {
            return;
        }
        queue.discard_stale();
        if let Some(Reverse(entry)) = queue.heap.peek() {
            let delay = entry.at.signed_duration_since(Utc::now());
            if delay <= chrono::Duration::zero() {
                let Reverse(entry) = queue.heap.pop().expect("peeked deadline");
                if let Some(task) = queue.tasks.remove(&entry.key) {
                    log::debug!("调度缓存到期 命名空间={} ID={} 时间={}", entry.key.0, entry.key.1, entry.at);
                    // A slow or panicking callback must not block the scheduler.
                    thread::spawn(move || (task.callback)(entry.key.1));
                }
                continue;
            }
            // Periodically recalculate wall-clock deadlines after clock changes or sleep.
            let timeout = delay
                .to_std()
                .unwrap_or(Duration::from_secs(30))
                .min(Duration::from_secs(30));
            let Ok((next, _)) = wake.wait_timeout(queue, timeout) else {
                log::error!("定时调度线程等待失败");
                return;
            };
            queue = next;
        } else {
            let Ok(next) = wake.wait(queue) else { log::error!("定时调度线程等待失败"); return };
            queue = next;
        }
    }
}

impl Drop for DeadlineScheduler {
    fn drop(&mut self) {
        let (lock, wake) = &*self.shared;
        if let Ok(mut queue) = lock.lock() {
            queue.shutdown = true;
            wake.notify_one();
        }
    }
}
