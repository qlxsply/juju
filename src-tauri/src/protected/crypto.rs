use super::{Error, LIMIT, Result};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{Engine, engine::general_purpose::STANDARD};
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305,
    aead::{Aead, Payload},
};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::Sha256;
use std::collections::HashMap;
use uuid::Uuid;
use zeroize::Zeroizing;

pub fn random<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|_| Error::Random)?;
    Ok(bytes)
}
fn decode(value: &str) -> Result<Vec<u8>> {
    STANDARD.decode(value).map_err(|_| Error::Invalid)
}

type Key = Zeroizing<[u8; 32]>;
#[derive(Default)]
pub struct Keyring(HashMap<Uuid, HashMap<String, Key>>);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct KeyRef {
    handle: Uuid,
    purpose: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Cipher {
    nonce: String,
    body: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Sealed {
    key: KeyRef,
    aad: String,
    cipher: Cipher,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum Source {
    Text(Zeroizing<String>),
    Sealed(Sealed),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Input {
    aad: String,
    source: Source,
}

#[derive(Deserialize)]
#[serde(
    tag = "algorithm",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Operation {
    #[serde(rename = "random-256")]
    Random,
    #[serde(rename = "argon2id-hkdf-sha256")]
    Derive {
        password: Zeroizing<String>,
        salt: String,
        context: String,
        memory_kib: u32,
        iterations: u32,
        lanes: u32,
        purposes: Vec<String>,
    },
    #[serde(rename = "release")]
    Release { handle: Uuid },
    #[serde(rename = "hmac-sha256")]
    Authenticate {
        key: KeyRef,
        text: Zeroizing<String>,
        expected: Option<String>,
    },
    #[serde(rename = "xchacha20-poly1305/seal")]
    Seal { key: KeyRef, items: Vec<Input> },
    #[serde(rename = "xchacha20-poly1305/open")]
    Open {
        items: Vec<Sealed>,
        inspect_json_strings: bool,
    },
}

impl Keyring {
    fn get(&self, key: &KeyRef) -> Result<&[u8; 32]> {
        self.0
            .get(&key.handle)
            .and_then(|keys| keys.get(&key.purpose))
            .map(|v| &**v)
            .ok_or(Error::Denied)
    }
    fn decrypt(&self, value: &Sealed) -> Result<Zeroizing<Vec<u8>>> {
        let nonce: [u8; 24] = decode(&value.cipher.nonce)?
            .try_into()
            .map_err(|_| Error::Invalid)?;
        XChaCha20Poly1305::new(self.get(&value.key)?.into())
            .decrypt(
                (&nonce).into(),
                Payload {
                    msg: &decode(&value.cipher.body)?,
                    aad: &decode(&value.aad)?,
                },
            )
            .map(Zeroizing::new)
            .map_err(|_| Error::Invalid)
    }
    fn seal(&self, key: &KeyRef, item: Input) -> Result<Cipher> {
        let bytes;
        let msg = match &item.source {
            Source::Text(text) => text.as_bytes(),
            Source::Sealed(value) => {
                bytes = self.decrypt(value)?;
                bytes.as_slice()
            }
        };
        let nonce = random::<24>()?;
        let cipher = XChaCha20Poly1305::new(self.get(key)?.into());
        let aad = decode(&item.aad)?;
        let body = cipher
            .encrypt((&nonce).into(), Payload { msg, aad: &aad })
            .map_err(|_| Error::Invalid)?;
        let check = Zeroizing::new(
            cipher
                .decrypt(
                    (&nonce).into(),
                    Payload {
                        msg: &body,
                        aad: &aad,
                    },
                )
                .map_err(|_| Error::Invalid)?,
        );
        if check.as_slice() != msg {
            return Err(Error::Invalid);
        }
        Ok(Cipher {
            nonce: STANDARD.encode(nonce),
            body: STANDARD.encode(body),
        })
    }
    // 受保护的 JSON 字符串可直接拼入剪贴板，不将解密结果发回 WebView。
    pub fn join(&self, parts: Vec<Source>) -> Result<Zeroizing<String>> {
        let mut text = Zeroizing::new(String::new());
        for part in parts {
            let value = match part {
                Source::Text(value) => value,
                Source::Sealed(sealed) => Zeroizing::new(
                    serde_json::from_slice::<String>(&self.decrypt(&sealed)?)
                        .map_err(|_| Error::Invalid)?,
                ),
            };
            if text.len().saturating_add(value.len()) > LIMIT as usize {
                return Err(Error::Input);
            }
            text.push_str(&value);
        }
        Ok(text)
    }
    pub fn run(&mut self, op: Operation) -> Result<Value> {
        match op {
            Operation::Random => Ok(json!(STANDARD.encode(random::<32>()?))),
            Operation::Derive {
                password,
                salt,
                context,
                memory_kib,
                iterations,
                lanes,
                purposes,
            } => {
                // 每次只允许一个派生任务；最多同时持有当前、复验及换密所需的三组密钥。
                if self.0.len() >= 3
                    || password.is_empty()
                    || password.len() > 4096
                    // 宿主只约束资源范围；具体工作因子由使用方的协议指定。
                    || !(65536..=131072).contains(&memory_kib)
                    || !(3..=6).contains(&iterations)
                    || !(1..=4).contains(&lanes)
                    || !(1..=16).contains(&purposes.len())
                {
                    return Err(Error::Input);
                }
                let salt = decode(&salt)?;
                if salt.len() != 32 {
                    return Err(Error::Input);
                }
                let params = Params::new(memory_kib, iterations, lanes, Some(32))
                    .map_err(|_| Error::Input)?;
                let mut root = Zeroizing::new([0; 32]);
                Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
                    .hash_password_into(password.as_bytes(), &salt, root.as_mut())
                    .map_err(|_| Error::Invalid)?;
                let hk = Hkdf::<Sha256>::new(Some(&decode(&context)?), root.as_ref());
                let mut keys = HashMap::new();
                for purpose in purposes {
                    if purpose.is_empty() || purpose.len() > 128 || keys.contains_key(&purpose) {
                        return Err(Error::Input);
                    }
                    let mut key = Zeroizing::new([0; 32]);
                    hk.expand(purpose.as_bytes(), key.as_mut())
                        .map_err(|_| Error::Invalid)?;
                    keys.insert(purpose, key);
                }
                let handle = Uuid::new_v4();
                self.0.insert(handle, keys);
                Ok(json!(handle))
            }
            Operation::Release { handle } => {
                self.0.remove(&handle);
                Ok(Value::Null)
            }
            Operation::Authenticate {
                key,
                text,
                expected,
            } => {
                let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(self.get(&key)?)
                    .map_err(|_| Error::Invalid)?;
                mac.update(text.as_bytes());
                if let Some(tag) = expected {
                    mac.verify_slice(&decode(&tag)?)
                        .map_err(|_| Error::Invalid)?;
                    Ok(Value::Null)
                } else {
                    Ok(json!(STANDARD.encode(mac.finalize().into_bytes())))
                }
            }
            Operation::Seal { key, items } => Ok(json!(
                items
                    .into_iter()
                    .map(|item| self.seal(&key, item))
                    .collect::<Result<Vec<_>>>()?
            )),
            Operation::Open {
                items,
                inspect_json_strings,
            } => {
                let mut out = Vec::with_capacity(items.len());
                for item in items {
                    let raw = self.decrypt(&item)?;
                    if inspect_json_strings {
                        let string = Zeroizing::new(
                            serde_json::from_slice::<Option<String>>(&raw)
                                .map_err(|_| Error::Invalid)?,
                        );
                        out.push(json!(string.as_deref().map(|s| if s.is_empty() {
                            "empty"
                        } else if s.trim().is_empty() {
                            "blank"
                        } else {
                            "text"
                        })));
                    } else {
                        out.push(json!(
                            std::str::from_utf8(&raw).map_err(|_| Error::Invalid)?
                        ));
                    }
                }
                Ok(Value::Array(out))
            }
        }
    }
}
