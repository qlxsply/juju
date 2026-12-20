use crate::database::mysql::{Connection, ConnectionState};
use crate::service_error::{ErrorCode, ServiceError};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, mpsc};
use std::time::Duration;
use tokio::sync::watch;
use uuid::Uuid;

pub(super) const JOB_LIMIT: usize = 8;
const CONNECTION_LIMIT: usize = 8;

pub struct IoResult {
    pub trace: Option<crate::logging::Trace>,
    pub id: String,
    pub value: Result<Value, ServiceError>,
}

pub struct IoJobs {
    tx: mpsc::SyncSender<IoResult>,
    rx: mpsc::Receiver<IoResult>,
    jobs: HashMap<String, tauri::async_runtime::JoinHandle<()>>,
}

impl Default for IoJobs {
    fn default() -> Self {
        let (tx, rx) = mpsc::sync_channel(JOB_LIMIT);
        Self {
            tx,
            rx,
            jobs: HashMap::new(),
        }
    }
}

impl IoJobs {
    pub fn start(
        &mut self,
        job: impl Future<Output = Result<Value, ServiceError>> + Send + 'static,
        wake: impl FnOnce() + Send + 'static,
    ) -> Result<Value, ServiceError> {
        if self.jobs.len() >= JOB_LIMIT {
            return Err(ServiceError::new(
                ErrorCode::Busy,
                "工具异步任务已达到上限。",
            ));
        }
        let id = Uuid::new_v4().to_string();
        let tx = self.tx.clone();
        let key = id.clone();
        let trace = crate::logging::Trace::current();
        let task = tauri::async_runtime::spawn(async move {
            let value = job.await;
            // Each outstanding task holds one slot until its response is consumed.
            let _ = tx.try_send(IoResult {
                id: key,
                value,
                trace,
            });
            wake();
        });
        self.jobs.insert(id.clone(), task);
        Ok(json!(id))
    }

    pub fn result(&mut self, wait: Duration) -> Option<IoResult> {
        let result = self.rx.recv_timeout(wait).ok()?;
        self.jobs.remove(&result.id).map(|_| result)
    }

    pub fn cancel(&mut self) {
        for (_, task) in self.jobs.drain() {
            task.abort();
        }
        while self.rx.try_recv().is_ok() {}
        // Results from retired tasks cannot fill the new queue.
        let (tx, rx) = mpsc::sync_channel(JOB_LIMIT);
        self.tx = tx;
        self.rx = rx;
    }
}

impl Drop for IoJobs {
    fn drop(&mut self) {
        for task in self.jobs.values() {
            task.abort();
        }
    }
}

struct Subscription {
    status: watch::Receiver<ConnectionState>,
    last: ConnectionState,
    wake: tauri::async_runtime::JoinHandle<()>,
}

impl Drop for Subscription {
    fn drop(&mut self) {
        self.wake.abort();
    }
}

#[derive(Default)]
pub struct ToolConnections {
    connections: HashMap<Uuid, Arc<Connection>>,
    subscriptions: HashMap<Uuid, Subscription>,
}

impl ToolConnections {
    pub fn open(&mut self, connection: Connection) -> Result<Uuid, String> {
        if self.connections.len() >= CONNECTION_LIMIT {
            return Err("工具连接数超过限制。".into());
        }
        let id = Uuid::new_v4();
        self.connections.insert(id, Arc::new(connection));
        Ok(id)
    }

    pub fn connection(&self, id: Uuid) -> Result<Arc<Connection>, String> {
        self.connections
            .get(&id)
            .cloned()
            .ok_or_else(|| "数据库连接已释放。".into())
    }

    pub fn watch(&mut self, id: Uuid, wake: impl Fn() + Send + 'static) -> Result<Value, String> {
        if let Some(subscription) = self.subscriptions.get(&id) {
            return Ok(json!(*subscription.status.borrow()));
        }
        let connection = self.connection(id)?;
        let mut status = connection.subscribe()?;
        let current = *status.borrow_and_update();
        let mut notifications = status.clone();
        let wake = tauri::async_runtime::spawn(async move {
            while notifications.changed().await.is_ok() {
                wake();
            }
        });
        self.subscriptions.insert(
            id,
            Subscription {
                status,
                last: current,
                wake,
            },
        );
        Ok(json!(current))
    }

    pub fn release(&mut self, id: Uuid) {
        self.subscriptions.remove(&id);
        self.connections.remove(&id);
    }

    pub fn events(&mut self) -> Vec<Value> {
        self.subscriptions.iter_mut().filter_map(|(id, subscription)| {
            let current = *subscription.status.borrow_and_update();
            let previous = std::mem::replace(&mut subscription.last, current);
            (current != previous).then(|| json!({
                "type": "connectionChanged", "connectionId": id, "previous": previous, "state": current,
            }))
        }).collect()
    }
}
