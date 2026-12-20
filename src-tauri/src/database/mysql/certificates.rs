use super::*;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject};
const LIMIT: u64 = 1024 * 1024;
type Bundle = [Option<Vec<u8>>; 3];

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    has_ca_cert: bool,
    use_client_cert: bool,
    ca: Option<String>,
    cert: Option<String>,
    key: Option<String>,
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
    fn resolve(self, mode: Transport) -> Result<Bundle, ServiceError> {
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
                    None => return Err("缺少证书或私钥内容。".into()),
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
        config: &ConnectionConfig,
        password: &str,
    ) -> Result<MySqlConnectOptions, ServiceError> {
        let [ca, cert, key] = self.resolve(config.transport)?;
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

#[tauri::command]
pub fn validate_mysql_tls(mode: Transport, certificates: Selection) -> Result<(), ServiceError> {
    certificates.resolve(mode).map(|_| ())
}

#[test]
fn rejects_missing_and_invalid_pem() {
    for ca in [None, Some("invalid".to_string())] {
        let input = Selection {
            has_ca_cert: true,
            ca,
            ..Default::default()
        };
        assert!(input.resolve(Transport::VerifyCa).is_err());
    }
}
