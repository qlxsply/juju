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
    pub title: String,
    pub template: String,
    pub created: String,
    pub updated: String,
    pub props: Properties,
    pub fields: Vec<Field>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Properties {
    pub favorite: bool,
    pub pinned: bool,
    pub primary: bool,
    pub status: String,
    pub tags: String,
    pub password_updated: String,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Field {
    pub id: Uuid,
    pub label: String,
    pub role: String,
    pub kind: String,
    pub value: Option<String>,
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
    partial: bool,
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
            partial: false,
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
            flags.masked |= flags.risk || current.hidden || matches(&rules.secret);
            flags.partial |= matches(&rules.partial);
            flags.search &= current.searchable && !flags.masked;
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
        let mut primary = HashSet::new();
        let mut counts = HashMap::new();
        for n in &self.nodes {
            if !ids.insert(n.id) || n.fields.len() > 256 {
                return Err(Error::Input);
            }
            let index = rules
                .tree
                .iter()
                .position(|kind| kind == &n.kind)
                .ok_or(Error::Input)?;
            match (index, n.parent) {
                (0, None) => {}
                (1, None) if rules.optional_root => {}
                (i, Some(parent)) if i > 0 && kinds.get(&parent) == Some(&&rules.tree[i - 1]) => {}
                _ => return Err(Error::Input),
            }
            if index == 2 {
                *counts.entry(n.parent).or_insert(0) += 1;
                if n.props.primary && !primary.insert(n.parent) {
                    return Err(Error::Input);
                }
            } else if !editing && n.title.trim().is_empty() {
                return Err(Error::Input);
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
                n.effective(f)?;
                if f.default_password && !profile().secret.contains(&f.role) {
                    return Err(Error::Input);
                }
            }
        }
        if !editing
            && self
                .nodes
                .iter()
                .any(|n| n.title.trim().is_empty() && counts.get(&n.parent).is_some_and(|v| *v > 1))
        {
            return Err(Error::Input);
        }
        Ok(())
    }
    pub fn merge(&mut self, original: &Content, saved: &Content) -> Result<()> {
        let mut retained = Vec::new();
        for node in &mut self.nodes {
            for f in &mut node.fields {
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
                    retained.push((f.id, policy));
                }
            }
        }
        self.check(true)?;
        for (id, old) in retained {
            let new = self.resolve(id)?;
            if old.risk && !new.risk
                || old.masked && !new.masked
                || old.partial && !new.partial && !new.masked
                || !old.search && new.search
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
                } else if e.partial {
                    let mut chars = e.value.chars();
                    if e.value.chars().count() < 4 {
                        "••••".to_owned()
                    } else {
                        format!(
                            "{}•••{}",
                            chars.next().unwrap_or_default(),
                            chars.next_back().unwrap_or_default()
                        )
                    }
                } else {
                    e.value.to_owned()
                };
                if e.masked || e.partial {
                    view["value"] = serde_json::Value::Null
                }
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
            let mut hit = [&node.title, &node.template, &node.props.tags]
                .iter()
                .any(|s| s.to_lowercase().contains(&text));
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
    pub field: Option<Uuid>,
    pub root: Option<Uuid>,
    pub include_nodes: Option<Vec<Uuid>>,
    pub include_fields: Option<Vec<Uuid>>,
    pub exclude_high_risk: bool,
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

impl Content {
    pub fn copy(&self, scope: &Selection, mut output: Option<&mut String>) -> Result<Summary> {
        let rules = profile();
        if scope.field.is_some()
            && (scope.root.is_some()
                || scope.include_fields.is_some()
                || scope.include_nodes.is_some()
                || scope.exclude_high_risk)
            || scope.include_nodes.as_ref().is_some_and(Vec::is_empty)
            || scope.include_fields.as_ref().is_some_and(Vec::is_empty)
            || scope.root.is_some_and(|id| {
                !self
                    .nodes
                    .iter()
                    .any(|n| n.id == id && n.kind != rules.tree[0])
            })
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
        let mut selected = HashSet::new();
        if scope.include_nodes.is_some() || scope.include_fields.is_some() {
            for node in &self.nodes {
                if node.kind == rules.tree[2]
                    && scope
                        .include_nodes
                        .as_ref()
                        .is_some_and(|ids| !ids.contains(&node.id))
                {
                    continue;
                }
                if scope
                    .include_fields
                    .as_ref()
                    .map_or(node.kind == rules.tree[2], |ids| {
                        node.fields.iter().any(|f| ids.contains(&f.id))
                    })
                {
                    selected.insert(node.id);
                    if let Some(parent) = node.parent {
                        selected.insert(parent);
                    }
                }
            }
            for service in self.nodes.iter().filter(|n| n.kind == rules.tree[1]) {
                if selected.contains(&service.id)
                    && let Some(group) = service.parent
                {
                    selected.insert(group);
                }
            }
            if selected.is_empty() {
                return Err(Error::Input);
            }
        }
        let mut found = false;
        let mut visit = |node: &Node, level: usize| -> Result<()> {
            if level == 1 {
                summary.services += 1
            }
            if level == 2 {
                summary.accounts += 1;
                if rules.warnings.contains(&node.props.status) {
                    *summary
                        .warnings
                        .entry(node.props.status.clone())
                        .or_default() += 1
                }
            }
            if !single && let Some(text) = output.as_deref_mut() {
                if !text.is_empty() {
                    text.push('\n')
                }
                if !node.title.is_empty() {
                    text.push_str(&format!("{}：{}\n", rules.labels[level], node.title))
                }
                if level == 2 {
                    for (key, value) in [("状态", &node.props.status), ("标签", &node.props.tags)]
                    {
                        if !value.is_empty() {
                            text.push_str(&format!("{key}：{value}\n"))
                        }
                    }
                }
            }
            for f in &node.fields {
                if single && scope.field != Some(f.id)
                    || scope
                        .include_fields
                        .as_ref()
                        .is_some_and(|ids| !ids.contains(&f.id))
                {
                    continue;
                }
                let effective = node.effective(f)?;
                if effective.value.is_empty() || scope.exclude_high_risk && effective.risk {
                    continue;
                }
                found = true;
                summary.fields += 1;
                summary.high_risk += usize::from(effective.risk);
                if let Some(text) = output.as_deref_mut() {
                    if effective.value.contains('\0')
                        || effective.value.len().saturating_add(text.len()) > super::LIMIT as usize
                    {
                        return Err(Error::Input);
                    }
                    if single {
                        text.push_str(effective.value)
                    } else {
                        text.push_str(&f.label);
                        if level == 2
                            && self
                                .nodes
                                .iter()
                                .find(|n| Some(n.id) == node.parent)
                                .is_some_and(|n| n.fields.iter().any(|other| other.role == f.role))
                        {
                            text.push_str("（覆盖）");
                        }
                        text.push('：');
                        if effective.value.contains('\n') {
                            text.push_str("\n  ");
                            text.push_str(&effective.value.replace('\n', "\n  "))
                        } else {
                            text.push_str(effective.value)
                        }
                        text.push('\n');
                    }
                }
            }
            Ok(())
        };
        let mut ordered: Vec<_> = self.nodes.iter().collect();
        ordered.sort_by_key(|n| !n.props.pinned);
        for group in self
            .nodes
            .iter()
            .filter(|n| n.kind == rules.tree[0])
            .map(Some)
            .chain(std::iter::once(None))
        {
            if let Some(g) = group {
                if !whole && !path.contains(&g.id)
                    || !selected.is_empty() && !selected.contains(&g.id)
                {
                    continue;
                }
                visit(g, 0)?;
            }
            for service in ordered
                .iter()
                .copied()
                .filter(|n| n.kind == rules.tree[1] && n.parent == group.map(|g| g.id))
            {
                if !whole && !path.contains(&service.id)
                    || !selected.is_empty() && !selected.contains(&service.id)
                {
                    continue;
                }
                visit(service, 1)?;
                for item in ordered
                    .iter()
                    .copied()
                    .filter(|n| n.parent == Some(service.id))
                {
                    if (single || root.is_some_and(|n| n.kind == rules.tree[2]))
                        && !path.contains(&item.id)
                    {
                        continue;
                    }
                    if !selected.is_empty() && !selected.contains(&item.id) {
                        continue;
                    }
                    visit(item, 2)?;
                }
            }
        }
        if !found {
            return Err(Error::Input);
        }
        summary.confirm = !single || !summary.warnings.is_empty();
        summary.reauth =
            whole || summary.high_risk > 0 || rules.reauth_multiple && summary.accounts > 1;
        Ok(summary)
    }
}
