//! Read-only, bounded MySQL metadata transport shared by built-in tools.
use super::*;
use futures_util::future::{Either, select};
use std::time::Instant;

const PAGE_SIZE: usize = 200;
const READER_LIMIT: usize = 16;
const READER_IDLE: Duration = Duration::from_secs(90);

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ObjectKind {
    Table,
    View,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MetadataRequest {
    Version,
    Server,
    TlsVersion,
    Schemas {
        after: Option<String>,
    },
    Objects {
        schema: String,
        after: Option<String>,
    },
    Database {
        schema: String,
    },
    DatabaseDefaults {
        schema: String,
    },
    Object {
        schema: String,
        name: String,
        object: ObjectKind,
    },
    ObjectProperties {
        schema: String,
        name: String,
    },
    Columns {
        schema: String,
        name: String,
        after: Option<String>,
    },
    Indexes {
        schema: String,
        name: String,
        after: Option<String>,
    },
    ForeignKeys {
        schema: String,
        name: String,
        after: Option<String>,
    },
    Checks {
        schema: String,
        name: String,
        after: Option<String>,
    },
}

fn quoted(name: &str) -> Result<String, ServiceError> {
    if name.is_empty() || name.chars().count() > 64 || name.contains('\0') {
        return Err(ServiceError::new(
            ErrorCode::InvalidInput,
            "MySQL 标识符无效。",
        ));
    }
    Ok(format!("`{}`", name.replace('`', "``")))
}

impl MetadataRequest {
    fn statement(self) -> Result<(String, Vec<Value>), ServiceError> {
        const SCHEMAS: &str = "SELECT SCHEMA_NAME, DEFAULT_CHARACTER_SET_NAME, DEFAULT_COLLATION_NAME \
            FROM INFORMATION_SCHEMA.SCHEMATA WHERE BINARY SCHEMA_NAME > BINARY ? \
            ORDER BY BINARY SCHEMA_NAME LIMIT 201";
        const OBJECTS: &str = "SELECT TABLE_NAME, TABLE_TYPE, TABLE_COMMENT FROM INFORMATION_SCHEMA.TABLES \
            WHERE BINARY TABLE_SCHEMA = BINARY ? AND BINARY TABLE_NAME > BINARY ? \
            AND TABLE_TYPE IN ('BASE TABLE', 'VIEW') ORDER BY BINARY TABLE_NAME LIMIT 201";
        Ok(match self {
            Self::Version => ("SELECT VERSION()".into(), vec![]),
            Self::Server => ("SELECT VERSION(), @@lower_case_table_names, @@sql_mode, @@server_uuid".into(), vec![]),
            Self::TlsVersion => ("SHOW SESSION STATUS LIKE 'Ssl_version'".into(), vec![]),
            Self::Schemas { after } => (SCHEMAS.into(), vec![json!(after.unwrap_or_default())]),
            Self::Objects { schema, after } => (OBJECTS.into(), vec![json!(schema), json!(after.unwrap_or_default())]),
            Self::Database { schema } => (format!("SHOW CREATE DATABASE {}", quoted(&schema)?), vec![]),
            Self::DatabaseDefaults { schema } => (
                "SELECT DEFAULT_CHARACTER_SET_NAME, DEFAULT_COLLATION_NAME FROM INFORMATION_SCHEMA.SCHEMATA \
                 WHERE BINARY SCHEMA_NAME = BINARY ?".into(), vec![json!(schema)]
            ),
            Self::Object { schema, name, object } => {
                let kind = match object { ObjectKind::Table => "TABLE", ObjectKind::View => "VIEW" };
                (format!("SHOW CREATE {kind} {}.{}", quoted(&schema)?, quoted(&name)?), vec![])
            }
            Self::ObjectProperties { schema, name } => (
                "SELECT t.TABLE_TYPE, t.TABLE_COMMENT, c.CHARACTER_SET_NAME, t.TABLE_COLLATION, \
                 v.CHARACTER_SET_CLIENT, v.COLLATION_CONNECTION, t.ENGINE, t.ROW_FORMAT \
                 FROM INFORMATION_SCHEMA.TABLES t \
                 LEFT JOIN INFORMATION_SCHEMA.COLLATIONS c ON c.COLLATION_NAME = t.TABLE_COLLATION \
                 LEFT JOIN INFORMATION_SCHEMA.VIEWS v ON v.TABLE_SCHEMA = t.TABLE_SCHEMA AND v.TABLE_NAME = t.TABLE_NAME \
                 WHERE BINARY t.TABLE_SCHEMA = BINARY ? AND BINARY t.TABLE_NAME = BINARY ?".into(),
                vec![json!(schema), json!(name)]
            ),
            Self::Columns { schema, name, after } => (
                "SELECT CAST(ORDINAL_POSITION AS CHAR), COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, \
                 COLUMN_DEFAULT, EXTRA, COLUMN_COMMENT, CHARACTER_SET_NAME, COLLATION_NAME, GENERATION_EXPRESSION \
                 FROM INFORMATION_SCHEMA.COLUMNS \
                 WHERE BINARY TABLE_SCHEMA = BINARY ? AND BINARY TABLE_NAME = BINARY ? AND ORDINAL_POSITION > ? \
                 ORDER BY ORDINAL_POSITION LIMIT 201".into(),
                vec![json!(schema), json!(name), json!(after.unwrap_or_else(|| "0".into()).parse::<u32>()
                    .map_err(|_| ServiceError::new(ErrorCode::InvalidInput, "列分页游标无效。"))?)]
            ),
            Self::Indexes { schema, name, after } => metadata_page(
                "SELECT ROW_NUMBER() OVER (ORDER BY BINARY INDEX_NAME, SEQ_IN_INDEX) AS pos, \
                 INDEX_NAME, INDEX_TYPE, NON_UNIQUE, INDEX_COMMENT, IS_VISIBLE, SEQ_IN_INDEX, \
                 COLUMN_NAME, EXPRESSION, SUB_PART, COLLATION \
                 FROM INFORMATION_SCHEMA.STATISTICS \
                 WHERE BINARY TABLE_SCHEMA = BINARY ? AND BINARY TABLE_NAME = BINARY ?",
                schema, name, after,
            )?,
            Self::ForeignKeys { schema, name, after } => metadata_page(
                "SELECT ROW_NUMBER() OVER (ORDER BY BINARY k.CONSTRAINT_NAME, k.ORDINAL_POSITION) AS pos, \
                 k.CONSTRAINT_NAME, k.COLUMN_NAME, k.REFERENCED_TABLE_SCHEMA, k.REFERENCED_TABLE_NAME, \
                 k.REFERENCED_COLUMN_NAME, r.UPDATE_RULE, r.DELETE_RULE \
                 FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE k JOIN INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS r \
                 ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME \
                 AND r.TABLE_NAME = k.TABLE_NAME \
                 WHERE BINARY k.TABLE_SCHEMA = BINARY ? AND BINARY k.TABLE_NAME = BINARY ? \
                 AND k.REFERENCED_TABLE_NAME IS NOT NULL",
                schema, name, after,
            )?,
            Self::Checks { schema, name, after } => metadata_page(
                "SELECT ROW_NUMBER() OVER (ORDER BY BINARY t.CONSTRAINT_NAME) AS pos, \
                 t.CONSTRAINT_NAME, c.CHECK_CLAUSE, t.ENFORCED \
                 FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS t JOIN INFORMATION_SCHEMA.CHECK_CONSTRAINTS c \
                 ON c.CONSTRAINT_SCHEMA = t.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME = t.CONSTRAINT_NAME \
                 WHERE BINARY t.TABLE_SCHEMA = BINARY ? AND BINARY t.TABLE_NAME = BINARY ? \
                 AND t.CONSTRAINT_TYPE = 'CHECK'",
                schema, name, after,
            )?,
        })
    }
}

// The first cell is the string cursor used by the bounded metadata transport.
fn metadata_page(
    query: &str,
    schema: String,
    name: String,
    after: Option<String>,
) -> Result<(String, Vec<Value>), ServiceError> {
    let cursor = after
        .as_deref()
        .unwrap_or("0")
        .parse::<u32>()
        .map_err(|_| ServiceError::new(ErrorCode::InvalidInput, "元数据分页游标无效。"))?;
    Ok((
        format!(
            "SELECT CAST(m.pos AS CHAR) AS cursor_value, m.* FROM ({query}) m WHERE m.pos > ? ORDER BY m.pos LIMIT 201"
        ),
        vec![json!(schema), json!(name), json!(cursor)],
    ))
}

struct Reader {
    owner: String,
    instance: String,
    connection: Arc<Connection>,
    cancelled: watch::Sender<bool>,
    last_used: Instant,
}

impl Drop for Reader {
    fn drop(&mut self) {
        let _ = self.cancelled.send(true);
    }
}

#[derive(Default)]
pub struct MysqlReaders(Mutex<HashMap<Uuid, Reader>>);

impl MysqlReaders {
    pub fn release_window(&self, label: &str) {
        if let Ok(mut active) = self.0.lock() {
            active.retain(|_, reader| reader.owner != label);
        }
    }
}

#[tauri::command]
pub async fn open_mysql_reader(
    window: WebviewWindow,
    instance: String,
    config: ConnectionConfig,
    password: String,
    certificates: certificates::Selection,
) -> Result<Uuid, ServiceError> {
    profiles::authorize(&window, &instance)?;
    config.validate()?;
    let app = window.app_handle().clone();
    let reader = app.state::<MysqlReaders>();
    let checks = app.state::<crate::tool_close::ToolCloseChecks>();
    let _operation = checks.begin_creation()?;
    let tool = builtin_tools::window_identity(window.label())
        .ok_or("未知工具。")?
        .0
        .to_owned();
    let owner = app.clone();
    let options = tauri::async_runtime::spawn_blocking(move || {
        let directory = tool_documents::directory(&owner, &tool)?;
        certificates
            .options(&directory, &config, &password)
            .map(|options| (config, options))
    })
    .await
    .map_err(|e| e.to_string())??;
    let (config, options) = options;
    let mut readers = reader.0.lock().map_err(|_| "元数据服务不可用。")?;
    readers.retain(|_, reader| reader.last_used.elapsed() < READER_IDLE);
    profiles::authorize(&window, &instance)?;
    if readers.len() >= READER_LIMIT {
        return Err(ServiceError::new(ErrorCode::Busy, "元数据会话数超过限制。"));
    }
    let handle = Uuid::new_v4();
    readers.insert(
        handle,
        Reader {
            owner: window.label().to_owned(),
            instance,
            connection: Arc::new(Connection::with_options(config, options)),
            cancelled: watch::channel(false).0,
            last_used: Instant::now(),
        },
    );
    Ok(handle)
}

#[tauri::command]
pub async fn read_mysql_metadata(
    window: WebviewWindow,
    diagnostic: Option<crate::logging::Trace>,
    instance: String,
    reader: Uuid,
    request: MetadataRequest,
) -> Result<Value, ServiceError> {
    profiles::authorize(&window, &instance)?;
    let (connection, mut cancelled) = {
        let service = window.state::<MysqlReaders>();
        let mut readers = service.0.lock().map_err(|_| "元数据服务不可用。")?;
        let slot = readers
            .get_mut(&reader)
            .filter(|entry| entry.owner == window.label() && entry.instance == instance)
            .ok_or_else(|| ServiceError::new(ErrorCode::Stopped, "元数据会话已结束。"))?;
        slot.last_used = Instant::now();
        (slot.connection.clone(), slot.cancelled.subscribe())
    };
    let paged = matches!(
        request,
        MetadataRequest::Objects { .. }
            | MetadataRequest::Schemas { .. }
            | MetadataRequest::Columns { .. }
            | MetadataRequest::Indexes { .. }
            | MetadataRequest::ForeignKeys { .. }
            | MetadataRequest::Checks { .. }
    );
    let (sql, args) = request.statement()?;
    let started = Instant::now();
    let result = select(
        Box::pin(connection.request(sql, args, false)),
        Box::pin(cancelled.changed()),
    )
    .await;
    let Either::Left((rows, _)) = result else {
        return Err(ServiceError::new(ErrorCode::Stopped, "元数据读取已取消。"));
    };
    if started.elapsed().as_secs() >= 2 || rows.is_err() || log::log_enabled!(log::Level::Trace) {
        let trace = crate::logging::Trace::from_ipc(diagnostic,window.label(),"mysql.metadata");
        let level = if rows.is_err() { log::Level::Error } else if started.elapsed().as_secs() >= 2 {
            log::Level::Warn
        } else { log::Level::Trace };
        trace.child().event(level,"rust","metadata","读取数据库元数据",json!({
            "durationMs":started.elapsed().as_millis(),
            "count":rows.as_ref().ok().and_then(|r|r["rows"].as_array()).map(Vec::len),
        }));
    }
    let mut result = rows?;
    if paged {
        let data = result["rows"]
            .as_array_mut()
            .ok_or("元数据分页格式无效。")?;
        if data.len() > PAGE_SIZE {
            data.truncate(PAGE_SIZE);
            let cursor = data
                .last()
                .and_then(|row| row[0].as_str())
                .map(str::to_owned);
            result["next"] = json!(cursor);
        }
    }
    Ok(result)
}

#[tauri::command]
pub async fn close_mysql_reader(
    window: WebviewWindow,
    instance: String,
    reader: Uuid,
) -> Result<(), ServiceError> {
    let service = window.state::<MysqlReaders>();
    let mut readers = service.0.lock().map_err(|_| "元数据服务不可用。")?;
    if readers
        .get(&reader)
        .is_some_and(|entry| entry.owner == window.label() && entry.instance == instance)
    {
        readers.remove(&reader);
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn mysql_metadata_separates_identifier_quoting_and_value_binding() {
    let (sql, params) = MetadataRequest::Object {
        schema: "sales".into(),
        name: "quote`name".into(),
        object: ObjectKind::View,
    }
    .statement()
    .unwrap();
    assert_eq!(sql, "SHOW CREATE VIEW `sales`.`quote``name`");
    assert!(params.is_empty());
    let (sql, params) = MetadataRequest::Objects {
        schema: "test'".into(),
        after: Some("last".into()),
    }
    .statement()
    .unwrap();
    assert!(!sql.contains("test'"));
    assert_eq!(params, [json!("test'"), json!("last")]);
    for kind in ["indexes", "foreignKeys", "checks"] {
        let request = |after: &str| {
            serde_json::from_value::<MetadataRequest>(json!({
                "kind": kind, "schema": "sales'", "name": "table`name", "after": after
            }))
            .unwrap()
        };
        let (sql, params) = request("200").statement().unwrap();
        assert!(!sql.contains("sales'") && !sql.contains("table`name"));
        assert_eq!(params, [json!("sales'"), json!("table`name"), json!(200)]);
        assert!(request("bad cursor").statement().is_err());
    }
}
