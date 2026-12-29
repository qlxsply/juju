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
    let field = |id: Uuid, label: &str, value: Option<&str>, reference: Option<Uuid>| {
        json!({
            "id":id,"label":label,"role":label,"kind":"单行","value":value,"reference":reference,
            "hidden":false,"reauth":false,"searchable":true,"defaultLogin":false,"defaultPassword":false
        })
    };
    serde_json::from_value(json!({
        "created":"now","updated":"now","description":"","nodes":[
            {"id":first,"parent":null,"kind":"service","created":"","updated":"","props":{"type":"自定义","name":"测试平台","description":"测试说明"},"fields":[]},
            {"id":second,"parent":first,"kind":"account","created":"","updated":"","props":{"status":"停用"},
                "fields":[field(source,"私钥",Some("  000\n中文  "),None),field(Uuid::new_v4(),"引用",None,Some(source)),field(Uuid::new_v4(),"空格",Some("   "),None),field(Uuid::new_v4(),"端口",Some("0"),None)]}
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
    for hidden in ["测试说明", "中文", "样例提示", "私钥", "描述", "虚构密码"] {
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
fn public_description_is_authenticated() {
    let (mut parsed, keys) = create();
    let mut data = sample();
    data.description = "公开说明".into();
    data.nodes[1].fields[3].role = "custom".into();
    data.nodes[1].fields[3].plaintext = true;
    let raw = parsed.write(&keys, &data).unwrap();
    let opened = File::parse(&raw).unwrap();
    assert_eq!(opened.public_description.as_deref(), Some("公开说明"));
    assert!(opened.read(&keys).unwrap() == data);
    let tampered = std::str::from_utf8(&raw)
        .unwrap()
        .replace("公开说明", "修改");
    assert!(
        File::parse(tampered.as_bytes())
            .unwrap()
            .read(&keys)
            .is_err()
    );
}

#[test]
fn explicit_public_values_are_authenticated_and_reversible() {
    let (mut file, keys) = create();
    let mut data = sample();
    data.nodes[1].fields[3].plaintext = true;
    assert!(data.validate().is_err());
    data.nodes[1].fields[3].role = "custom".into();
    data.nodes[1].fields[3].value = Some("visible-test".into());
    let raw = file.write(&keys, &data).unwrap();
    let text = std::str::from_utf8(&raw).unwrap();
    assert!(text.contains("visible-test") && !text.contains("中文"));
    let mut parsed = File::parse(&raw).unwrap();
    assert!(parsed.read(&keys).unwrap() == data);
    let modified = text.replace("visible-test", "changed");
    assert!(
        File::parse(modified.as_bytes())
            .unwrap()
            .read(&keys)
            .is_err()
    );
    data.nodes[1].fields[3].plaintext = false;
    let private = parsed.write(&keys, &data).unwrap();
    assert!(
        !std::str::from_utf8(&private)
            .unwrap()
            .contains("visible-test")
    );
    assert!(File::parse(&private).unwrap().read(&keys).unwrap() == data);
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
fn direct_copy_keeps_account_scope_and_entry_order() {
    let mut data = sample();
    let mut scope = Selection {
        whole: false,
        root: Some(data.nodes[1].id),
        field: None,
    };
    assert!(data.copy(&scope, None).unwrap().reauth);
    data.nodes[1].fields.drain(..2);
    data.nodes[1].fields[0].value = Some("第一行\n第二行".into());
    data.nodes[1].fields[1].value = Some(String::new());
    let mut other = data.nodes[1].clone();
    other.id = Uuid::new_v4();
    other.fields.clear();
    other.props = model::Properties::Account {
        status: "正常".into(),
    };
    data.nodes.push(other);
    let mut text = String::new();
    let summary = data.copy(&scope, Some(&mut text)).unwrap();
    assert!(!summary.confirm && !summary.reauth);
    assert_eq!(text, "状态：停用\n空格：第一行\\n第二行\n端口：");
    text.clear();
    scope.root = Some(data.nodes[0].id);
    let summary = data.copy(&scope, Some(&mut text)).unwrap();
    assert!(!summary.confirm && !summary.reauth);
    assert_eq!(
        text,
        "条目：测试平台\n类型：自定义\n说明：测试说明\n\n状态：停用\n空格：第一行\\n第二行\n端口：\n\n状态：正常"
    );
    scope.field = Some(data.nodes[1].fields[0].id);
    assert!(data.copy(&scope, None).is_err());
}

#[test]
fn selection_and_protected_reference() {
    let mut data = sample();
    let id = data.nodes[1].fields[1].id;
    assert!(data.reveal(id, false).is_err());
    assert!(data.search("中文").unwrap().is_empty());
    assert!(!data.projection().unwrap().to_string().contains("中文"));
    let mut selection = Selection {
        whole: false,
        root: None,
        field: Some(id),
    };
    let mut text = String::new();
    let summary = data.copy(&selection, Some(&mut text)).unwrap();
    assert!(summary.reauth && summary.confirm);
    assert_eq!(summary.fields, 1);
    assert_eq!(text, "  000\n中文  ");
    selection.field = None;
    selection.whole = true;
    text.clear();
    let summary = data.copy(&selection, Some(&mut text)).unwrap();
    assert!(!summary.confirm && !summary.reauth);
    assert_eq!(summary.fields, 4);
    assert!(text.contains("中文") && text.contains("端口：0"));
    assert!(data.nodes.iter().all(|n| !text.contains(&n.id.to_string())));
    data.nodes[1].fields[0].reference = Some(id);
    data.nodes[1].fields[0].value = None;
    assert!(data.validate().is_err())
}
#[test]
fn account_title_follows_first_field_and_rejects_blank_edits() {
    let saved = sample();
    let mut edited = saved.clone();
    edited.nodes[1].fields.swap(0, 2);
    assert_eq!(edited.merge(&saved, &saved), Err(Error::Input));
    edited.nodes[1].fields[0].value = Some("0".into());
    edited.merge(&saved, &saved).unwrap();
    edited.nodes[1].fields.clear();
    assert_eq!(edited.merge(&saved, &saved), Err(Error::Input));
}

#[test]
fn card_visibility_is_independent_of_file_encryption() {
    let mut data = sample();
    let f = &mut data.nodes[1].fields[3];
    f.role = "登录密码".into();
    f.label = "密码".into();
    f.hidden = true;
    assert!(data.projection().unwrap()["nodes"][1]["fields"][3]["value"].is_null());
    let mut next = data.clone();
    let f = &mut next.nodes[1].fields[3];
    f.hidden = false;
    f.value = None;
    f.retain = Some(f.id);
    next.merge(&data, &data).unwrap();
    let view = next.projection().unwrap();
    assert_eq!(view["nodes"][1]["fields"][3]["display"], "0");
    assert_eq!(view["nodes"][1]["fields"][0]["hidden"], true);
    next.nodes[1].fields[3].plaintext = true;
    assert!(next.validate().is_err());
    let f = &mut next.nodes[1].fields[3];
    f.label = "备注".into();
    f.role = "custom".into();
    f.hidden = true;
    next.validate().unwrap();
    assert!(next.projection().unwrap()["nodes"][1]["fields"][3]["value"].is_null());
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
fn book_order_persists_and_rejects_stale_or_duplicate_ids() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../scripts/local")
        .join(Uuid::new_v4().to_string());
    std::fs::create_dir_all(&dir).unwrap();
    let mut ids = [Uuid::new_v4(), Uuid::new_v4()];
    ids.sort();
    for id in ids {
        std::fs::write(path(&dir, id), b"fixture").unwrap();
    }
    let next = [ids[1], ids[0]];
    reorder(&dir, &ids, &next).unwrap();
    assert_eq!(list(&dir).unwrap()[0]["id"], json!(next[0]));
    assert!(matches!(reorder(&dir, &ids, &next), Err(Error::Conflict)));
    assert!(matches!(
        reorder(&dir, &next, &[ids[1]; 2]),
        Err(Error::Input)
    ));
    for id in ids {
        assert_eq!(read(&path(&dir, id)).unwrap(), b"fixture");
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn service_and_account_properties_are_separate() {
    use model::Properties;
    let saved = sample();
    let mut data = saved.clone();
    let mut new_account = data.nodes[1].clone();
    new_account.id = Uuid::new_v4();
    new_account.fields.truncate(1);
    new_account.fields[0].id = Uuid::new_v4();
    data.nodes.push(new_account);
    assert!(data.merge(&saved, &saved).is_err());
    data.nodes[2].props = Properties::Account {
        status: "正常".into(),
    };
    data.merge(&saved, &saved).unwrap();
    let (mut file, keys) = create();
    let raw = file.write(&keys, &data).unwrap();
    assert!(File::parse(&raw).unwrap().read(&keys).unwrap() == data);
    let mut text = String::new();
    let selection = Selection {
        whole: false,
        root: Some(data.nodes[0].id),
        field: None,
    };
    let summary = data.copy(&selection, Some(&mut text)).unwrap();
    assert_eq!(summary.accounts, 2);
    assert!(text.contains("说明：测试说明") && text.contains("\n\n状态：正常"));
    let fields = std::mem::take(&mut data.nodes[1].fields);
    data.nodes[0].fields = fields;
    assert!(data.validate().is_err());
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
