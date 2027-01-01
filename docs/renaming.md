# Renaming Zefir

The service was called **Asheron's Call sign-in** (`ac.treestats.net`, NSIDs
`net.treestats.ac.*`) until 2027-01-01, when it became **Zefir**
(`zefir.treestats.net`, NSIDs `net.treestats.zefir.*`). This is everything that
rename touched, in the order to do it again if the name changes a second time.

Say the new name is `<name>`, its host is `<name>.treestats.net`, and its NSID
prefix is `net.treestats.<name>.`. Nothing in the old name is special: records
under old NSIDs stay in players' repos and on the lexicon account, but the new
service doesn't read or write them.

## 1. DNS (Cloudflare zone `treestats.net`)

| Type | Name | Value | Proxy |
| --- | --- | --- | --- |
| A | `<name>` | `192.236.245.160` | DNS only |
| TXT | `_lexicon.<name>` | `did=did:plc:ug7f57scdl77pqb36iu6tpd3` | DNS only |

The TXT record lets providers find the permission set for `net.treestats.<name>.*`
(the lexicon account is the same `did:plc:ug7f57scdl77pqb36iu6tpd3` for every name;
its handle is `lexicon.treestats.net`, which doesn't mention the service name on purpose).
If the lexicon account's handle ever changes too, add a TXT record for the new handle's
`_atproto.` name pointing at the same DID.

## 2. Permission-set record (lexicon account)

Sign in as `lexicon.treestats.net` (DID `did:plc:ug7f57scdl77pqb36iu6tpd3`) on
`pds.treestats.net`, then `com.atproto.repo.putRecord` with:

- collection `com.atproto.lexicon.schema`
- rkey `net.treestats.<name>.authCharacters`
- value: `"id": "net.treestats.<name>.authCharacters"`, `"lexicon": 1`,
  `"$type": "com.atproto.lexicon.schema"`, and `defs.main` a `permission-set` whose
  `permissions` name `net.treestats.<name>.character` and the space
  `net.treestats.<name>.private` (copy the `net.treestats.zefir.authCharacters` record
  from that repo and change every `zefir` to `<name>`).

Leave the old record in place. If the new one is missing, sign-in still works: providers
fall back to asking for each permission separately with their own wording.

## 3. Zefir repo (`amoeba/zefir`, this repo)

- `Cargo.toml`: `name = "<name>"` (the library and binary crate names).
- `Dockerfile`: the `COPY --from=builder /src/target/release/<name> /<name>` line and
  the `CMD ["/<name>"]` line.
- `src/oauth.rs`: `CHARACTERS`, `PUBLISH`, the space scope string, `SPACE`, and the
  `client_name` (currently `Zefir — Asheron's Call sign-in`). Its unit test
  `the_names_zefir_asks_for_are_ours` asserts the exact strings.
- `src/pages.rs`: the page title (`page("Zefir — Asheron's Call sign-in", &body)`) and
  any prose that names the service.
- `tests/service.rs`: the client-metadata `#<name>` assertion at the callback.
- `README.md`: title, host, record types, Dokku app name (`docker exec <name>.web.1 /<name> remove-server ID`),
  permission-set section. Rename the GitHub repo if you want the URL to match.

`.github/workflows/ci.yml` builds `ghcr.io/<owner>/<repo>:latest` and the commit's
short-SHA tag, so the image follows the repo name, but the `Deploy` job still names the
Dokku app `zefir` and the image `ghcr.io/amoeba/zefir` by hand: change both to `<name>`
and `<repo>` when renaming. The VPS pulls that image
(`dokku git:from-image <name> ghcr.io/amoeba/<repo>:latest`), and the package must be
public (GitHub → Packages → the package → visibility) or the VPS needs a registry login.
Pushing to the old repo name's package leaves the old `:latest` behind; Dokku keeps
running whatever it last pulled until it pulls the new name.

## 4. Gromnie repo (`amoeba/gromnie`)

Record types and the service's signature key ID live there:

- `crates/gromnie-server-sheets/src/lib.rs`: `COLLECTION` (`net.treestats.<name>.character`),
  `SIGNATURE_TYPE` (`net.treestats.<name>.signature`), `KEY_ID` (`<name>`), and any doc
  comments with the host.
- `crates/gromnie-server-sheets/src/registration.rs`: `TYPE`
  (`net.treestats.<name>.registration`) and the host in its doc comment.
- `crates/gromnie-server-sheets/src/reports.rs`: `TYPE` (`net.treestats.<name>.report`).
- `crates/gromnie-server/src/setup.rs`: `SITE` (`https://<name>.treestats.net`), its
  help text, and the `parse_url` error text.
- `crates/gromnie-server/src/config.rs`: the `https://<name>.treestats.net` example in
  the `Listing.url` doc comment.
- `docs/server/experiments.md`, `docs/server/mechanics.md`,
  `experiments/game-server/README.md`: hosts, record types, the sign-in service links
  (`https://github.com/amoeba/<name>`), and the status row.
- `experiments/atproto`: `src/profile.rs` (`COLLECTION`, `SIGNATURE_TYPE`, `KEY_ID`),
  `src/bin/publish.rs` (`other` record type), `tests/profile.rs`, `tests/server.rs`
  (key ID fragment and scope literal), `README.md`.

Then bump the gromnie git dependency in this repo's `Cargo.toml` (`gromnie-server-core`
and `gromnie-server-sheets`) to the merge commit of that gromnie change and refresh
`Cargo.lock` (`cargo update -p gromnie-server-core -p gromnie-server-sheets`). The two
must move together: the service writes records under this repo's NSIDs, and the server
checks sheets against gromnie's.

`gromnie-server` has `SITE` as its default listing site, so a server built from the new
gromnie looks for `https://<name>.treestats.net` unless its config names another.

## 5. Alembic repo (`amoeba/alembic`)

- `crates/identity/src/sign_in.rs`: `DEFAULT_SITE` (`https://<name>.treestats.net`).
- `crates/wall/README.md`: the sign-in website link.
- `docs/book/signing-in.md`: the default website URL.

## 6. Dokku app on `znc.treestats.net`

Create the new app (the old one can stay as a backup). The image is built by GitHub
Actions and published as `ghcr.io/amoeba/<repo>:latest` (public package), and Dokku
pulls it — the VPS doesn't build:

```bash
ssh dokku@znc.treestats.net git:from-image <name> ghcr.io/amoeba/<repo>:latest
```

The `Deploy` job in `.github/workflows/ci.yml` runs the same command after each push to
`main`, with the image's short-SHA tag, and names the Dokku app `zefir` and the image
`ghcr.io/amoeba/zefir` explicitly (see section 3). `DOKKU_HOST` and
`DOKKU_SSH_PRIVATE_KEY` stay as they are for a new app on the same host; the key's
comment is `github-actions-zefir`.

The one-time app setup is in [the README](../README.md#deploy) with `<name>` in place
of `zefir`; `PUBLIC_HOST` must be `<name>.treestats.net`. Run
`dokku letsencrypt:enable <name>` after the first deploy and check
`https://<name>.treestats.net/client-metadata.json` says `client_id` with the new host.

## What does not carry over

- **Servers** keep their DID only if the host stays; `did:web:<name>.treestats.net:servers:ID`
  changes with the host, so each operator runs `gromnie-server setup` again against the
  new site. Old `servers.db` entries name the old DID and cannot be reused.
- **Character sheets and other records** under the old NSIDs stay in players' repos
  where they were written; the new service reads and writes only the new NSIDs, so
  sheets start fresh there. `characters.db` from the old app can't be reused for the
  same reason (it holds grants for the old collections and records).
- **Keys and sessions** in the old app's `/data`: fresh app means new keys (each server
  trusts the new ones when it registers again), and everyone signs in again either way
  because the host changed.

The 2027-01-01 `ac` → `zefir` rename is the worked example: gromnie PR #758, alembic
PR #172, `amoeba/zefir` commits `4df3f38` and `d6a379d`, and the record
`at://did:plc:ug7f57scdl77pqb36iu6tpd3/com.atproto.lexicon.schema/net.treestats.zefir.authCharacters`.
