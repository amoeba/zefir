//! The few pages that there are.

use std::collections::HashMap;

use gromnie_server_core::{
    sheets::{Sheet, Value},
    skills::Advancement,
};
use serde_json::json;
use url::Url;

use crate::{
    characters::{Character, Hidden, Place, Player},
    logins::{CODE_TIME, Request},
    servers::Server,
    template::render,
};

/// For text and for attributes in double quotes.
fn escape(text: &str) -> String {
    let mut escaped = String::new();
    for c in text.chars() {
        match c {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' => escaped.push_str("&quot;"),
            '\'' => escaped.push_str("&#39;"),
            c => escaped.push(c),
        }
    }
    escaped
}

/// `body` is HTML. The document shell and shared CSS live in `templates/`.
fn page_with(title: &str, heading: &str, sub: &str, signed_in: bool, body: &str) -> String {
    let styles = format!(
        "{}\n\n{}",
        include_str!("templates/page.css").trim_end(),
        include_str!("templates/app.css").trim_end()
    );
    render(
        include_str!("templates/page.html"),
        &json!({
            "title": title,
            "styles": styles,
            "heading": heading,
            "sub": sub,
            "has_sub": !sub.is_empty(),
            "signed_in": signed_in,
            "body": body,
        }),
    )
}

/// The page-specific content, inside the shared Millennium Edition shell.
fn page_copy(title: &str, signed_in: bool, body: &str) -> String {
    let body = format!("<div class=\"page-body\">{body}</div>");
    page_with(title, title, "", signed_in, &body)
}

fn page(title: &str, body: &str) -> String {
    page_copy(title, false, body)
}

pub fn error(text: &str) -> String {
    let text = escape(text);
    let body = render(include_str!("templates/error.html"), &json!({"text": text}));
    page("That didn't work", &body)
}

/// For someone who didn't come from a launcher.
pub fn not_signed_in() -> String {
    let body = render(include_str!("templates/not-signed-in.html"), &json!({}));
    page("That didn't work", &body)
}

/// For a launcher on another computer.
pub fn code(code: &str) -> String {
    let (code, minutes) = (escape(code), CODE_TIME.as_secs() / 60);
    let body = render(
        include_str!("templates/code.html"),
        &json!({"code": code, "minutes": minutes}),
    );
    page("You're signed in", &body)
}

/// Such as "1 account".
fn count(number: u64, one: &str) -> String {
    let more = if number == 1 { "" } else { "s" };
    format!("{number} {one}{more}")
}

/// What's known about a server.
pub struct Numbers {
    /// `None` if it doesn't tell.
    pub accounts: Option<u64>,
    /// Only public ones.
    pub characters: u32,
    /// The day of its last report.
    pub heard: Option<String>,
}

impl std::fmt::Display for Numbers {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if let Some(accounts) = self.accounts {
            write!(f, "{}, ", count(accounts, "account"))?;
        }
        f.write_str(&count(self.characters.into(), "public character"))
    }
}

/// The path of a page below `/servers`, with these parts.
fn path(parts: &[&str]) -> String {
    let mut url = Url::parse("https://site/servers").expect("it's a URL");
    if let Ok(mut path) = url.path_segments_mut() {
        path.extend(parts);
    }
    escape(url.path())
}

pub fn server(
    server: &Server,
    did: &str,
    numbers: &Numbers,
    characters: &[(String, u32)],
    can_hide: bool,
) -> String {
    let rows: Vec<_> = characters
        .iter()
        .map(|(name, level)| {
            let link = path(&[&server.id, "characters", name]);
            let name = escape(name);
            json!({"link": link, "name": name, "level": level})
        })
        .collect();
    let counts = numbers.to_string();
    let (has_heard, day) = match &numbers.heard {
        Some(day) => (true, day.clone()),
        None => (false, String::new()),
    };
    let first = characters.len();
    let has_first = first < numbers.characters as usize;
    let (host, did) = (escape(&server.host), escape(did));
    let hide = if can_hide {
        moderate(&server.id, None, true, "Hide this server")
    } else {
        String::new()
    };
    let body = render(
        include_str!("templates/server.html"),
        &json!({
            "host": host,
            "port": server.port,
            "did": did,
            "numbers": counts,
            "has_heard": has_heard,
            "day": day,
            "has_first": has_first,
            "first": first,
            "rows": rows,
            "hide": hide,
        }),
    );
    page(&escape(&server.name), &body)
}

/// A button for moderators. It's for a whole server without the DID and ID of a `character`.
fn moderate(server: &str, character: Option<(&str, u32)>, hide: bool, label: &str) -> String {
    let (has_character, did, id) = match character {
        Some((did, id)) => (true, escape(did), id),
        None => (false, String::new(), 0),
    };
    render(
        include_str!("templates/moderation-form.html"),
        &json!({
            "server": escape(server),
            "has_character": has_character,
            "did": did,
            "id": id,
            "hide": hide,
            "label": label,
        }),
    )
}

pub fn hide_character(server: &str, did: &str, id: u32) -> String {
    moderate(server, Some((did, id)), true, "Hide this character")
}

/// What's hidden, for moderators. `hidden` has the IDs of servers, and who hid them.
pub fn moderation(
    servers: &[Server],
    hidden: &HashMap<String, String>,
    characters: &[Hidden],
) -> String {
    let server_rows: Vec<_> = servers
        .iter()
        .filter_map(|it| {
            let by = hidden.get(&it.id)?;
            let button = moderate(&it.id, None, false, "Show again");
            let about = if it.host.is_empty() {
                "not listed anymore".into()
            } else {
                format!("{}:{}", escape(&it.host), it.port)
            };
            Some(json!({
                "name": escape(&it.name),
                "about": about,
                "by": escape(by),
                "button": button,
            }))
        })
        .collect();
    let character_rows: Vec<_> = characters
        .iter()
        .map(|it| {
            let (has_name, name) = match &it.name {
                Some(name) => (true, escape(name)),
                None => (false, String::new()),
            };
            let server = escape(server_name(servers, &it.server));
            let about = format!("{server}, of {}", escape(&it.did));
            let button = moderate(&it.server, Some((&it.did, it.id)), false, "Show again");
            json!({
                "has_name": has_name,
                "name": name,
                "about": about,
                "by": escape(&it.by),
                "button": button,
            })
        })
        .collect();
    let body = render(
        include_str!("templates/moderation.html"),
        &json!({
            "character_rows": character_rows,
            "server_rows": server_rows,
        }),
    );
    page_copy("Hidden", true, &body)
}

/// Who's signed in on this site.
pub struct Visitor {
    pub did: String,
    pub handle: Option<String>,
    /// How many characters they have here, also private ones.
    pub characters: u64,
    pub is_moderator: bool,
}

/// `visitor` is nothing if nobody is signed in.
pub fn home(servers: &[(Server, Numbers)], key: &str, visitor: Option<&Visitor>) -> String {
    let rows: Vec<_> = servers
        .iter()
        .enumerate()
        .map(|(index, (server, numbers))| {
            let (host, name) = (escape(&server.host), escape(&server.name));
            let (link, port) = (path(&[&server.id]), server.port);
            let is_local = server.id == "localhost"
                && matches!(server.host.as_str(), "localhost" | "127.0.0.1");
            let is_test = server.name == "gromnie test server";
            let description = if is_local {
                "Run a world on your own machine with the public key from this site. Nothing leaves your computer unless you list it."
            } else if is_test {
                "Our own testing ground, open to anyone with a Bluesky handle. Start the launcher and see what the Zefir lets through."
            } else {
                "Open this server's page to see its public characters."
            };
            let (art_class, art_src) = if is_local || index % 2 == 0 {
                ("feature-art-gate", "/assets/zefir-gate.svg")
            } else {
                ("feature-art-zefir", "/assets/zefir-nobg.png")
            };
            json!({
                "link": link,
                "name": name,
                "host": host,
                "port": port,
                "numbers": numbers.to_string(),
                "art_class": art_class,
                "art_src": art_src,
                "description": description,
            })
        })
        .collect();
    let (signed_in, has_handle, handle, did, characters, moderator) = match visitor {
        Some(visitor) => (
            true,
            visitor.handle.is_some(),
            visitor.handle.as_deref().map(escape).unwrap_or_default(),
            escape(&visitor.did),
            count(visitor.characters, "character"),
            visitor.is_moderator,
        ),
        None => (
            false,
            false,
            String::new(),
            String::new(),
            String::new(),
            false,
        ),
    };
    let body = render(
        include_str!("templates/home.html"),
        &json!({
            "signed_in": signed_in,
            "has_handle": has_handle,
            "handle": handle,
            "did": did,
            "characters": characters,
            "moderator": moderator,
            "servers": rows,
            "key": escape(key),
        }),
    );
    page_with(
        "Zefir — Asheron's Call sign-in",
        "Check it <em>out</em>",
        "Fresh from the green gate. Everything below is live at zefir.treestats.net.",
        signed_in,
        &body,
    )
}

fn server_name<'a>(servers: &'a [Server], id: &'a str) -> &'a str {
    let server = servers.iter().find(|it| it.id == id);
    server.map_or(id, |it| &it.name)
}

/// `address` is where the record is, if everyone can read it. `end` is HTML for the end.
pub fn character(
    server: &str,
    sheet: &Sheet,
    address: Option<&str>,
    day: &str,
    end: &str,
) -> String {
    let rows = |values: &[Value]| -> Vec<serde_json::Value> {
        values
            .iter()
            .map(|it| json!({"name": escape(&it.name), "value": it.value}))
            .collect()
    };
    let skill_rows = |wanted: Advancement| -> Vec<serde_json::Value> {
        sheet
            .skills
            .iter()
            .filter(|it| it.advancement == wanted)
            .map(|it| json!({"name": escape(&it.name), "value": it.value}))
            .collect()
    };
    let (has_title, title) = match &sheet.title {
        Some(title) => (true, escape(title)),
        None => (false, String::new()),
    };
    let [gender, heritage, server] = [&sheet.gender, &sheet.heritage, server].map(escape);
    let (has_address, address) = match address {
        Some(address) => (true, escape(address)),
        None => (false, String::new()),
    };
    let body = render(
        include_str!("templates/character.html"),
        &json!({
            "has_title": has_title,
            "title": title,
            "level": sheet.level,
            "gender": gender,
            "heritage": heritage,
            "server": server,
            "attributes": rows(&sheet.attributes),
            "vitals": rows(&sheet.vitals),
            "specialized": skill_rows(Advancement::Specialized),
            "trained": skill_rows(Advancement::Trained),
            "day": day,
            "has_address": has_address,
            "address": address,
            "end": end,
        }),
    );
    page(&escape(&sheet.name), &body)
}

pub struct Account<'a> {
    pub did: &'a str,
    pub player: &'a Player,
    /// Whether this can also write private records. `None` if it can't write any.
    pub private: Option<bool>,
    /// Whether there can be private records, also of characters that this forgot.
    pub private_left: bool,
    pub characters: &'a [Character],
    pub servers: &'a [Server],
    /// Whether not all choices worked.
    pub unsaved: bool,
    /// Whether not everything could be deleted.
    pub undeleted: bool,
}

pub fn account(account: &Account) -> String {
    let who = escape(account.player.handle.as_deref().unwrap_or(account.did));
    let writable = account.private.is_some();
    let not_writable = account.private.is_none();
    let private = account.private.unwrap_or(false);
    let unsaved = account.unsaved;
    let undeleted = account.undeleted && !account.unsaved;
    let missing = account.private == Some(false);
    let left = account.private_left && account.private != Some(true);
    let options = |chosen: Place| -> Vec<serde_json::Value> {
        Place::ALL
            .into_iter()
            .map(|place| {
                let label = match place {
                    Place::Public => "Public",
                    Place::Private => "Private",
                    Place::Nowhere => "Not uploaded",
                };
                json!({
                    "value": place.name(),
                    "label": label,
                    "selected": place == chosen,
                    "disabled": place == Place::Private && !private,
                })
            })
            .collect()
    };
    let rows: Vec<_> = account
        .characters
        .iter()
        .map(|it| {
            let [name, server, id] = [
                &it.name,
                server_name(account.servers, &it.server),
                &it.server,
            ]
            .map(escape);
            let key = format!("{id}/{}", it.id);
            let can_go = match it.place {
                Place::Public => true,
                Place::Private => private,
                Place::Nowhere => false,
            };
            let waits = can_go && it.record.is_none();
            // Otherwise others don't see it anyway.
            let hidden = it.is_hidden && it.place == Place::Public;
            json!({
                "name": name,
                "server": server,
                "key": key,
                "has_link": it.record.is_some(),
                "waits": waits,
                "hidden": hidden,
                "options": options(it.place),
            })
        })
        .collect();
    let body = render(
        include_str!("templates/account.html"),
        &json!({
            "who": who,
            "unsaved": unsaved,
            "undeleted": undeleted,
            "writable": writable,
            "not_writable": not_writable,
            "none": rows.is_empty(),
            "rows": rows,
            "new_options": options(account.player.new),
            "missing": missing,
            "left": left,
        }),
    );
    page_copy("Your characters", true, &body)
}

/// Ask for the player's handle. `error` is what went wrong with it before. Without a
/// `request`, it's for this site itself.
pub fn sign_in(
    request: Option<&Request>,
    handle: &str,
    publish: bool,
    error: Option<&str>,
) -> String {
    let (has_error, error) = match error {
        Some(error) => (true, escape(error)),
        None => (false, String::new()),
    };
    let handle = escape(handle);
    let here = request.is_some();
    let title = if here { "Sign in to play" } else { "Sign in" };
    let (port, challenge, elsewhere) = match request {
        Some(request) => (request.port, escape(&request.challenge), request.elsewhere),
        None => (0, String::new(), false),
    };
    let body = render(
        include_str!("templates/sign-in.html"),
        &json!({
            "request": here,
            "has_error": has_error,
            "error": error,
            "handle": handle,
            "port": port,
            "challenge": challenge,
            "elsewhere": elsewhere,
            "publish": publish,
        }),
    );
    page(title, &body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_fills_the_template() {
        let html = page("Title", "<p>{body}</p>");
        assert!(html.starts_with("<!doctype html>\n<"), "{html}");
        assert!(html.contains("<title>Title</title>"), "{html}");
        assert!(html.contains("<h1>Title</h1>"), "{html}");
        assert!(html.contains("<p>{body}</p>"), "{html}");
        assert!(html.contains(include_str!("templates/page.css").trim_end()));
        assert!(html.ends_with("</html>\n"), "{html}");
    }

    #[test]
    fn a_page_says_if_its_list_is_cut() {
        let here = Server {
            id: "here".into(),
            name: "Here".into(),
            host: "a".into(),
            port: 1,
            record_key: None,
            is_built_in: true,
        };
        let listed = [("Ann".into(), 2), ("Bob".into(), 1)];
        for (characters, is_cut) in [(2, false), (3, true)] {
            let numbers = Numbers {
                accounts: Some(1),
                characters,
                heard: None,
            };
            let page = server(&here, "did:web:a", &numbers, &listed, false);
            assert_eq!(page.contains("the first 2"), is_cut, "{page}");
            assert!(page.contains("1 account,"), "{page}");
        }
    }
}
