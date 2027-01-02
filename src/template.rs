//! A small renderer for the HTML templates in `templates/`.
//!
//! Templates are compiled into the binary with `include_str!`. They support:
//!
//! - `{{ name }}` and `{{ item.name }}` for values.
//! - `{% if name %}...{% else %}...{% endif %}` for conditions.
//! - `{% for item in name %}...{% endfor %}` for lists.
//!
//! Values are inserted as they are, without escaping: the page code escapes text
//! from outside, and also passes already rendered HTML fragments.

use serde_json::Value;

/// Fills `template` with `context`.
pub fn render(template: &str, context: &Value) -> String {
    let (nodes, at, stop) = parse(template, 0, &[]);
    assert_eq!(stop, None, "a template has a stray closing tag");
    assert_eq!(at, template.len(), "a template has text after its end");
    let mut output = String::new();
    draw(&nodes, &[context], &mut output);
    output
}

enum Node {
    Text(String),
    Value(String),
    If {
        condition: String,
        then: Vec<Node>,
        otherwise: Vec<Node>,
    },
    For {
        item: String,
        list: String,
        body: Vec<Node>,
    },
}

/// Reads the nodes until one of `stops`, or the end of `template`. Returns the nodes, the
/// position after the stop tag, and the stop tag if there was one.
fn parse(template: &str, mut at: usize, stops: &[&str]) -> (Vec<Node>, usize, Option<String>) {
    let mut nodes = Vec::new();
    loop {
        let next = ["{{", "{%"]
            .into_iter()
            .filter_map(|mark| template[at..].find(mark).map(|offset| (at + offset, mark)))
            .min_by_key(|(offset, _)| *offset);
        let Some((start, mark)) = next else {
            nodes.push(Node::Text(template[at..].to_string()));
            return (nodes, template.len(), None);
        };
        if start > at {
            nodes.push(Node::Text(template[at..start].to_string()));
        }
        let close = if mark == "{{" { "}}" } else { "%}" };
        let end = template[start + 2..]
            .find(close)
            .map(|offset| start + 2 + offset)
            .expect("a template tag is not closed");
        let tag = template[start + 2..end].trim();
        at = end + close.len();

        if mark == "{{" {
            nodes.push(Node::Value(tag.to_string()));
            continue;
        }
        if stops.contains(&tag) {
            return (nodes, at, Some(tag.to_string()));
        }
        if let Some(condition) = tag.strip_prefix("if ") {
            let (then, next, stop) = parse(template, at, &["else", "endif"]);
            let (otherwise, after) = if stop.as_deref() == Some("else") {
                let (otherwise, after, stop) = parse(template, next, &["endif"]);
                assert_eq!(stop.as_deref(), Some("endif"), "an if has no endif");
                (otherwise, after)
            } else {
                assert_eq!(stop.as_deref(), Some("endif"), "an if has no endif");
                (Vec::new(), next)
            };
            nodes.push(Node::If {
                condition: condition.to_string(),
                then,
                otherwise,
            });
            at = after;
        } else if let Some(rest) = tag.strip_prefix("for ") {
            let (item, list) = rest
                .split_once(" in ")
                .expect("a for tag reads `for item in list`");
            let (body, after, stop) = parse(template, at, &["endfor"]);
            assert_eq!(stop.as_deref(), Some("endfor"), "a for has no endfor");
            nodes.push(Node::For {
                item: item.trim().to_string(),
                list: list.trim().to_string(),
                body,
            });
            at = after;
        } else {
            panic!("unknown template tag `{tag}`");
        }
    }
}

fn draw(nodes: &[Node], scopes: &[&Value], output: &mut String) {
    for node in nodes {
        match node {
            Node::Text(text) => output.push_str(text),
            Node::Value(path) => {
                let value = lookup(scopes, path).unwrap_or_else(|| panic!("no value `{path}`"));
                match value {
                    Value::String(text) => output.push_str(text),
                    Value::Number(number) => output.push_str(&number.to_string()),
                    Value::Bool(flag) => output.push_str(if *flag { "true" } else { "false" }),
                    Value::Null => {}
                    other => panic!("`{path}` is not text: {other}"),
                }
            }
            Node::If {
                condition,
                then,
                otherwise,
            } => {
                let branch = match lookup(scopes, condition) {
                    Some(value) if truthy(value) => then,
                    _ => otherwise,
                };
                draw(branch, scopes, output);
            }
            Node::For { item, list, body } => {
                let Some(Value::Array(values)) = lookup(scopes, list) else {
                    panic!("`{list}` is not a list");
                };
                for value in values {
                    let mut scopes = scopes.to_vec();
                    let mut scope = serde_json::Map::new();
                    scope.insert(item.clone(), value.clone());
                    let scope = Value::Object(scope);
                    scopes.push(&scope);
                    draw(body, &scopes, output);
                }
            }
        }
    }
}

fn lookup<'a>(scopes: &[&'a Value], path: &str) -> Option<&'a Value> {
    let mut parts = path.split('.');
    let first = parts.next()?;
    let mut value = scopes.iter().rev().find_map(|scope| scope.get(first))?;
    for part in parts {
        value = value.get(part)?;
    }
    Some(value)
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::Number(number) => number.as_f64().is_some_and(|it| it != 0.0),
        Value::String(text) => !text.is_empty(),
        Value::Array(values) => !values.is_empty(),
        Value::Object(map) => !map.is_empty(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn fills_values_and_keeps_them_unparsed() {
        let html = render(
            "<p>{{ name }}</p>{{ body }}",
            &json!({
                "name": "A & B",
                "body": "{name}",
            }),
        );
        assert_eq!(html, "<p>A & B</p>{name}");
    }

    #[test]
    fn chooses_branches() {
        let template = "{% if on %}yes{% else %}no{% endif %}";
        assert_eq!(render(template, &json!({"on": true})), "yes");
        assert_eq!(render(template, &json!({"on": false})), "no");
        assert_eq!(render(template, &json!({})), "no");
    }

    #[test]
    fn walks_nested_lists() {
        let template = "{% for row in rows %}{{ row.name }}:{% for item in row.items %}{{ item }},{% endfor %};{% endfor %}";
        let html = render(
            template,
            &json!({
                "rows": [
                    {"name": "a", "items": [1, 2]},
                    {"name": "b", "items": []},
                ],
            }),
        );
        assert_eq!(html, "a:1,2,;b:;");
    }
}
