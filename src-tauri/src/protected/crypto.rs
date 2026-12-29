use super::{
    Error, Result,
    model::{Content, Node},
    profile,
};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{Engine, engine::general_purpose::STANDARD};
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305,
    aead::{Aead, Payload},
};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::Sha256;
use uuid::Uuid;
use zeroize::{ZeroizeOnDrop, Zeroizing};

#[derive(ZeroizeOnDrop)]
pub struct Keys {
    verification: [u8; 32],
    data: [u8; 32],
    integrity: [u8; 32],
}

pub fn random<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|_| Error::Random)?;
    Ok(bytes)
}

pub fn encode<T: Serialize>(value: &T) -> Result<Zeroizing<Vec<u8>>> {
    serde_json::to_vec(value)
        .map(Zeroizing::new)
        .map_err(|_| Error::Invalid)
}

pub fn decode<T: DeserializeOwned>(bytes: &[u8]) -> Result<T> {
    serde_json::from_slice(bytes).map_err(|_| Error::Invalid)
}

pub fn seal(key: &[u8; 32], aad: &[u8], bytes: &[u8]) -> Result<String> {
    let nonce = random::<24>()?;
    let encrypted = XChaCha20Poly1305::new(key.into())
        .encrypt((&nonce).into(), Payload { msg: bytes, aad })
        .map_err(|_| Error::Invalid)?;
    Ok(format!(
        "1:{}:{}",
        STANDARD.encode(nonce),
        STANDARD.encode(encrypted)
    ))
}

fn bytes(value: &str) -> Result<Vec<u8>> {
    STANDARD.decode(value).map_err(|_| Error::Invalid)
}

pub fn unseal(key: &[u8; 32], aad: &[u8], value: &str) -> Result<Zeroizing<Vec<u8>>> {
    let (nonce, body) = value
        .strip_prefix("1:")
        .and_then(|s| s.split_once(':'))
        .ok_or(Error::Invalid)?;
    let nonce: [u8; 24] = bytes(nonce)?.try_into().map_err(|_| Error::Invalid)?;
    XChaCha20Poly1305::new(key.into())
        .decrypt(
            (&nonce).into(),
            Payload {
                msg: &bytes(body)?,
                aad,
            },
        )
        .map(Zeroizing::new)
        .map_err(|_| Error::Invalid)
}

#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Header {
    pub name: String,
    pub icon: String,
    pub color: String,
}

#[derive(Serialize)]
struct AuthenticatedHeader<'a> {
    name: &'a str,
    icon: &'a str,
    color: &'a str,
    privacy: &'a str,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Kdf {
    algorithm: String,
    salt: String,
    memory_ki_b: u32,
    iterations: u32,
    parallelism: u32,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Crypto {
    version: u32,
    kdf: Kdf,
    cipher: String,
    verification: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Hint {
    key_version: u32,
    value: String,
}

const HINT_KEY: &[u8; 32] = b"JuJu public hint obfuscation v01";

impl Hint {
    pub fn new(id: Uuid, text: &str) -> Result<Option<Self>> {
        if text.is_empty() {
            return Ok(None);
        }
        Ok(Some(Self {
            key_version: 1,
            value: seal(HINT_KEY, id.as_bytes(), text.as_bytes())?,
        }))
    }
    pub fn read(&self, id: Uuid) -> Result<String> {
        if self.key_version != 1 {
            return Err(Error::Invalid);
        }
        let raw = unseal(HINT_KEY, id.as_bytes(), &self.value)?;
        String::from_utf8(raw.to_vec()).map_err(|_| Error::Invalid)
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Record {
    #[serde(default)]
    id: Uuid,
    parent: Option<Uuid>,
    kind: String,
    created: String,
    updated: String,
    fields: Vec<Block>,
    properties: String,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Block {
    id: Uuid,
    body: String,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Structure {
    created: String,
    updated: String,
    records: Vec<Record>,
}
const VERSION: u32 = 5;
#[derive(Clone)]
pub struct File {
    format: String,
    version: u32,
    pub id: Uuid,
    name: String,
    icon: String,
    color: String,
    privacy: String,
    pub revision: u64,
    crypto: Crypto,
    pub hint: Option<Hint>,
    payload: String,
    public_values: Vec<String>,
    pub public_description: Option<String>,
    integrity: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    version: u32,
    id: Uuid,
    name: String,
    icon: String,
    color: String,
    revision: u64,
    payload: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    public_values: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hint: Option<serde_json::Value>,
}

const NONCE: usize = 24;
const TAG: usize = 16;
const SALT: usize = 32;
const MAC: usize = 32;

fn pack(value: &str) -> Result<Vec<u8>> {
    let (nonce, ciphertext) = value
        .strip_prefix("1:")
        .and_then(|v| v.split_once(':'))
        .ok_or(Error::Invalid)?;
    let mut data = bytes(nonce)?;
    if data.len() != NONCE {
        return Err(Error::Invalid);
    }
    data.extend(bytes(ciphertext)?);
    Ok(data)
}

fn unpack(data: &[u8]) -> Result<String> {
    if data.len() < NONCE + TAG {
        return Err(Error::Invalid);
    }
    Ok(format!(
        "1:{}:{}",
        STANDARD.encode(&data[..NONCE]),
        STANDARD.encode(&data[NONCE..])
    ))
}

impl Envelope {
    fn open(self) -> Result<File> {
        if self.version != VERSION {
            return Err(Error::Invalid);
        }
        let data = bytes(&self.payload)?;
        let verification_len = NONCE + TAG + profile().verification.len();
        if data.len() < verification_len + NONCE + TAG + SALT + MAC {
            return Err(Error::Invalid);
        }
        let (sealed, tail) = data.split_at(data.len() - SALT - MAC);
        let (salt, mac) = tail.split_at(SALT);
        let (verification, payload) = sealed.split_at(verification_len);
        let mut file = File::new(
            self.id,
            Header {
                name: self.name,
                icon: self.icon,
                color: self.color,
            },
            "",
        )?;
        file.version = self.version;
        file.public_values = self.public_values;
        file.public_description = self.description;
        file.revision = self.revision;
        file.crypto.kdf.salt = STANDARD.encode(salt);
        file.crypto.verification = unpack(verification)?;
        file.payload = unpack(payload)?;
        file.integrity = STANDARD.encode(mac);
        file.hint = self.hint.map(|v| Hint {
            key_version: 1,
            value: v
                .as_str()
                .and_then(|v| bytes(v).ok())
                .and_then(|v| unpack(&v).ok())
                .unwrap_or_default(),
        });
        Ok(file)
    }
}

impl File {
    pub fn parse(raw: &[u8]) -> Result<Self> {
        let raw = raw.strip_prefix(b"\xef\xbb\xbf").unwrap_or(raw);
        decode::<Envelope>(raw)?.open()
    }
    pub fn header(&self) -> Header {
        Header {
            name: self.name.clone(),
            icon: self.icon.clone(),
            color: self.color.clone(),
        }
    }
    pub fn set_header(&mut self, header: Header) -> Result<()> {
        if header.name.trim().is_empty()
            || header.name.len() > 512
            || header.icon.len() > 64
            || header.color.len() > 32
        {
            return Err(Error::Input);
        }
        self.name = header.name;
        self.icon = header.icon;
        self.color = header.color;
        Ok(())
    }
    pub fn new(id: Uuid, header: Header, hint: &str) -> Result<Self> {
        let mut file = Self {
            format: profile().format.clone(),
            version: VERSION,
            id,
            name: String::new(),
            icon: String::new(),
            color: String::new(),
            privacy: "private".into(),
            revision: 0,
            crypto: Crypto {
                version: 1,
                kdf: Kdf {
                    algorithm: "argon2id".into(),
                    memory_ki_b: 65536,
                    iterations: 3,
                    parallelism: 1,
                    salt: String::new(),
                },
                cipher: "xchacha20-poly1305".into(),
                verification: String::new(),
            },
            hint: Hint::new(id, hint)?,
            payload: String::new(),
            public_values: Vec::new(),
            public_description: None,
            integrity: String::new(),
        };
        file.set_header(header)?;
        Ok(file)
    }
    fn derive(&self, password: &str) -> Result<Keys> {
        let k = &self.crypto.kdf;
        let params = Params::new(k.memory_ki_b, k.iterations, k.parallelism, Some(32))
            .map_err(|_| Error::Invalid)?;
        let mut root = Zeroizing::new([0; 32]);
        Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
            .hash_password_into(password.as_bytes(), &bytes(&k.salt)?, root.as_mut())
            .map_err(|_| Error::Invalid)?;
        let hk = Hkdf::<Sha256>::new(Some(self.id.as_bytes()), root.as_ref());
        let expand = |purpose: &[u8]| -> Result<[u8; 32]> {
            let mut key = [0; 32];
            hk.expand(purpose, &mut key).map_err(|_| Error::Invalid)?;
            Ok(key)
        };
        Ok(Keys {
            verification: expand(b"verification-v1")?,
            data: expand(b"data-v1")?,
            integrity: expand(b"integrity-v1")?,
        })
    }
    pub fn reset(&mut self, password: &str) -> Result<Keys> {
        if password.is_empty() {
            return Err(Error::Input);
        }
        self.crypto.kdf.salt = STANDARD.encode(random::<32>()?);
        self.derive(password)
    }
    fn mac(&self, keys: &Keys) -> Result<Hmac<Sha256>> {
        let mut mac =
            <Hmac<Sha256> as Mac>::new_from_slice(&keys.integrity).map_err(|_| Error::Invalid)?;
        mac.update(&encode(&(
            &self.format,
            self.version,
            self.id,
            AuthenticatedHeader {
                name: &self.name,
                icon: &self.icon,
                color: &self.color,
                privacy: &self.privacy,
            },
            self.revision,
            &self.crypto,
            &self.payload,
        ))?);
        mac.update(&encode(&self.public_values)?);
        mac.update(&encode(&self.public_description)?);
        Ok(mac)
    }
    pub fn unlock(&self, password: &str) -> Result<Keys> {
        let keys = self.derive(password)?;
        let value = unseal(
            &keys.verification,
            self.id.as_bytes(),
            &self.crypto.verification,
        )
        .map_err(|_| Error::Password)?;
        if *value != profile().verification.as_bytes() {
            return Err(Error::Password);
        }
        self.verify(&keys)?;
        Ok(keys)
    }
    pub fn verify(&self, keys: &Keys) -> Result<()> {
        self.mac(keys)?
            .verify_slice(&bytes(&self.integrity)?)
            .map_err(|_| Error::Invalid)
    }
    pub fn write(&mut self, keys: &Keys, data: &Content) -> Result<Vec<u8>> {
        data.validate()?;
        self.public_values.clear();
        self.public_description = (!data.description.is_empty()).then(|| data.description.clone());
        self.crypto.verification = seal(
            &keys.verification,
            self.id.as_bytes(),
            profile().verification.as_bytes(),
        )?;
        self.revision = self.revision.checked_add(1).ok_or(Error::Invalid)?;
        let mut records = Vec::new();
        for n in &data.nodes {
            let mut fields = Vec::new();
            for field in &n.fields {
                let aad = encode(&(self.version, self.id, n.parent, n.id, &n.kind, field.id))?;
                let mut stored = field.clone();
                if stored.plaintext {
                    self.public_values
                        .push(stored.value.take().ok_or(Error::Invalid)?);
                }
                fields.push(Block {
                    id: field.id,
                    body: seal(&keys.data, &aad, &encode(&stored)?)?,
                });
            }
            records.push(Record {
                id: n.id,
                parent: n.parent,
                kind: n.kind.clone(),
                created: n.created.clone(),
                updated: n.updated.clone(),
                fields,
                properties: seal(&keys.data, n.id.as_bytes(), &encode(&n.props)?)?,
            });
        }
        let structure = Structure {
            created: data.created.clone(),
            updated: data.updated.clone(),
            records,
        };
        let ciphertext = seal(
            &keys.data,
            &encode(&(self.id, self.revision))?,
            &encode(&structure)?,
        )?;
        let mut packed = pack(&self.crypto.verification)?;
        packed.extend(pack(&ciphertext)?);
        packed.extend(bytes(&self.crypto.kdf.salt)?);
        self.payload = ciphertext;
        self.integrity = STANDARD.encode(self.mac(keys)?.finalize().into_bytes());
        packed.extend(bytes(&self.integrity)?);
        let hint = if let Some(hint) = &mut self.hint {
            let value = if let Ok(text) = hint.read(self.id) {
                hint.value = seal(HINT_KEY, self.id.as_bytes(), text.as_bytes())?;
                STANDARD.encode(pack(&hint.value)?)
            } else {
                String::new()
            };
            Some(serde_json::Value::String(value))
        } else {
            None
        };
        serde_json::to_vec(&Envelope {
            version: self.version,
            id: self.id,
            name: self.name.clone(),
            icon: self.icon.clone(),
            color: self.color.clone(),
            revision: self.revision,
            payload: STANDARD.encode(packed),
            public_values: self.public_values.clone(),
            description: self.public_description.clone(),
            hint,
        })
        .map_err(|_| Error::Invalid)
    }
    pub fn read(&self, keys: &Keys) -> Result<Content> {
        let (data, repaired) = self.read_for_open(keys)?;
        if repaired {
            return Err(Error::Invalid);
        }
        Ok(data)
    }
    pub fn read_for_open(&self, keys: &Keys) -> Result<(Content, bool)> {
        self.verify(keys)?;
        let body: Structure = decode(&unseal(
            &keys.data,
            &encode(&(self.id, self.revision))?,
            &self.payload,
        )?)?;
        let mut data = Content {
            created: body.created,
            updated: body.updated,
            description: self.public_description.clone().unwrap_or_default(),
            nodes: Vec::new(),
        };
        let mut public_values = self.public_values.iter();
        for r in body.records {
            let props = decode(&unseal(&keys.data, r.id.as_bytes(), &r.properties)?)?;
            let mut node = Node {
                id: r.id,
                parent: r.parent,
                kind: r.kind,
                created: r.created,
                updated: r.updated,
                props,
                fields: vec![],
            };
            for block in r.fields {
                let aad = encode(&(
                    self.version,
                    self.id,
                    node.parent,
                    node.id,
                    &node.kind,
                    block.id,
                ))?;
                let mut field: super::model::Field =
                    decode(&unseal(&keys.data, &aad, &block.body)?)?;
                if field.id != block.id {
                    return Err(Error::Invalid);
                }
                if field.plaintext {
                    field.value = Some(public_values.next().ok_or(Error::Invalid)?.clone());
                }
                node.fields.push(field)
            }
            data.nodes.push(node);
        }
        if public_values.next().is_some() {
            return Err(Error::Invalid);
        }
        // 先用原始标识完成全部认证，再补齐 UUID，避免更改字段认证上下文。
        let mut repaired = false;
        let mut service_id = None;
        for node in &mut data.nodes {
            if node.id.is_nil() {
                node.id = Uuid::new_v4();
                repaired = true;
                if node.kind == "service" && service_id.replace(node.id).is_some() {
                    return Err(Error::Invalid);
                }
            }
        }
        if let Some(id) = service_id {
            for node in &mut data.nodes {
                if node.parent == Some(Uuid::nil()) {
                    node.parent = Some(id);
                }
            }
        }
        data.validate()?;
        Ok((data, repaired))
    }
}

#[test]
fn missing_record_ids_are_repaired_once_after_authentication() {
    use serde_json::json;
    let mut file = File::new(
        Uuid::new_v4(),
        Header {
            name: "样本".into(),
            icon: "书".into(),
            color: "#168578".into(),
        },
        "",
    )
    .unwrap();
    let keys = file.reset("fixture").unwrap();
    let nil = Uuid::nil();
    let record = |kind: &str, parent: Option<Uuid>, props: serde_json::Value| {
        json!({"kind":kind,"parent":parent,"created":"","updated":"","fields":[],
            "properties":seal(&keys.data,nil.as_bytes(),&encode(&props).unwrap()).unwrap()})
    };
    let body = json!({"created":"","updated":"","records":[
        record("service",None,json!({"type":"网站","name":"同名","description":""})),
        record("account",Some(nil),json!({"status":"正常"})),
        record("account",Some(nil),json!({"status":"正常"}))
    ]});
    file.payload = seal(
        &keys.data,
        &encode(&(file.id, file.revision)).unwrap(),
        &encode(&body).unwrap(),
    )
    .unwrap();
    file.integrity = STANDARD.encode(file.mac(&keys).unwrap().finalize().into_bytes());
    let (data, repaired) = file.read_for_open(&keys).unwrap();
    assert!(repaired);
    assert_ne!(data.nodes[1].id, data.nodes[2].id);
    for account in &data.nodes[1..] {
        assert_eq!(account.parent, Some(data.nodes[0].id));
    }
    let raw = file.write(&keys, &data).unwrap();
    let reopened = File::parse(&raw).unwrap();
    assert!(reopened.read(&keys).unwrap() == data);
}
