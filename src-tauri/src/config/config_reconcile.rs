use serde_json::{Map, Value, json};
use std::collections::BTreeSet;

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Owner {
    App,
    Tool(String),
}

#[derive(Clone, Debug)]
pub enum ValueRule {
    Boolean,
    String,
    UnsignedIntegerString,
    OptionalClockTime,
    Integer { min: i64, max: i64 },
    Choice(Vec<String>),
    Array(Box<ValueRule>),
    Shortcut { allow_none: bool },
    LauncherKey,
}

impl ValueRule {
    pub(crate) fn accepts(&self, value: &Value) -> bool {
        match self {
            Self::Boolean => value.is_boolean(),
            Self::String => value.is_string(),
            Self::UnsignedIntegerString => value.as_str().is_some_and(|value| {
                value.bytes().all(|byte| byte.is_ascii_digit())
                    && value
                        .parse::<u64>()
                        .is_ok_and(|value| value <= 9_007_199_254_740_991)
            }),
            Self::OptionalClockTime => value.as_str().is_some_and(|value| {
                value.is_empty()
                    || (value.len() == 5
                        && value.as_bytes()[2] == b':'
                        && value
                            .bytes()
                            .enumerate()
                            .all(|(index, byte)| index == 2 || byte.is_ascii_digit())
                        && &value[..2] <= "23"
                        && &value[3..] <= "59")
            }),
            Self::Integer { min, max } => value.as_i64().is_some_and(|v| *min <= v && v <= *max),
            Self::Choice(choices) => value
                .as_str()
                .is_some_and(|v| choices.iter().any(|choice| choice == v)),
            Self::Array(rule) => value
                .as_array()
                .is_some_and(|values| values.iter().all(|value| rule.accepts(value))),
            Self::Shortcut { allow_none } => value.as_str().is_some_and(|value| {
                if value.eq_ignore_ascii_case("none") {
                    return *allow_none;
                }
                if matches!(
                    value.trim().to_ascii_lowercase().as_str(),
                    "esc" | "escape" | "f12"
                ) {
                    return false;
                }
                let mut modifiers = BTreeSet::new();
                let parts = value.split('+').collect::<Vec<_>>();
                value.len() <= 128
                    && parts[..parts.len() - 1].iter().all(|part| {
                        let key = match part.trim().to_ascii_lowercase().as_str() {
                            "control" | "ctrl" => "ctrl",
                            "option" | "alt" => "alt",
                            "win" | "super" | "meta" | "cmd" | "command" => "super",
                            "shift" => "shift",
                            _ => return false,
                        };
                        modifiers.insert(key)
                    })
                    && crate::config::shortcuts::normalize_shortcut(value)
                        .parse::<tauri_plugin_global_shortcut::Shortcut>()
                        .is_ok()
            }),
            Self::LauncherKey => value.as_str().is_some_and(|value| {
                value.len() == 1 && value.as_bytes()[0].is_ascii_alphanumeric()
            }),
        }
    }
}

pub fn generated_declarations(kind: &str) -> Result<Vec<Declaration>, String> {
    if kind != "config" && kind != "shortcut" {
        return Err("未知配置类别。".into());
    }
    let document: Value = serde_json::from_str(include_str!(concat!(
        env!("OUT_DIR"),
        "/config_declarations.json"
    )))
    .map_err(|error| format!("配置声明无效：{error}"))?;
    let mut declarations = Vec::new();
    let mut append = |owner: Owner, entries: &Value| -> Result<(), String> {
        let entries = entries.as_array().ok_or("配置声明必须是数组。")?;
        for entry in entries {
            if entry.get("kind").and_then(Value::as_str) != Some(kind) {
                continue;
            }
            let id = entry
                .get("id")
                .and_then(Value::as_str)
                .ok_or("配置编码无效。")?
                .to_string();
            let editable = entry
                .get("editable")
                .and_then(Value::as_bool)
                .ok_or("配置编辑状态无效。")?;
            let default = entry.get("default").ok_or("配置默认值缺失。")?.clone();
            let rule = if kind == "shortcut" {
                if editable && entry.get("scope").and_then(Value::as_str) == Some("launcher") {
                    ValueRule::LauncherKey
                } else {
                    ValueRule::Shortcut {
                        allow_none: entry
                            .get("allowNone")
                            .and_then(Value::as_bool)
                            .unwrap_or(false),
                    }
                }
            } else {
                match entry.get("valueType").and_then(Value::as_str) {
                    Some("boolean") => ValueRule::Boolean,
                    Some("string") => match entry.get("choices") {
                        None => match entry.get("format").and_then(Value::as_str) {
                            None => ValueRule::String,
                            Some("unsignedInteger") => ValueRule::UnsignedIntegerString,
                            Some("optionalClockTime") => ValueRule::OptionalClockTime,
                            Some(_) => return Err(format!("不支持的字符串格式：{id}")),
                        },
                        Some(choices) => ValueRule::Choice(
                            choices
                                .as_array()
                                .ok_or("配置选项无效。")?
                                .iter()
                                .map(|value| {
                                    value.as_str().map(str::to_string).ok_or("配置选项无效。")
                                })
                                .collect::<Result<Vec<_>, _>>()?,
                        ),
                    },
                    Some("integer") => ValueRule::Integer {
                        min: entry.get("min").and_then(Value::as_i64).unwrap_or(i64::MIN),
                        max: entry.get("max").and_then(Value::as_i64).unwrap_or(i64::MAX),
                    },
                    Some("stringArray") => ValueRule::Array(Box::new(ValueRule::String)),
                    _ => return Err(format!("不支持的配置类型：{id}")),
                }
            };
            declarations.push(Declaration {
                owner: owner.clone(),
                id,
                editable,
                default,
                rule,
            });
        }
        Ok(())
    };
    append(Owner::App, document.get("app").ok_or("应用配置声明缺失。")?)?;
    for (tool, entries) in document
        .get("tools")
        .and_then(Value::as_object)
        .ok_or("工具配置声明缺失。")?
    {
        append(Owner::Tool(tool.clone()), entries)?;
    }
    reconcile(None, &declarations)?;
    Ok(declarations)
}

#[derive(Clone, Debug)]
pub struct Declaration {
    pub owner: Owner,
    pub id: String,
    pub editable: bool,
    pub default: Value,
    pub rule: ValueRule,
}

#[derive(Debug)]
pub struct Reconciled {
    pub document: Value,
    pub changed: bool,
    pub backup_required: bool,
}

pub(super) fn needs_developer_confirmation(app: &Value, production: bool) -> bool {
    production && app["developerMode"] == true && app["developerModeAcknowledged"] != true
}

pub fn reconcile(raw: Option<&[u8]>, declarations: &[Declaration]) -> Result<Reconciled, String> {
    let mut ids = BTreeSet::new();
    for declaration in declarations {
        if declaration.id.is_empty()
            || !declaration
                .id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
            || matches!(&declaration.owner, Owner::Tool(id) if id.is_empty())
            || !ids.insert((declaration.owner.clone(), declaration.id.clone()))
            || !declaration.rule.accepts(&declaration.default)
        {
            return Err(format!("配置声明无效或重复：{}", declaration.id));
        }
    }

    let parsed: Option<Value> = raw.and_then(|bytes| serde_json::from_slice(bytes).ok());
    if parsed
        .as_ref()
        .and_then(|value| value.get("version"))
        .and_then(Value::as_u64)
        .is_some_and(|version| version > 1)
    {
        return Err("配置文件版本高于当前应用，不能自动重建。".into());
    }
    let valid_document = parsed.as_ref().is_some_and(|value| {
        value.as_object().is_some_and(|root| {
            root.get("version").and_then(Value::as_u64) == Some(1)
                && root.get("app").is_some_and(Value::is_object)
                && root
                    .get("tools")
                    .and_then(Value::as_object)
                    .is_some_and(|tools| tools.values().all(Value::is_object))
        })
    });
    let current = if valid_document {
        parsed.as_ref()
    } else {
        None
    };
    let mut app = Map::new();
    let mut tools: Map<String, Value> = Map::new();
    let mut backup_required = raw.is_some() && !valid_document;

    for declaration in declarations {
        let previous = match &declaration.owner {
            Owner::App => current
                .and_then(|root| root.get("app"))
                .and_then(|app| app.get(&declaration.id)),
            Owner::Tool(tool) => current
                .and_then(|root| root.get("tools"))
                .and_then(|tools| tools.get(tool))
                .and_then(|values| values.get(&declaration.id)),
        };
        let value = match previous {
            Some(value) if declaration.editable && declaration.rule.accepts(value) => value.clone(),
            Some(value) if !declaration.editable => {
                if value != &declaration.default {
                    backup_required = true;
                }
                declaration.default.clone()
            }
            Some(_) => {
                backup_required = true;
                declaration.default.clone()
            }
            None if declaration.owner == Owner::App
                && declaration.id == "resourceMode"
                && let Some(release) = current
                    .and_then(|root| root["app"]["releaseMemoryOnWindowClose"].as_bool()) =>
            {
                backup_required = true;
                json!(if release { "economy" } else { "performance" })
            }
            None => declaration.default.clone(),
        };
        match &declaration.owner {
            Owner::App => {
                app.insert(declaration.id.clone(), value);
            }
            Owner::Tool(tool) => {
                let values = tools
                    .entry(tool.clone())
                    .or_insert_with(|| Value::Object(Map::new()));
                values
                    .as_object_mut()
                    .ok_or("工具配置结构无效。")?
                    .insert(declaration.id.clone(), value);
            }
        }
    }
    let mut document = json!({ "version": 1, "app": app, "tools": tools });
    if needs_developer_confirmation(
        &document["app"],
        crate::runtime::app_environment::ENV.production(),
    ) {
        document["app"]["developerMode"] = json!(false);
        backup_required = true;
    }
    let changed = current != Some(&document);
    if let Some(old) = current {
        if has_removed_values(old, &document) {
            backup_required = true;
        }
    }
    Ok(Reconciled {
        document,
        changed,
        backup_required,
    })
}

fn has_removed_values(old: &Value, next: &Value) -> bool {
    match (old, next) {
        (Value::Object(old), Value::Object(next)) => old.iter().any(|(key, value)| {
            next.get(key)
                .is_none_or(|next| has_removed_values(value, next))
        }),
        (Value::Object(_), _) | (_, Value::Object(_)) => true,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resource_mode_migration_preserves_old_choice_once() {
        let rules = generated_declarations("config").unwrap();
        let fresh = reconcile(None, &rules).unwrap();
        assert_eq!(fresh.document["app"]["resourceMode"], "balanced");
        for (release, mode) in [(true, "economy"), (false, "performance")] {
            let mut old = fresh.document.clone();
            old["app"].as_object_mut().unwrap().remove("resourceMode");
            old["app"]["releaseMemoryOnWindowClose"] = json!(release);
            let result = reconcile(Some(&serde_json::to_vec(&old).unwrap()), &rules).unwrap();
            assert_eq!(result.document["app"]["resourceMode"], mode);
            assert!(
                result.document["app"]
                    .get("releaseMemoryOnWindowClose")
                    .is_none()
            );
            assert!(result.backup_required);
            let again =
                reconcile(Some(&serde_json::to_vec(&result.document).unwrap()), &rules).unwrap();
            assert!(!again.changed && !again.backup_required);
        }
    }

    fn declarations() -> Vec<Declaration> {
        vec![
            Declaration {
                owner: Owner::App,
                id: "theme".into(),
                editable: true,
                default: json!("system"),
                rule: ValueRule::Choice(vec!["system".into(), "dark".into()]),
            },
            Declaration {
                owner: Owner::Tool("json".into()),
                id: "indent".into(),
                editable: true,
                default: json!(2),
                rule: ValueRule::Integer { min: 1, max: 8 },
            },
            Declaration {
                owner: Owner::Tool("json".into()),
                id: "refresh".into(),
                editable: false,
                default: json!("F5"),
                rule: ValueRule::String,
            },
        ]
    }

    #[test]
    fn first_run_uses_defaults_without_a_backup() {
        let result = reconcile(None, &declarations()).unwrap();
        assert!(result.changed);
        assert!(!result.backup_required);
        assert_eq!(result.document["tools"]["json"]["indent"], 2);
    }

    #[test]
    fn preserves_valid_values_adds_defaults_and_resets_invalid_values() {
        let raw = br#"{"version":1,"app":{"theme":"dark"},"tools":{"json":{"indent":42,"refresh":"F5"}}}"#;
        let result = reconcile(Some(raw), &declarations()).unwrap();
        assert!(result.backup_required);
        assert_eq!(result.document["app"]["theme"], "dark");
        assert_eq!(result.document["tools"]["json"]["indent"], 2);
    }

    #[test]
    fn fixed_values_and_removed_fields_require_a_backup() {
        let raw = br#"{"version":1,"app":{"theme":"dark","old":1},"tools":{"json":{"indent":4,"refresh":"F6"},"removed":{"x":1}}}"#;
        let result = reconcile(Some(raw), &declarations()).unwrap();
        assert!(result.backup_required);
        assert_eq!(result.document["tools"]["json"]["refresh"], "F5");
        assert!(result.document["tools"].get("removed").is_none());
        assert!(result.document["app"].get("old").is_none());
    }

    #[test]
    fn corruption_never_uses_partial_values() {
        let result = reconcile(Some(b"{broken"), &declarations()).unwrap();
        assert!(result.backup_required);
        assert_eq!(result.document["app"]["theme"], "system");
    }

    #[test]
    fn newer_configuration_is_not_reset_by_an_older_application() {
        assert!(
            reconcile(
                Some(br#"{"version":2,"app":{},"tools":{}}"#),
                &declarations()
            )
            .is_err()
        );
    }

    #[test]
    fn malformed_tool_namespace_rebuilds_the_damaged_file_from_defaults() {
        let raw = br#"{"version":1,"app":{"theme":"dark"},"tools":{"json":"invalid"}}"#;
        let result = reconcile(Some(raw), &declarations()).unwrap();
        assert!(result.backup_required);
        assert_eq!(result.document["app"]["theme"], "system");
        assert_eq!(result.document["tools"]["json"]["indent"], 2);
    }

    #[test]
    fn invalid_or_duplicate_declarations_are_rejected() {
        let mut list = declarations();
        list.push(list[0].clone());
        assert!(reconcile(None, &list).is_err());
        let mut list = declarations();
        list[1].default = json!(999);
        assert!(reconcile(None, &list).is_err());
    }

    #[test]
    fn matching_document_is_unchanged() {
        let first = reconcile(None, &declarations()).unwrap();
        let raw = serde_json::to_vec(&first.document).unwrap();
        let result = reconcile(Some(&raw), &declarations()).unwrap();
        assert!(!result.changed);
        assert!(!result.backup_required);
    }

    #[test]
    fn generated_metadata_is_valid_for_both_files() {
        let config = generated_declarations("config").unwrap();
        let shortcuts = generated_declarations("shortcut").unwrap();
        let config = reconcile(None, &config).unwrap().document;
        let shortcuts = reconcile(None, &shortcuts).unwrap().document;
        assert_eq!(config["tools"]["json"]["indentSize"], 2);
        assert_eq!(config["tools"]["toto"]["daily_review_workdays"], "0");
        assert_eq!(shortcuts["tools"]["json"]["FoldAll"], "Alt+Q");
        assert_eq!(shortcuts["tools"]["toto"]["shortcut_history"], "Alt+Q");
        assert_eq!(shortcuts["tools"]["json"]["editorUndo"], "Ctrl+Z");
        assert_eq!(shortcuts["app"]["leaderShortcut"], "Ctrl+Alt+Space");
    }

    #[test]
    fn reconcile_removes_legacy_escape_actions_and_preserves_other_bindings() {
        let rules = generated_declarations("shortcut").unwrap();
        let mut previous = reconcile(None, &rules).unwrap().document;
        previous["app"]["hideLauncher"] = serde_json::json!("Escape");
        previous["app"]["leaderShortcut"] = serde_json::json!("Esc");
        previous["tools"]["json"]["ExitDiff"] = serde_json::json!("Escape");
        previous["tools"]["toto"]["fixedClose"] = serde_json::json!("Escape");
        previous["tools"]["json"]["Save"] = serde_json::json!("Ctrl+S");
        let raw = serde_json::to_vec(&previous).unwrap();
        let result = reconcile(Some(&raw), &rules).unwrap();
        assert!(result.backup_required);
        assert_eq!(result.document["app"]["leaderShortcut"], "Ctrl+Alt+Space");
        assert_eq!(result.document["tools"]["json"]["Save"], "Ctrl+S");
        assert!(result.document["app"].get("hideLauncher").is_none());
        assert!(result.document["tools"]["json"].get("ExitDiff").is_none());
        assert!(result.document["tools"]["toto"].get("fixedClose").is_none());
    }

    #[test]
    fn developer_confirmation_depends_on_channel_and_saved_choice() {
        let unconfirmed = json!({"developerMode": true, "developerModeAcknowledged": false});
        assert!(needs_developer_confirmation(&unconfirmed, true));
        assert!(!needs_developer_confirmation(&unconfirmed, false));
        assert!(needs_developer_confirmation(
            &json!({"developerMode": true}),
            true
        ));
        assert!(!needs_developer_confirmation(
            &json!({"developerMode": false}),
            true
        ));
        assert!(!needs_developer_confirmation(
            &json!({"developerMode": true, "developerModeAcknowledged": true}),
            true
        ));
    }

    #[test]
    fn legacy_f12_bindings_are_backed_up_and_reset_individually() {
        let rules = generated_declarations("shortcut").unwrap();
        let defaults = reconcile(None, &rules).unwrap().document;
        let mut previous = defaults.clone();
        previous["app"]["leaderShortcut"] = json!("F12");
        previous["tools"]["json"]["Save"] = json!("f12");
        previous["tools"]["json"]["FoldAll"] = json!("Ctrl+F12");
        let raw = serde_json::to_vec(&previous).unwrap();
        let result = reconcile(Some(&raw), &rules).unwrap();
        assert!(result.backup_required);
        assert_eq!(result.document["app"], defaults["app"]);
        assert_eq!(
            result.document["tools"]["json"]["Save"],
            defaults["tools"]["json"]["Save"]
        );
        assert_eq!(result.document["tools"]["json"]["FoldAll"], "Ctrl+F12");
    }

    #[test]
    fn escape_and_f12_are_reserved_across_all_shortcut_scopes() {
        for allow_none in [true, false] {
            let rule = ValueRule::Shortcut { allow_none };
            for value in ["Escape", "esc", " ESCAPE ", "F12", " f12 "] {
                assert!(!rule.accepts(&serde_json::json!(value)));
            }
            assert!(rule.accepts(&serde_json::json!("Ctrl+Escape")));
        }
    }

    #[test]
    fn launcher_keys_only_accept_single_ascii_letters_or_digits() {
        let entries = generated_declarations("shortcut").unwrap();
        let entry = entries
            .iter()
            .find(|entry| entry.owner == Owner::Tool("json".into()) && entry.id == "launcherKey")
            .unwrap();
        for value in ["J", "j", "9"] {
            assert!(entry.rule.accepts(&json!(value)));
        }
        for value in ["Ctrl+J", "F1", " ", "None", "中", ""] {
            assert!(!entry.rule.accepts(&json!(value)));
        }
    }
}
