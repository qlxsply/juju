//! Window-scoped sessions hold only live driver state.
use super::*;
use std::time::Instant;

const SESSION_LIMIT: usize = 16;
const SESSION_IDLE: Duration = Duration::from_secs(90);

struct Session {
    owner: String,
    instance: String,
    connection: Arc<Connection>,
    cancelled: watch::Sender<bool>,
    last_used: Instant,
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.cancelled.send(true);
    }
}

#[derive(Default)]
pub struct MysqlSessions(Mutex<HashMap<Uuid, Session>>);

impl MysqlSessions {
    pub fn release_window(&self, label: &str) {
        if let Ok(mut active) = self.0.lock() {
            active.retain(|_, session| session.owner != label);
        }
    }
}

fn check_instance(window: &WebviewWindow, instance: &str) -> Result<(), ServiceError> {
    if builtin_tools::window_identity(window.label()).is_none()
        || window
            .state::<crate::windows::window_operations::WindowOperations>()
            .current_instance(window.label())?
            .as_deref()
            != Some(instance)
    {
        return Err(ServiceError::new(
            ErrorCode::Stopped,
            "工具窗口已关闭或无权访问连接服务。",
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn open_mysql_session(
    window: WebviewWindow,
    instance: String,
    config: ConnectionConfig,
    password: String,
    certificates: certificates::Selection,
) -> Result<Uuid, ServiceError> {
    check_instance(&window, &instance)?;
    let app = window.app_handle().clone();
    let service = app.state::<MysqlSessions>();
    let checks = app.state::<crate::windows::tool_close::ToolCloseChecks>();
    let _operation = checks.begin_creation()?;
    let connection = Connection::connect(config, &password, certificates)?;
    let mut sessions = service.0.lock().map_err(|_| "数据库服务不可用。")?;
    sessions.retain(|_, session| {
        session.last_used.elapsed() < SESSION_IDLE || Arc::strong_count(&session.connection) > 1
    });
    check_instance(&window, &instance)?;
    if sessions.len() >= SESSION_LIMIT {
        return Err(ServiceError::new(ErrorCode::Busy, "数据库会话数超过限制。"));
    }
    let handle = Uuid::new_v4();
    sessions.insert(
        handle,
        Session {
            owner: window.label().to_owned(),
            instance,
            connection: Arc::new(connection),
            cancelled: watch::channel(false).0,
            last_used: Instant::now(),
        },
    );
    Ok(handle)
}

pub(super) fn acquire(
    window: &WebviewWindow,
    instance: &str,
    session: Uuid,
) -> Result<(Arc<Connection>, watch::Receiver<bool>), ServiceError> {
    check_instance(window, instance)?;
    let service = window.state::<MysqlSessions>();
    let mut sessions = service.0.lock().map_err(|_| "数据库服务不可用。")?;
    let slot = sessions
        .get_mut(&session)
        .filter(|entry| entry.owner == window.label() && entry.instance == instance)
        .ok_or_else(|| ServiceError::new(ErrorCode::Stopped, "数据库会话已结束。"))?;
    slot.last_used = Instant::now();

    Ok((slot.connection.clone(), slot.cancelled.subscribe()))
}

#[tauri::command]
pub async fn run_mysql_statement(
    window: WebviewWindow,
    instance: String,
    session: Uuid,
    sql: String,
    parameters: Vec<Value>,
    execute: bool,
) -> Result<Value, ServiceError> {
    let (connection, mut cancelled) = acquire(&window, &instance, session)?;
    if execute {
        // A dropped response must not turn a submitted write into an implicit retry.
        let checks = window.state::<crate::windows::tool_close::ToolCloseChecks>();
        let _operation = checks.begin_creation()?;
        return connection.request(sql, parameters, true).await;
    }
    use futures_util::future::{Either, select};
    match select(
        Box::pin(connection.request(sql, parameters, false)),
        Box::pin(cancelled.changed()),
    )
    .await
    {
        Either::Left((result, _)) => result,
        Either::Right(_) => Err(ServiceError::new(ErrorCode::Stopped, "数据库查询已取消。")),
    }
}

#[tauri::command]
pub async fn close_mysql_session(
    window: WebviewWindow,
    instance: String,
    session: Uuid,
) -> Result<(), ServiceError> {
    let service = window.state::<MysqlSessions>();
    let mut sessions = service.0.lock().map_err(|_| "数据库服务不可用。")?;
    if sessions
        .get(&session)
        .is_some_and(|entry| entry.owner == window.label() && entry.instance == instance)
    {
        sessions.remove(&session);
    }
    Ok(())
}
