use std::{env, path::PathBuf};

use anyhow::{Context, Result, bail, ensure};
use tokio::{net::TcpListener, signal::unix, sync::Semaphore};
use zefir::{
    App,
    characters::Characters,
    keys::Keys,
    logins::Logins,
    moderation,
    oauth::Atproto,
    registering::MAX_CHALLENGES,
    router,
    servers::{self, Servers},
    sessions::Sessions,
};

#[tokio::main]
async fn main() -> Result<()> {
    let host = env::var("PUBLIC_HOST").context("PUBLIC_HOST isn't set")?;
    let port = env::var("PORT").unwrap_or_else(|_| "5000".into());
    let data = PathBuf::from(env::var_os("DATA_DIR").context("DATA_DIR isn't set")?);

    let servers = servers::read(include_str!("../servers.json"))?;
    let servers = Servers::open(&data.join("servers.db"), servers)?;
    let args: Vec<_> = env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [] => {}
        // The service can be running.
        ["remove-server", id] => {
            ensure!(servers.remove(id)?, "there's no server with the ID {id}");
            println!("removed {id}");
            return Ok(());
        }
        _ => bail!("usage: zefir [remove-server ID]"),
    }

    let keys = Keys::open(&data.join("keys.json"))?;
    println!("the public key for tickets is {}", keys.tickets.public());
    let sign_in = Atproto::new(&host, keys.client)?;
    let moderators = moderation::read(&env::var("MODERATORS").unwrap_or_default())?;
    let app = App {
        metadata: sign_in.metadata()?,
        sign_in,
        host: host.clone(),
        servers,
        allow_private: env::var_os("ALLOW_PRIVATE_SERVERS").is_some(),
        challenges: Semaphore::new(MAX_CHALLENGES),
        ticket_key: keys.tickets,
        logins: Logins::default(),
        sessions: Sessions::open(&data.join("sessions.db"))?,
        visits: Sessions::open(&data.join("visits.db"))?,
        characters: Characters::open(&data.join("characters.db"))?,
        moderators,
    };

    let listener = TcpListener::bind(format!("0.0.0.0:{port}")).await?;
    let bound_port = listener.local_addr()?.port();
    println!("view the site at {}", site_url(&host, bound_port));
    let mut stop = unix::signal(unix::SignalKind::terminate())?;
    axum::serve(listener, router(app))
        .with_graceful_shutdown(async move {
            stop.recv().await;
        })
        .await?;
    Ok(())
}

/// Where a browser can open the running site.
fn site_url(host: &str, bound_port: u16) -> String {
    for local in ["localhost", "127.0.0.1", "[::1]"] {
        if host == local {
            return format!("http://{local}:{bound_port}");
        }
        if host
            .strip_prefix(local)
            .is_some_and(|rest| rest.starts_with(':'))
        {
            return format!("http://{host}");
        }
    }
    format!("https://{host}")
}

#[cfg(test)]
mod tests {
    use super::site_url;

    #[test]
    fn says_where_to_view_the_site() {
        assert_eq!(site_url("localhost", 5001), "http://localhost:5001");
        assert_eq!(site_url("localhost:5001", 5001), "http://localhost:5001");
        assert_eq!(site_url("127.0.0.1:8080", 5001), "http://127.0.0.1:8080");
        assert_eq!(site_url("[::1]", 5001), "http://[::1]:5001");
        assert_eq!(site_url("[::1]:5001", 5001), "http://[::1]:5001");
        assert_eq!(
            site_url("zefir.treestats.net", 5001),
            "https://zefir.treestats.net"
        );
    }
}
