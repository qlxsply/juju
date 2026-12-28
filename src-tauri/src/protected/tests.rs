use super::*;

#[test]
fn tool_policy_uses_registered_settings_and_checks_enabled() {
    let mut config = json!({"toolEnabled":true,"lockOnBlur":false,"lockOnMinimize":false,"ttl":20});
    let (policy, ttl) = Policy::parse_settings(config.clone()).unwrap();
    assert!(!policy.lock_on_blur && !policy.lock_on_minimize);
    assert_eq!(ttl, 20);
    config["ttl"] = json!(21);
    assert!(Policy::parse_settings(config.clone()).is_err());
    config["toolEnabled"] = json!(false);
    assert!(matches!(Policy::parse_settings(config), Err(Error::Denied)));
}

fn sample() -> Content {
    let first = Uuid::new_v4();
    let second = Uuid::new_v4();
    let source = Uuid::new_v4();
    let props = json!({"favorite":false,"pinned":false,"primary":false,"status":"停用","tags":"","passwordUpdated":""});
    let field = |id: Uuid, label: &str, value: Option<&str>, reference: Option<Uuid>| {
        json!({
            "id":id,"label":label,"role":label,"kind":"单行","value":value,"reference":reference,
            "hidden":false,"reauth":false,"searchable":true,"defaultLogin":false,"defaultPassword":false
        })
    };
    serde_json::from_value(json!({
        "created":"now","updated":"now","description":"描述","nodes":[
            {"id":first,"parent":null,"kind":"service","title":"测试平台","template":"","created":"","updated":"","props":props,
                "fields":[field(Uuid::new_v4(),"端口",Some("0"),None)]},
            {"id":second,"parent":first,"kind":"account","title":"测试用途","template":"自定义","created":"","updated":"","props":props,
                "fields":[field(source,"私钥",Some("  000\n中文  "),None),field(Uuid::new_v4(),"引用",None,Some(source)),field(Uuid::new_v4(),"空格",Some("   "),None)]}
        ]
    })).unwrap()
}
fn create() -> (File, Keys) {
    let mut file = File::new(
        Uuid::new_v4(),
        Header {
            name: "公开".into(),
            icon: "书".into(),
            color: "#000000".into(),
        },
        "样例提示",
    )
    .unwrap();
    let keys = file.reset("  这是虚构密码  001  ").unwrap();
    (file, keys)
}

#[test]
fn privacy_and_repeated_writes() {
    let data = sample();
    let (mut file, keys) = create();
    let raw = file.write(&keys, &data).unwrap();
    let text = std::str::from_utf8(&raw).unwrap();
    for marker in [
        "测试平台",
        "argon2",
        "chacha",
        "\"kdf\"",
        "\"cipher\"",
        "\"salt\"",
        "\"privacy\"",
        "\"1:",
        "juju-vault",
    ] {
        assert!(!text.contains(marker));
    }
    for hidden in ["测试用途", "中文", "样例提示", "私钥", "描述", "虚构密码"] {
        assert!(!text.contains(hidden))
    }
    let parsed = File::parse(&[b"\xef\xbb\xbf".as_slice(), &raw].concat()).unwrap();
    assert!(parsed.read(&keys).unwrap() == data);
    let second = file.write(&keys, &data).unwrap();
    assert_ne!(
        crypto::decode::<Value>(&raw).unwrap()["payload"],
        crypto::decode::<Value>(&second).unwrap()["payload"]
    );
    assert!(file.read(&keys).unwrap() == data);
}
#[test]
fn short_password_round_trip() {
    let (mut file, _) = create();
    assert!(password_pair("1", "1").is_ok());
    assert!(password_pair("1", "2").is_err());
    assert!(password_pair("", "").is_err());
    let keys = file.reset("1").unwrap();
    let data = sample();
    let raw = file.write(&keys, &data).unwrap();
    let parsed = File::parse(&raw).unwrap();
    assert!(parsed.read(&parsed.unlock("1").unwrap()).unwrap() == data);
    assert!(parsed.unlock("2").is_err());
}
#[test]
fn verification_and_independent_hint() {
    let (mut file, keys) = create();
    let raw = file.write(&keys, &sample()).unwrap();
    assert!(matches!(
        file.unlock("这是虚构密码  001"),
        Err(Error::Password)
    ));
    let mut json: Value = crypto::decode(&raw).unwrap();
    json["hint"] = json!("invalid");
    let parsed = File::parse(&serde_json::to_vec(&json).unwrap()).unwrap();
    assert!(parsed.hint.as_ref().unwrap().read(parsed.id).is_err());
    assert!(parsed.unlock("  这是虚构密码  001  ").is_ok());
    json["name"] = json!("修改后的公开标题");
    let parsed = File::parse(&serde_json::to_vec(&json).unwrap()).unwrap();
    assert!(matches!(parsed.verify(&keys), Err(Error::Invalid)));
    json["crypto"]["kdf"]["memoryKiB"] = json!(0);
    assert!(File::parse(&serde_json::to_vec(&json).unwrap()).is_err());
    assert!(
        File::parse(
            std::str::from_utf8(&raw)
                .unwrap()
                .replacen('{', "{\"version\":1,", 1)
                .as_bytes()
        )
        .is_err()
    );
}
#[test]
fn rekey_and_independent_copies() {
    let (mut file, old) = create();
    let (mut other, other_keys) = create();
    let data = sample();
    let raw = file.write(&old, &data).unwrap();
    let another = other.write(&other_keys, &data).unwrap();
    assert!(File::parse(&another).unwrap().read(&old).is_err());
    let new = file.reset("  second password  ").unwrap();
    file.write(&new, &data).unwrap();
    assert!(matches!(
        file.unlock("  这是虚构密码  001  "),
        Err(Error::Password)
    ));
    assert!(
        file.read(&file.unlock("  second password  ").unwrap())
            .unwrap()
            == data
    );
    assert!(File::parse(&raw).unwrap().read(&old).unwrap() == data)
}
#[test]
fn selection_and_protected_reference() {
    let mut data = sample();
    let id = data.nodes[1].fields[1].id;
    assert!(data.reveal(id, false).is_err());
    assert!(data.search("中文").unwrap().is_empty());
    assert!(!data.projection().unwrap().to_string().contains("中文"));
    let mut selection = Selection {
        root: None,
        field: Some(id),
        exclude_high_risk: false,
        include_nodes: None,
        include_fields: None,
    };
    let mut text = String::new();
    let summary = data.copy(&selection, Some(&mut text)).unwrap();
    assert!(summary.reauth && summary.confirm);
    assert_eq!(summary.fields, 1);
    assert_eq!(text, "  000\n中文  ");
    selection.field = None;
    selection.exclude_high_risk = true;
    text.clear();
    let summary = data.copy(&selection, Some(&mut text)).unwrap();
    assert!(summary.reauth && summary.confirm);
    assert_eq!(summary.fields, 2);
    assert!(text.contains("端口：0") && !text.contains("中文"));
    selection.include_fields = Some(vec![data.nodes[0].fields[0].id]);
    let summary = data.copy(&selection, None).unwrap();
    assert_eq!(
        (summary.services, summary.accounts, summary.fields),
        (1, 0, 1)
    );
    data.nodes[1].fields[0].reference = Some(id);
    data.nodes[1].fields[0].value = None;
    assert!(data.validate().is_err())
}
#[test]
fn no_downgrade_through_retained_value() {
    let original = sample();
    let mut edited = original.clone();
    let f = &mut edited.nodes[1].fields[0];
    f.value = None;
    f.retain = Some(f.id);
    f.role = "普通".into();
    f.label = "普通".into();
    assert!(matches!(
        edited.merge(&original, &original),
        Err(Error::Denied)
    ));
}
#[test]
fn verified_commit_keeps_original_on_error() {
    let base = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../scripts/local")
        .join(Uuid::new_v4().to_string());
    std::fs::create_dir_all(&base).unwrap();
    let path = base.join("fixture.json");
    let (mut file, keys) = create();
    let raw = file.write(&keys, &sample()).unwrap();
    commit(&path, None, &raw, |f| f.verify(&keys), || true).unwrap();
    let next = file.write(&keys, &sample()).unwrap();
    assert!(commit(&path, None, &next, |_| Ok(()), || true).is_err());
    assert!(commit(&path, Some(&raw), &next, |_| Err(Error::Invalid), || true).is_err());
    assert!(commit(&path, Some(&raw), &next, |_| Ok(()), || false).is_err());
    assert_eq!(read(&path).unwrap(), raw);
    assert_eq!(std::fs::read_dir(&base).unwrap().count(), 1);
    std::fs::remove_dir_all(base).unwrap();
}
