use super::*;
#[test]
fn tool_policy_uses_registered_settings_and_checks_enabled() {
    assert!(owner("builtin:vault:main"));
    assert!(!owner("builtin:vault:main:1"));
    assert!(!owner("builtin:json:main"));
    assert!(reserved("vault"));
    assert!(!reserved("json"));
    let mut config = json!({"toolEnabled":true,"lockOnBlur":false,"lockOnMinimize":false,"ttl":20});
    let (policy, ttl) = registration::parse_settings(config.clone()).unwrap();
    assert!(!policy.lock_on_blur && !policy.lock_on_minimize);
    assert_eq!(ttl, 20);
    for seconds in [5, 10, 15, 20] {
        config["ttl"] = json!(seconds);
        assert_eq!(
            registration::parse_settings(config.clone()).unwrap().1,
            seconds
        );
    }
    for seconds in [0, 6, 21] {
        config["ttl"] = json!(seconds);
        assert!(registration::parse_settings(config.clone()).is_err());
    }
    config["toolEnabled"] = json!(false);
    assert!(matches!(
        registration::parse_settings(config),
        Err(Error::Denied)
    ));
}
#[test]
fn conditional_commit_preserves_original() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../scripts/local")
        .join(Uuid::new_v4().to_string());
    std::fs::create_dir_all(&dir).unwrap();
    assert!(files::path(&dir, "../outside").is_err());
    let path = files::path(&dir, "fixture.json").unwrap();
    let rev = files::commit(&path, None, b"first", || true).unwrap();
    assert_eq!(
        files::commit(&path, None, b"stale", || true),
        Err(Error::Conflict)
    );
    assert!(files::commit(&path, Some(&rev), b"cancelled", || false).is_err());
    assert!(files::remove(&path, Some("wrong"), || true).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), b"first");
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
    files::remove(&path, Some(&rev), || true).unwrap();
    std::fs::remove_dir(dir).unwrap();
}
#[test]
fn scoped_keys_and_authenticated_batch() {
    let op = |v| serde_json::from_value(v).unwrap();
    let mut keys = crypto::Keyring::default();
    let handle=keys.run(op(json!({"algorithm":"argon2id-hkdf-sha256","password":"fixture","salt":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=","context":"AQ==","memoryKib":65536,"iterations":3,"lanes":1,"purposes":["a","b"]}))).unwrap();
    let key = json!({"handle":handle,"purpose":"a"});
    let batch=keys.run(op(json!({"algorithm":"xchacha20-poly1305/seal","key":key,"items":[{"aad":"AQ==","source":"\"test\""}]}))).unwrap();
    let mut request = json!({"algorithm":"xchacha20-poly1305/open","items":[{"key":key,"aad":"AQ==","cipher":batch[0]}],"inspectJsonStrings":true});
    assert_eq!(keys.run(op(request.clone())).unwrap(), json!(["text"]));
    let parts = serde_json::from_value(json!(["line\n\n", request["items"][0], "\\n"])).unwrap();
    assert_eq!(*keys.join(parts).unwrap(), "line\n\ntest\\n");
    let next = keys
        .run(op(json!({
            "algorithm":"xchacha20-poly1305/seal",
            "key":{"handle":handle,"purpose":"b"},
            "items":[{"aad":"Ag==","source":request["items"][0]}]
        })))
        .unwrap();
    let parts = serde_json::from_value(json!([{
        "key":{"handle":handle,"purpose":"b"},"aad":"Ag==","cipher":next[0]
    }]))
    .unwrap();
    assert_eq!(*keys.join(parts).unwrap(), "test");
    assert_eq!(
        crypto::Keyring::default().run(op(request.clone())),
        Err(Error::Denied)
    );
    request["items"][0]["aad"] = json!("Ag==");
    assert_eq!(keys.run(op(request.clone())), Err(Error::Invalid));
    keys.run(op(json!({"algorithm":"release","handle":handle})))
        .unwrap();
    assert_eq!(keys.run(op(request)), Err(Error::Denied));
}
