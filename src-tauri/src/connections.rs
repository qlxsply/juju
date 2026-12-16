//! Shared, opt-in SQL connections. Credentials are stored outside the business directory.
use crate::{builtin_tools, file_io, settings::AppSettings, tool_documents};
use crate::service_error::{ErrorCode, ServiceError};
use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::mysql::{MySqlConnectOptions, MySqlPoolOptions, MySqlRow, MySqlSslMode};
use sqlx::{Column, ConnectOptions, MySqlPool, Row, TypeInfo, ValueRef};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;
use tauri::{AppHandle, Manager, WebviewWindow};
use tokio::sync::watch;
use uuid::Uuid;

pub(crate) mod profiles;
pub(crate) mod metadata;
pub use metadata::MysqlReaders;

const LIMIT: usize = 16;
pub(crate) mod certificates;
const MAX_ROWS: usize = 500;
const MAX_RESULT_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Transport {
    VerifyIdentity,
    VerifyCa,
    Required,
    Preferred,
    Disabled,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionConfig {
    id: Uuid,
    host: String,
    port: u16,
    user: String,
    database: Option<String>,
    transport: Transport,
    interval_ms: u64,
    connect_timeout_sec: u64,
    read_timeout_sec: u64,
    consecutive_failures: u8,
}

impl ConnectionConfig {
    fn validate(&self) -> Result<(), String> {
        if self.id.is_nil()
            || self.host.trim().is_empty()
            || self.host.len() > 253
            || self.user.trim().is_empty()
            || self.user.len() > 128
            || self.port == 0
            || self
                .database
                .as_ref()
                .is_some_and(|value| value.is_empty() || value.len() > 128)
            || !(1_000..=3_600_000).contains(&self.interval_ms)
            || !(1..=300).contains(&self.connect_timeout_sec)
            || !(1..=3600).contains(&self.read_timeout_sec)
            || !(1..=10).contains(&self.consecutive_failures)
        {
            return Err("MySQL 连接参数无效。".into());
        }
        Ok(())
    }

    fn options(&self, password: &str) -> MySqlConnectOptions {
        let ssl = match self.transport {
            Transport::VerifyIdentity => MySqlSslMode::VerifyIdentity,
            Transport::VerifyCa => MySqlSslMode::VerifyCa,
            Transport::Required => MySqlSslMode::Required,
            Transport::Preferred => MySqlSslMode::Preferred,
            Transport::Disabled => MySqlSslMode::Disabled,
        };
        let options = MySqlConnectOptions::new()
            .host(&self.host)
            .port(self.port)
            .username(&self.user)
            .password(password)
            .ssl_mode(ssl)
            .disable_statement_logging();
        if let Some(database) = &self.database {
            options.database(database)
        } else {
            options
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ConnectionState {
    Unknown,
    Connected,
    Disconnected,
}

pub struct Connection {
    pool: MySqlPool,
    config: ConnectionConfig,
    status: watch::Sender<ConnectionState>,
    monitor: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}

impl Connection {
    fn new(config: ConnectionConfig, password: &str) -> Self {
        let options = config.options(password);
        Self::with_options(config, options)
    }

    fn with_options(config: ConnectionConfig, options: MySqlConnectOptions) -> Self {
        let pool = MySqlPoolOptions::new()
            .max_connections(2)
            .min_connections(0)
            .acquire_timeout(Duration::from_secs(config.connect_timeout_sec))
            .idle_timeout(Duration::from_secs(30))
            .connect_lazy_with(options);
        let (status, _) = watch::channel(ConnectionState::Unknown);
        Self {
            pool,
            config,
            status,
            monitor: Mutex::new(None),
        }
    }

    pub fn subscribe(self: &Arc<Self>) -> Result<watch::Receiver<ConnectionState>, String> {
        let rx = self.status.subscribe();
        let mut monitor = self.monitor.lock().map_err(|_| "连接监控不可用。")?;
        if monitor.is_none() {
            let source = Arc::downgrade(self);
            *monitor = Some(tauri::async_runtime::spawn(async move {
                let mut failures = 0_u8;
                loop {
                    let Some(connection) = source.upgrade() else {
                        break;
                    };
                    let pool = connection.pool.clone();
                    let status = connection.status.clone();
                    let timeout = Duration::from_secs(3);
                    let interval = Duration::from_millis(connection.config.interval_ms);
                    let threshold = connection.config.consecutive_failures;
                    drop(connection);
                    // A health check is shared by all subscriptions to this connection.
                    if status.receiver_count() == 0 {
                        failures = 0;
                        status.send_if_modified(|state| {
                            let changed = *state != ConnectionState::Unknown;
                            *state = ConnectionState::Unknown;
                            changed
                        });
                    } else {
                        let probe =
                            tokio::time::timeout(timeout, sqlx::query("SELECT 1").execute(&pool))
                                .await;
                        let state = if matches!(probe, Ok(Ok(_))) {
                            failures = 0;
                            Some(ConnectionState::Connected)
                        } else {
                            failures = failures.saturating_add(1);
                            (failures >= threshold).then_some(ConnectionState::Disconnected)
                        };
                        if let Some(next) = state {
                            status.send_if_modified(|current| {
                                let changed = *current != next;
                                *current = next;
                                changed
                            });
                        }
                    }
                    tokio::time::sleep(interval).await;
                }
            }));
        }
        Ok(rx)
    }

    pub async fn request(
        &self,
        sql: String,
        parameters: Vec<Value>,
        execute: bool,
    ) -> Result<Value, ServiceError> {
        if sql.trim().is_empty() || sql.len() > 128 * 1024 || parameters.len() > 256 {
            return Err(ServiceError::new(ErrorCode::InvalidInput, "SQL 或参数超出限制。"));
        }
        let mut session = self.pool.acquire().await
            .map_err(|error| mysql_read_error(error, "数据库连接失败。"))?;
        let request = async {
            let mut statement = sqlx::query(sqlx::AssertSqlSafe(sql)).persistent(false);
            for parameter in parameters {
                statement = match parameter {
                    Value::Null => statement.bind(Option::<String>::None),
                    Value::Bool(value) => statement.bind(value),
                    Value::Number(value) if value.is_i64() => statement.bind(value.as_i64()),
                    Value::Number(value) if value.is_u64() => statement.bind(value.as_u64()),
                    Value::Number(value) => statement.bind(value.as_f64()),
                    Value::String(value) if value.len() <= MAX_RESULT_BYTES => {
                        statement.bind(value)
                    }
                    _ => return Err(ServiceError::new(ErrorCode::InvalidInput, "SQL 参数必须是字符串、数字、布尔值或 null。")),
                };
            }
            if execute {
                let status = statement
                    .execute(&mut *session)
                    .await
                    .map_err(|_| ServiceError::new(ErrorCode::OutcomeUnknown, "数据库执行失败，写入结果可能未知。"))?;
                return Ok(
                    json!({"rowsAffected": status.rows_affected().to_string(), "lastInsertId": status.last_insert_id().to_string()}),
                );
            }
            let mut rows = statement.fetch(&mut *session);
            let mut result = Vec::new();
            let mut size = 0;
            let mut columns = Vec::new();
            while let Some(row) = rows
                .try_next()
                .await
                .map_err(|error| mysql_read_error(error, "数据库查询失败。"))?
            {
                if result.len() == MAX_ROWS {
                    return Err("查询结果超过 500 行，请分页。".into());
                }
                if columns.is_empty() {
                    columns = row
                        .columns()
                        .iter()
                        .map(|column| column.name().to_string())
                        .collect();
                }
                let values = cells(&row)?;
                size += serde_json::to_vec(&values)
                    .map_err(|e| e.to_string())?
                    .len();
                if size > MAX_RESULT_BYTES {
                    return Err("查询结果超过 2 MiB，请分页。".into());
                }
                result.push(values);
            }
            Ok(json!({ "columns": columns, "rows": result }))
        };
        tokio::time::timeout(Duration::from_secs(self.config.read_timeout_sec), request)
            .await
            .map_err(|_| {
                session.close_on_drop();
                if execute {
                    ServiceError::new(ErrorCode::OutcomeUnknown, "数据库执行超时，写入结果未知。")
                } else {
                    ServiceError::new(ErrorCode::Timeout, "数据库查询超时。")
                }
            })?
    }
}

fn mysql_read_error(error: sqlx::Error, fallback: &str) -> ServiceError {
    const TLS_FAILURE: &str = "MySQL TLS 握手或证书校验失败。校验身份时需使用受信证书，且证书须匹配连接主机。";
    let message = match error {
        sqlx::Error::Tls(_) => TLS_FAILURE,
        // SQLx's rustls socket wraps handshake validation errors in an I/O error.
        sqlx::Error::Io(error) if error.kind() == std::io::ErrorKind::InvalidData => TLS_FAILURE,
        sqlx::Error::Io(_) => "MySQL 网络连接失败或已断开。",
        sqlx::Error::PoolTimedOut => return ServiceError::new(ErrorCode::Timeout, "连接 MySQL 超时。"),
        sqlx::Error::Database(error) => match error
            .try_downcast_ref::<sqlx::mysql::MySqlDatabaseError>()
            .map(|error| error.number())
        {
            Some(1045) => "MySQL 用户或密码验证失败。",
            Some(1044 | 1049) => "默认库不存在或账户没有访问权限。",
            Some(3159 | 2026) => "MySQL 服务器拒绝当前 TLS 配置。",
            _ => fallback,
        },
        _ => fallback,
    };
    message.into()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(port: u16, transport: Transport) -> ConnectionConfig {
        ConnectionConfig {
            id: Uuid::new_v4(),
            host: "127.0.0.1".into(),
            port,
            user: "juju_test".into(),
            database: Some("juju_test".into()),
            transport,
            interval_ms: 1_000,
            connect_timeout_sec: 3,
            read_timeout_sec: 2,
            consecutive_failures: 2,
        }
    }

    #[test]
    #[ignore = "requires MySQL with an auto-generated server certificate and JUJU_TEST_MYSQL_PEM"]
    fn mysql_fixture_tls_modes_and_client_certificate() {
        let root = PathBuf::from(std::env::var("JUJU_TEST_MYSQL_PEM").unwrap());
        let port = std::env::var("JUJU_TEST_MYSQL_PORT").unwrap().parse().unwrap();
        let password = std::env::var("JUJU_TEST_MYSQL_PASSWORD").unwrap();
        tauri::async_runtime::block_on(async {
            for mode in [Transport::Disabled, Transport::Preferred, Transport::Required,
                         Transport::VerifyCa, Transport::VerifyIdentity] {
                let mut config = config(port, mode);
                let mut selection = certificates::Selection::default();
                if matches!(mode, Transport::VerifyCa | Transport::VerifyIdentity) {
                    config.user = std::env::var("JUJU_TEST_MYSQL_CERT_USER").unwrap_or(config.user);
                    selection = serde_json::from_value(json!({
                        "hasCaCert": true, "useClientCert": true,
                        "ca": file_io::read_to_string(root.join("ca.pem")).unwrap(),
                        "cert": file_io::read_to_string(root.join("client-cert.pem")).unwrap(),
                        "key": file_io::read_to_string(root.join("client-key.pem")).unwrap(),
                    })).unwrap();
                }
                let options = selection.options(&root, &config, &password).unwrap();
                let db = Connection::with_options(config, options);
                let result = db.request("SHOW SESSION STATUS LIKE 'Ssl_version'".into(), vec![], false).await;
                if matches!(mode, Transport::VerifyIdentity) {
                    // The fixture certificate lacks a SAN for 127.0.0.1.
                    assert!(result.unwrap_err().to_string().contains("TLS"));
                } else {
                    let result = result.unwrap();
                    let version = result["rows"][0][1].as_str().unwrap();
                    assert_eq!(version.is_empty(), matches!(mode, Transport::Disabled));
                }
            }
        });
    }

    #[test]
    fn remote_transport_and_timeout_bounds() {
        let mut options = config(3306, Transport::Disabled);
        options.host = "192.168.0.5".into();
        assert!(options.validate().is_ok());
        options.connect_timeout_sec = 301;
        assert!(options.validate().is_err());
        options.connect_timeout_sec = 10;
        options.read_timeout_sec = 0;
        assert!(options.validate().is_err());
        options.read_timeout_sec = 30;
        assert!(options.validate().is_ok());
    }

    #[test]
    fn mysql_read_errors_explain_tls_failure_without_exposing_driver_details() {
        let details = "private driver details";
        for error in [
            sqlx::Error::Tls(details.into()),
            sqlx::Error::Io(std::io::Error::new(std::io::ErrorKind::InvalidData, details)),
        ] {
            let message = mysql_read_error(error, "数据库查询失败。").to_string();
            assert!(message.contains("TLS") && message.contains("证书"));
            assert!(!message.contains(details));
        }
        let timeout = mysql_read_error(sqlx::Error::PoolTimedOut, "数据库查询失败。");
        assert_eq!(timeout.code, ErrorCode::Timeout);
    }

    #[test]
    #[ignore = "requires a locally published MySQL fixture (JUJU_TEST_MYSQL_PORT and JUJU_TEST_MYSQL_PASSWORD)"]
    fn mysql_fixture_queries_reports_health_and_releases_connections() {
        let port = std::env::var("JUJU_TEST_MYSQL_PORT")
            .unwrap()
            .parse()
            .unwrap();
        let password = std::env::var("JUJU_TEST_MYSQL_PASSWORD").unwrap();
        tauri::async_runtime::block_on(async {
            let connection = Arc::new(Connection::new(
                config(port, Transport::Required),
                &password,
            ));
            let mut first = connection.subscribe().unwrap();
            let mut second = connection.subscribe().unwrap();
            assert!(matches!(
                *first.borrow(),
                ConnectionState::Unknown | ConnectionState::Connected
            ));
            let result = connection
                .request(
                    "SELECT ? AS input, CAST(9007199254740993 AS UNSIGNED) AS large".into(),
                    vec![json!("中文 ' ?")],
                    false,
                )
                .await
                .unwrap();
            assert_eq!(
                result,
                json!({
                    "columns": ["input", "large"],
                    "rows": [["中文 ' ?", "9007199254740993"]],
                })
            );
            for subscription in [&mut first, &mut second] {
                tokio::time::timeout(
                    Duration::from_secs(5),
                    subscription.wait_for(|state| *state == ConnectionState::Connected),
                )
                .await
                .unwrap()
                .unwrap();
            }
            drop(first);
            let invalid = Arc::new(Connection::new(
                config(port, Transport::Required),
                "fixture-incorrect-password",
            ));
            let mut failed = invalid.subscribe().unwrap();
            tokio::time::timeout(
                Duration::from_secs(6),
                failed.wait_for(|state| *state == ConnectionState::Disconnected),
            )
            .await
            .unwrap()
            .unwrap();
            assert_eq!(*second.borrow(), ConnectionState::Connected);
            drop(invalid);
            if let Ok(fixture) = std::env::var("JUJU_TEST_MYSQL_CONTAINER") {
                use std::process::Command;

                struct PausedFixture(String);
                impl Drop for PausedFixture {
                    fn drop(&mut self) {
                        let _ = Command::new("docker").args(["unpause", &self.0]).output();
                    }
                }

                assert!(
                    Command::new("docker")
                        .args(["pause", &fixture])
                        .output()
                        .unwrap()
                        .status
                        .success()
                );
                let paused = PausedFixture(fixture);
                tokio::time::timeout(
                    Duration::from_secs(10),
                    second.wait_for(|state| *state == ConnectionState::Disconnected),
                )
                .await
                .unwrap()
                .unwrap();
                drop(paused);
                tokio::time::timeout(
                    Duration::from_secs(10),
                    second.wait_for(|state| *state == ConnectionState::Connected),
                )
                .await
                .unwrap()
                .unwrap();
            }
            let timed_out = connection
                .request("SELECT SLEEP(12)".into(), Vec::new(), false)
                .await;
            assert_eq!(timed_out.unwrap_err().code, ErrorCode::Timeout);
            let pool = connection.pool.clone();
            drop(connection);
            tokio::time::timeout(Duration::from_secs(5), pool.close_event())
                .await
                .unwrap();
            assert!(pool.is_closed());
        });
        #[cfg(windows)]
        {
            let id = Uuid::new_v4();
            credentials::write(id, &password).unwrap();
            let saved = credentials::read(id);
            credentials::restore(id, None).unwrap();
            assert_eq!(saved.unwrap().as_deref(), Some(password.as_str()));
            assert_eq!(credentials::read(id).unwrap(), None);
        }
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        if let Ok(monitor) = self.monitor.get_mut()
            && let Some(task) = monitor.take()
        {
            task.abort();
        }
        let pool = self.pool.clone();
        tauri::async_runtime::spawn(async move {
            pool.close().await;
        });
    }
}

fn cells(row: &MySqlRow) -> Result<Vec<Value>, String> {
    (0..row.len())
        .map(|index| {
            let raw = row.try_get_raw(index).map_err(|_| "无法读取数据库结果。")?;
            if raw.is_null() {
                return Ok(Value::Null);
            }
            let kind = raw.type_info();
            let invalid = |_| "数据库返回了不支持的列类型或值。".to_string();
            let value = match kind.name() {
                "BOOLEAN" => json!(row.try_get_unchecked::<bool, _>(index).map_err(invalid)?),
                kind if kind.starts_with("TINYINT")
                    || kind.starts_with("SMALLINT")
                    || kind.starts_with("MEDIUMINT")
                    || kind.starts_with("INT")
                    || kind.starts_with("BIGINT") =>
                {
                    if kind.ends_with("UNSIGNED") {
                        let value = row.try_get_unchecked::<u64, _>(index).map_err(invalid)?;
                        if value <= 9_007_199_254_740_991 {
                            json!(value)
                        } else {
                            json!(value.to_string())
                        }
                    } else {
                        let value = row.try_get_unchecked::<i64, _>(index).map_err(invalid)?;
                        if value.unsigned_abs() <= 9_007_199_254_740_991 {
                            json!(value)
                        } else {
                            json!(value.to_string())
                        }
                    }
                }
                "FLOAT" => json!(row.try_get_unchecked::<f32, _>(index).map_err(invalid)?),
                "DOUBLE" => json!(row.try_get_unchecked::<f64, _>(index).map_err(invalid)?),
                "DATE" => json!(
                    row.try_get_unchecked::<chrono::NaiveDate, _>(index)
                        .map_err(invalid)?
                        .to_string()
                ),
                "TIMESTAMP" | "DATETIME" => json!(
                    row.try_get_unchecked::<chrono::NaiveDateTime, _>(index)
                        .map_err(invalid)?
                        .to_string()
                ),
                "JSON" => row.try_get_unchecked::<Value, _>(index).map_err(invalid)?,
                _ => json!(row.try_get_unchecked::<String, _>(index).map_err(invalid)?),
            };
            Ok(value)
        })
        .collect()
}

#[derive(Default)]
pub struct Connections(Mutex<HashMap<Uuid, Weak<Connection>>>);

impl Connections {
    pub fn connection(&self, app: &AppHandle, id: Uuid) -> Result<Arc<Connection>, String> {
        self.connection_at(app, id, None).map_err(|e| e.to_string())
    }

    fn connection_at(&self, app: &AppHandle, id: Uuid, expected: Option<&str>) -> Result<Arc<Connection>, ServiceError> {
        let path = config_path(app, id)?;
        let transaction = file_io::resource_lock(&path.with_extension("lock")).map_err(|e| e.to_string())?;
        let _transaction = transaction.lock().map_err(|_| "连接配置不可用。")?;
        let profile = profiles::read_at(&path, id, expected)?.ok_or("连接配置不存在。")?;
        if let Some(connection) = self.0.lock().map_err(|_| "连接服务不可用。")?.get(&id).and_then(Weak::upgrade) {
            return Ok(connection);
        }
        let password = credentials::read(profile.credential())?.ok_or("此计算机上没有保存连接凭据。")?;
        let mut open = self.0.lock().map_err(|_| "连接服务不可用。")?;
        open.retain(|_, connection| connection.strong_count() > 0);
        if open.len() >= LIMIT {
            return Err("活动连接数超过限制。".into());
        }
        // A lazy pool needs a Tokio context, even when requested by a QuickJS worker.
        let handle = tauri::async_runtime::handle();
        let _runtime = handle.inner().enter();
        let connection = Arc::new(Connection::new(profile.config, &password));
        open.insert(id, Arc::downgrade(&connection));
        Ok(connection)
    }

    fn save(
        &self,
        app: &AppHandle,
        config: ConnectionConfig,
        password: Option<String>,
    ) -> Result<(), String> {
        profiles::save(self, app, config, None, password, None).map(|_| ()).map_err(|e| e.to_string())
    }
}

fn config_path(app: &AppHandle, id: Uuid) -> Result<PathBuf, String> {
    let root =
        file_io::canonicalize(AppSettings::load(app)?.data_root).map_err(|e| e.to_string())?;
    let file = tool_documents::document_path(&root, &format!("connections/{id}.json"))?;
    let parent = file.parent().ok_or("无效连接配置路径。")?;
    file_io::create_dir_all(parent).map_err(|e| e.to_string())?;
    Ok(file)
}

#[tauri::command]
pub async fn save_mysql_connection(
    window: WebviewWindow,
    config: ConnectionConfig,
    password: Option<String>,
) -> Result<(), String> {
    if window.label() != "settings" && builtin_tools::window_identity(window.label()).is_none() {
        return Err("窗口无权设置连接。".into());
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Connections>().save(&app, config, password)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
mod credentials {
    use super::*;
    use windows_sys::Win32::Foundation::{ERROR_NOT_FOUND, GetLastError};
    use windows_sys::Win32::Security::Credentials::{
        CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CredDeleteW, CredFree,
        CredReadW, CredWriteW,
    };

    fn name(id: Uuid) -> Vec<u16> {
        format!("{}/mysql/{id}", crate::ENV.identifier())
            .encode_utf16()
            .chain([0])
            .collect()
    }

    pub fn read(id: Uuid) -> Result<Option<String>, String> {
        let name = name(id);
        let mut entry = std::ptr::null_mut::<CREDENTIALW>();
        unsafe {
            if CredReadW(name.as_ptr(), CRED_TYPE_GENERIC, 0, &mut entry) == 0 {
                return if GetLastError() == ERROR_NOT_FOUND {
                    Ok(None)
                } else {
                    Err("无法读取系统保存的凭据。".into())
                };
            }
            let data = &*entry;
            let bytes = if data.CredentialBlobSize == 0 {
                &[]
            } else {
                std::slice::from_raw_parts(data.CredentialBlob, data.CredentialBlobSize as usize)
            };
            let value = std::str::from_utf8(bytes)
                .map(str::to_string)
                .map_err(|_| "凭据格式无效。".into());
            CredFree(entry.cast());
            value.map(Some)
        }
    }

    pub fn write(id: Uuid, password: &str) -> Result<(), String> {
        if password.len() > 2_048 {
            return Err("凭据过长。".into());
        }
        let mut name = name(id);
        let mut blob = password.as_bytes().to_vec();
        let mut credential: CREDENTIALW = unsafe { std::mem::zeroed() };
        credential.Type = CRED_TYPE_GENERIC;
        credential.TargetName = name.as_mut_ptr();
        credential.CredentialBlobSize = blob.len() as u32;
        credential.CredentialBlob = blob.as_mut_ptr();
        credential.Persist = CRED_PERSIST_LOCAL_MACHINE;
        let result = unsafe { CredWriteW(&credential, 0) };
        blob.fill(0);
        if result == 0 {
            Err("无法保存系统凭据。".into())
        } else {
            Ok(())
        }
    }

    pub fn restore(id: Uuid, password: Option<&str>) -> Result<(), String> {
        if let Some(password) = password {
            return write(id, password);
        }
        let name = name(id);
        unsafe {
            if CredDeleteW(name.as_ptr(), CRED_TYPE_GENERIC, 0) == 0
                && GetLastError() != ERROR_NOT_FOUND
            {
                return Err("无法移除系统凭据。".into());
            }
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod credentials {
    use super::*;
    pub fn read(_: Uuid) -> Result<Option<String>, String> {
        Err("当前平台未配置系统凭据存储。".into())
    }
    pub fn write(_: Uuid, _: &str) -> Result<(), String> {
        Err("当前平台未配置系统凭据存储。".into())
    }
    pub fn restore(_: Uuid, _: Option<&str>) -> Result<(), String> {
        Err("当前平台未配置系统凭据存储。".into())
    }
}
