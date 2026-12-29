use super::{Error, Result, profile};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;
use zeroize::Zeroize;

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Content {
    pub created: String,
    pub updated: String,
    pub description: String,
    pub nodes: Vec<Node>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Node {
    pub id: Uuid,
    pub parent: Option<Uuid>,
    pub kind: String,
    pub created: String,
    pub updated: String,
    pub props: Properties,
    pub fields: Vec<Field>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum Properties {
    Service {
        #[serde(rename = "type")]
        entry_type: String,
        name: String,
        description: String,
    },
    Account {
        status: String,
    },
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Field {
    pub id: Uuid,
    pub label: String,
    pub role: String,
    pub kind: String,
    pub value: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub plaintext: bool,
    pub reference: Option<Uuid>,
    pub hidden: bool,
    pub reauth: bool,
    pub searchable: bool,
    pub default_login: bool,
    pub default_password: bool,
    #[serde(default)]
    pub choices: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retain: Option<Uuid>,
}

impl Drop for Field {
    fn drop(&mut self) {
        self.value.zeroize();
        self.label.zeroize()
    }
}

struct Effective<'a> {
    value: &'a str,
    risk: bool,
    masked: bool,
    sensitive: bool,
    search: bool,
}

impl Node {
    fn effective(&self, field: &Field) -> Result<Effective<'_>> {
        let rules = profile();
        let mut current = self
            .fields
            .iter()
            .find(|v| v.id == field.id)
            .ok_or(Error::Input)?;
        let mut flags = Effective {
            value: "",
            risk: false,
            masked: false,
            sensitive: false,
            search: true,
        };
        let mut seen = HashSet::new();
        loop {
            if !seen.insert(current.id) {
                return Err(Error::Input);
            }
            let matches = |roles: &[String]| {
                roles
                    .iter()
                    .any(|r| r == &current.role || r == &current.kind || r == &current.label)
            };
            flags.risk |= current.reauth || matches(&rules.high_risk);
            flags.masked |= flags.risk || current.hidden;
            let secret = matches(&rules.secret);
            flags.sensitive |= flags.risk || secret || matches(&rules.partial);
            flags.search &= current.searchable && !flags.masked && !secret;
            if let Some(target) = current.reference {
                current = self
                    .fields
                    .iter()
                    .find(|f| f.id == target)
                    .ok_or(Error::Input)?;
            } else {
                flags.value = current.value.as_deref().ok_or(Error::Input)?;
                return Ok(flags);
            }
        }
    }
}

impl Content {
    pub fn validate(&self) -> Result<()> {
        self.check(false)
    }
    fn check(&self, editing: bool) -> Result<()> {
        let rules = profile();
        let mut ids = HashSet::new();
        let kinds: HashMap<_, _> = self.nodes.iter().map(|n| (n.id, &n.kind)).collect();
        for n in &self.nodes {
            if n.id.is_nil() || !ids.insert(n.id) || n.fields.len() > 256 {
                return Err(Error::Input);
            }
            match (&*n.kind, n.parent, &n.props) {
                (
                    "service",
                    None,
                    Properties::Service {
                        entry_type, name, ..
                    },
                ) if n.fields.is_empty()
                    && rules.account_fields.contains_key(entry_type)
                    && (editing || !name.trim().is_empty()) => {}
                ("account", Some(parent), Properties::Account { status })
                    if kinds
                        .get(&parent)
                        .is_some_and(|kind| kind.as_str() == "service")
                        && rules.statuses.contains(status) => {}
                _ => return Err(Error::Input),
            }
            if n.fields.iter().filter(|f| f.default_login).count() > 1
                || n.fields.iter().filter(|f| f.default_password).count() > 1
            {
                return Err(Error::Input);
            }
            for f in &n.fields {
                if !ids.insert(f.id)
                    || !editing && f.label.trim().is_empty()
                    || f.retain.is_some()
                    || f.reference.is_some() == f.value.is_some()
                {
                    return Err(Error::Input);
                }
                let policy = n.effective(f)?;
                if f.plaintext
                    && (f.role != "custom"
                        || f.reference.is_some()
                        || policy.sensitive
                        || f.default_login
                        || f.default_password)
                {
                    return Err(Error::Denied);
                }
                if f.default_password && !profile().secret.contains(&f.role) {
                    return Err(Error::Input);
                }
            }
        }
        Ok(())
    }
    pub fn merge(&mut self, original: &Content, saved: &Content) -> Result<()> {
        let mut retained = Vec::new();
        if self.description != saved.description {
            return Err(Error::Input);
        }
        for (node_index, node) in self.nodes.iter_mut().enumerate() {
            if let Properties::Account { status } = &node.props {
                if let Some(old) = saved.nodes.iter().find(|n| n.id == node.id) {
                    if old.parent != node.parent {
                        return Err(Error::Input);
                    }
                } else if status != "正常" {
                    return Err(Error::Input);
                }
            }
            for (field_index, f) in node.fields.iter_mut().enumerate() {
                if let Some(source) = f.retain.take() {
                    let old = original
                        .nodes
                        .iter()
                        .chain(&saved.nodes)
                        .find(|n| n.fields.iter().any(|v| v.id == source))
                        .ok_or(Error::Input)?;
                    let previous = old
                        .fields
                        .iter()
                        .find(|v| v.id == source)
                        .ok_or(Error::Input)?;
                    let policy = old.effective(previous)?;
                    if f.reference.is_some() || f.value.is_some() {
                        return Err(Error::Input);
                    }
                    f.value = Some(policy.value.to_owned());
                    retained.push((node_index, field_index, previous, policy));
                }
            }
        }
        self.check(true)?;
        for node in self.nodes.iter().filter(|n| n.kind == "account") {
            // 旧账号可能没有首项；只在新增或修改该账号时要求补齐。
            if saved.nodes.iter().any(|old| old == node) {
                continue;
            }
            let first = node.fields.first().ok_or(Error::Input)?;
            if node.effective(first)?.value.trim().is_empty() {
                return Err(Error::Input);
            }
        }
        for (node_index, field_index, previous, old) in retained {
            let node = &self.nodes[node_index];
            let field = &node.fields[field_index];
            let new = node.effective(field)?;
            let same_field = previous.id == field.id
                && previous.role == field.role
                && previous.kind == field.kind
                && previous.searchable == field.searchable;
            let unhide = same_field && previous.hidden && !field.hidden;
            if old.risk && !new.risk
                || old.sensitive && !new.sensitive
                || !same_field && !previous.plaintext && field.plaintext
                || !unhide && (old.masked && !new.masked || !old.search && new.search)
            {
                return Err(Error::Denied);
            }
        }
        Ok(())
    }
    fn resolve(&self, id: Uuid) -> Result<Effective<'_>> {
        for n in &self.nodes {
            if let Some(f) = n.fields.iter().find(|v| v.id == id) {
                return n.effective(f);
            }
        }
        Err(Error::Input)
    }
    pub fn reveal(&self, id: Uuid, verified: bool) -> Result<&str> {
        let e = self.resolve(id)?;
        if e.risk && !verified {
            return Err(Error::Denied);
        }
        Ok(e.value)
    }
    pub fn projection(&self) -> Result<serde_json::Value> {
        let mut output = serde_json::to_value(self).map_err(|_| Error::Invalid)?;
        for (i, n) in self.nodes.iter().enumerate() {
            for (j, f) in n.fields.iter().enumerate() {
                let view = &mut output["nodes"][i]["fields"][j];
                let e = n.effective(f)?;
                let display = if e.value.is_empty() {
                    String::new()
                } else if e.masked {
                    "••••••••".to_owned()
                } else {
                    e.value.to_owned()
                };
                if e.masked {
                    view["value"] = serde_json::Value::Null
                }
                view["hidden"] = e.masked.into();
                view["display"] = display.into();
                view["risk"] = e.risk.into();
            }
        }
        Ok(output)
    }
    pub fn search(&self, text: &str) -> Result<Vec<Uuid>> {
        let text = text.to_lowercase();
        let mut hits = Vec::new();
        for node in &self.nodes {
            let mut hit = match &node.props {
                Properties::Service {
                    entry_type,
                    name,
                    description,
                } => [name, entry_type, description]
                    .iter()
                    .any(|s| s.to_lowercase().contains(&text)),
                Properties::Account { .. } => false,
            };
            for f in &node.fields {
                let e = node.effective(f)?;
                hit |= e.search && e.value.to_lowercase().contains(&text);
            }
            if hit {
                hits.push(node.id)
            }
        }
        Ok(hits)
    }
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Selection {
    #[serde(default)]
    pub whole: bool,
    pub field: Option<Uuid>,
    pub root: Option<Uuid>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub services: usize,
    pub accounts: usize,
    pub fields: usize,
    pub high_risk: usize,
    pub warnings: HashMap<String, usize>,
    pub confirm: bool,
    pub reauth: bool,
}

fn property_line(text: &mut String, label: &str, value: &str) {
    if !text.is_empty() {
        text.push('\n');
    }
    for part in [label, "：", value] {
        for ch in part.chars() {
            match ch {
                '\r' => text.push_str("\\r"),
                '\n' => text.push_str("\\n"),
                _ => text.push(ch),
            }
        }
    }
}

impl Content {
    pub fn copy(&self, scope: &Selection, mut output: Option<&mut String>) -> Result<Summary> {
        let rules = profile();
        if scope.whole != (scope.field.is_none() && scope.root.is_none())
            || scope.field.is_some() && scope.root.is_some()
            || scope
                .root
                .is_some_and(|id| !self.nodes.iter().any(|n| n.id == id))
            || scope.field.is_some_and(|id| self.resolve(id).is_err())
        {
            return Err(Error::Input);
        }
        let mut summary = Summary::default();
        let mut path = HashSet::new();
        let mut current = scope.field.or(scope.root);
        while let Some(id) = current {
            let n = self
                .nodes
                .iter()
                .find(|n| n.id == id || n.fields.iter().any(|f| f.id == id))
                .ok_or(Error::Input)?;
            path.insert(n.id);
            current = n.parent;
        }
        let root = self.nodes.iter().find(|n| Some(n.id) == scope.root);
        let whole = scope.field.is_none() && root.is_none();
        let single = scope.field.is_some();
        let account_only = root.is_some_and(|n| n.kind == "account");
        let mut found = false;
        let mut visit = |node: &Node| -> Result<()> {
            match &node.props {
                Properties::Service {
                    entry_type,
                    name,
                    description,
                } => {
                    summary.services += 1;
                    if !single && !account_only {
                        found = true;
                        if let Some(text) = output.as_deref_mut() {
                            if !text.is_empty() {
                                text.push('\n')
                            }
                            property_line(text, "条目", name);
                            property_line(text, "类型", entry_type);
                            property_line(text, "说明", description);
                        }
                    }
                }
                Properties::Account { status } => {
                    summary.accounts += 1;
                    if rules.warnings.contains(status) {
                        *summary.warnings.entry(status.clone()).or_default() += 1;
                    }
                    if !single {
                        found = true;
                        if let Some(text) = output.as_deref_mut() {
                            if !account_only {
                                text.push('\n');
                            }
                            property_line(text, "状态", status);
                        }
                    }
                }
            }
            for f in &node.fields {
                if single && scope.field != Some(f.id) {
                    continue;
                }
                let effective = node.effective(f)?;
                if single && effective.value.is_empty() {
                    continue;
                }
                found = true;
                summary.fields += 1;
                summary.high_risk += usize::from(effective.risk && !effective.value.is_empty());
                if let Some(text) = output.as_deref_mut() {
                    if effective.value.contains('\0')
                        || effective.value.len().saturating_add(text.len()) > super::LIMIT as usize
                    {
                        return Err(Error::Input);
                    }
                    if single {
                        text.push_str(effective.value)
                    } else {
                        property_line(text, &f.label, effective.value);
                    }
                }
            }
            Ok(())
        };
        for service in self.nodes.iter().filter(|n| n.kind == "service") {
            if !whole && !path.contains(&service.id) {
                continue;
            }
            visit(service)?;
            for item in self.nodes.iter().filter(|n| n.parent == Some(service.id)) {
                if (single || account_only) && !path.contains(&item.id) {
                    continue;
                }
                visit(item)?;
            }
        }
        if !found {
            return Err(Error::Input);
        }
        summary.reauth = !whole && summary.high_risk > 0;
        summary.confirm = summary.reauth || (single && !summary.warnings.is_empty());
        Ok(summary)
    }
}
