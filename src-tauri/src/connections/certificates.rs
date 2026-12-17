use super::*;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject};
use std::path::Path;

const FILES: [&str; 3] = ["ca.pem", "client-cert.pem", "client-key.pem"];
const LIMIT: u64 = 1024 * 1024;
type Bundle = [Option<Vec<u8>>; 3];

// Omitted contents reuse the managed file. Disabled slots are removed on commit.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    has_ca_cert: bool,
    use_client_cert: bool,
    ca: Option<String>,
    cert: Option<String>,
    key: Option<String>,
}

fn read(dir: &Path, index: usize) -> Result<Option<Vec<u8>>, ServiceError> {
    let path = tool_documents::document_path(dir, FILES[index])?;
    file_io::read_regular_limited(&path, LIMIT).map_err(|e| e.to_string().into())
}

fn chain(bytes: &[u8]) -> Result<Vec<CertificateDer<'static>>, ServiceError> {
    let chain = CertificateDer::pem_slice_iter(bytes)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "证书 PEM 格式无效。")?;
    if chain.is_empty() {
        return Err("请选择 PEM 格式的证书。".into());
    }
    let mut roots = rustls::RootCertStore::empty();
    for cert in &chain {
        roots.add(cert.clone()).map_err(|_| "证书内容无效。")?;
    }
    Ok(chain)
}

impl Selection {
    fn resolve(self, dir: &Path, mode: Transport) -> Result<Bundle, ServiceError> {
        if self.has_ca_cert && !matches!(mode, Transport::VerifyCa | Transport::VerifyIdentity)
            || self.use_client_cert && matches!(mode, Transport::Preferred | Transport::Disabled)
        {
            return Err("证书与加密模式不匹配。".into());
        }
        let enabled = [self.has_ca_cert, self.use_client_cert, self.use_client_cert];
        let mut bundle = Bundle::default();
        for (i, draft) in [self.ca, self.cert, self.key].into_iter().enumerate() {
            if enabled[i] {
                bundle[i] = Some(match draft {
                    Some(value) if value.len() as u64 <= LIMIT => value.into_bytes(),
                    Some(_) => return Err("证书或私钥不能超过 1 MiB。".into()),
                    None => {
                        read(dir, i)?.ok_or_else(|| format!("缺少 {}，请重新选择。", FILES[i]))?
                    }
                });
            }
        }
        if let Some(ca) = &bundle[0] {
            chain(ca)?;
        }
        if let (Some(cert), Some(key)) = (&bundle[1], &bundle[2]) {
            let key =
                PrivateKeyDer::from_pem_slice(key).map_err(|_| "请选择未加密的 PEM 私钥。")?;
            rustls::sign::CertifiedKey::from_der(
                chain(cert)?,
                key,
                &rustls::crypto::ring::default_provider(),
            )
            .map_err(|_| "客户端证书与私钥不匹配或私钥无效。")?;
        }
        Ok(bundle)
    }

    pub(super) fn options(
        self,
        root: &Path,
        config: &ConnectionConfig,
        password: &str,
    ) -> Result<MySqlConnectOptions, ServiceError> {
        let lock = file_io::resource_lock(root).map_err(|e| e.to_string())?;
        let _guard = lock.lock().map_err(|_| "工具文档服务不可用。")?;
        let dir = tool_documents::document_path(root, &format!("certificates/{}", config.id))?;
        let [ca, cert, key] = self.resolve(&dir, config.transport)?;
        let mut options = config.options(password);
        if let Some(ca) = ca {
            options = options.ssl_ca_from_pem(ca);
        }
        if let (Some(cert), Some(key)) = (cert, key) {
            options = options
                .ssl_client_cert_from_pem(cert)
                .ssl_client_key_from_pem(key);
        }
        Ok(options)
    }
}

fn replace(path: &Path, value: Option<&[u8]>) -> Result<(), ServiceError> {
    match value {
        Some(bytes) => file_io::write_atomic(path, bytes),
        None => file_io::remove_file(path),
    }
    .map_err(|e| e.to_string().into())
}

fn commit(
    root: &Path,
    id: Uuid,
    mode: Transport,
    selection: Selection,
    text: &str,
    revision: Option<&str>,
) -> Result<String, ServiceError> {
    let lock = file_io::resource_lock(root).map_err(|e| e.to_string())?;
    let _guard = lock.lock().map_err(|_| "工具文档服务不可用。")?;
    let dir = tool_documents::document_path(root, &format!("certificates/{id}"))?;
    let next = selection.resolve(&dir, mode)?;
    let mut undo = Vec::new();
    let result = (|| {
        for (i, value) in next.iter().enumerate() {
            let old = read(&dir, i)?;
            if &old == value {
                continue;
            }
            if value.is_some() {
                file_io::create_dir_all(&dir).map_err(|e| e.to_string())?;
            }
            let path = dir.join(FILES[i]);
            replace(&path, value.as_deref())?;
            undo.push((path, old));
        }
        tool_documents::write_locked(root, "connections.csv", text, revision, None)
    })();
    if result.is_err() {
        for (path, old) in undo.into_iter().rev() {
            replace(&path, old.as_deref())
                .map_err(|_| "保存失败，无法恢复原证书，请检查证书目录。")?;
        }
    }
    // Only remove an empty directory; never delete unrelated files.
    let _ = std::fs::remove_dir(dir);
    result
}

#[cfg(test)]
#[test]
#[ignore = "requires the MySQL fixture PEM files in JUJU_TEST_MYSQL_PEM"]
fn managed_files_roundtrip_and_reject_mismatched_replacement() {
    let fixture = PathBuf::from(std::env::var("JUJU_TEST_MYSQL_PEM").unwrap());
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    file_io::create_dir_all(&root).unwrap();
    let id = Uuid::new_v4();
    let dir = root.join("certificates").join(id.to_string());
    let saved = || Selection {
        has_ca_cert: true,
        use_client_cert: true,
        ..Default::default()
    };
    let draft = Selection {
        ca: Some(file_io::read_to_string(fixture.join("ca.pem")).unwrap()),
        cert: Some(file_io::read_to_string(fixture.join("client-cert.pem")).unwrap()),
        key: Some(file_io::read_to_string(fixture.join("client-key.pem")).unwrap()),
        ..saved()
    };
    let mode = Transport::VerifyCa;
    let rev = commit(&root, id, mode, draft, "first", None).unwrap();
    let original = saved().resolve(&dir, mode).unwrap();
    let bad = Selection {
        key: Some(file_io::read_to_string(fixture.join("server-key.pem")).unwrap()),
        ..saved()
    };
    assert!(commit(&root, id, mode, bad, "second", Some(&rev)).is_err());
    assert_eq!(saved().resolve(&dir, mode).unwrap(), original);
    let changed = Selection {
        ca: Some(format!(
            "{}\n",
            file_io::read_to_string(fixture.join("ca.pem")).unwrap()
        )),
        ..saved()
    };
    commit(&root, id, mode, changed, "second", Some(&rev)).unwrap();
    let next = saved().resolve(&dir, mode).unwrap();
    assert_ne!(original[0], next[0]);
    assert_eq!(original[1..], next[1..]);
    file_io::remove_file(dir.join("ca.pem")).unwrap();
    assert!(saved().resolve(&dir, mode).is_err());
    std::fs::remove_dir_all(root).unwrap();
}

#[cfg(test)]
#[test]
fn csv_conflict_restores_the_previous_certificate_files() {
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let id = Uuid::new_v4();
    let dir = root.join("certificates").join(id.to_string());
    file_io::create_dir_all(&dir).unwrap();
    for file in FILES {
        file_io::write_atomic(dir.join(file), file).unwrap();
    }
    let revision = tool_documents::write(&root, "connections.csv", "external", None).unwrap();
    let delete = |expected| {
        commit(
            &root,
            id,
            Transport::Disabled,
            Selection::default(),
            "new",
            expected,
        )
    };
    assert_eq!(delete(None).unwrap_err().code, ErrorCode::Conflict);
    for file in FILES {
        assert_eq!(file_io::read_to_string(dir.join(file)).unwrap(), file);
    }
    delete(Some(&revision)).unwrap();
    assert!(!dir.exists());
    std::fs::remove_dir_all(root).unwrap();
}

#[tauri::command]
pub async fn commit_mysql_connections(
    window: WebviewWindow,
    diagnostic: Option<crate::logging::Trace>,
    instance: String,
    id: Uuid,
    mode: Transport,
    certificates: Selection,
    text: String,
    revision: Option<String>,
) -> Result<String, ServiceError> {
    profiles::authorize(&window, &instance)?;
    let app = window.app_handle().clone();
    let tool = builtin_tools::window_identity(window.label())
        .ok_or("未知工具。")?
        .0
        .to_owned();
    let trace = crate::logging::Trace::from_ipc(diagnostic,window.label(),"mysql.connection.save");
    tauri::async_runtime::spawn_blocking(move || {
        let _scope = trace.enter();
        let checks = app.state::<crate::tool_close::ToolCloseChecks>();
        let _operation = checks.begin_creation()?;
        commit(
            &tool_documents::directory(&app, &tool)?,
            id,
            mode,
            certificates,
            &text,
            revision.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}
