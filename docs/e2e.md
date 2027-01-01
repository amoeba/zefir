# Live end-to-end login test

[`e2e/`](../e2e) signs a test account in to the deployed
<https://zefir.treestats.net> through its real AT Protocol provider
(`pds.treestats.net`), gets a login ticket for the test game server
(`server.treestats.net:9000`), and logs in with that ticket using
`gromnie-server-test-client`. It runs daily in GitHub Actions
([`.github/workflows/e2e.yml`](../.github/workflows/e2e.yml)) and on demand with
`workflow_dispatch`.

## What it covers

The script acts as Zefir's launcher, so it exercises every live leg:

1. Makes a random 32-byte secret and its base64url SHA-256 challenge, and listens on
   `127.0.0.1:PORT` (port ≥ 1024) for the browser's callback.
2. Opens `GET {ZEFIR_SITE}/sign-in?port=PORT&challenge=CHALLENGE` in headless Chromium and
   fills in the test account's handle (`input[name="handle"]`; a DID works there too).
3. Signs in at the provider's OAuth page (handle or DID, and password) and accepts its consent
   screen, including its checkboxes. These steps run in the browser, not with a plain HTTP
   client, because the provider requires the browser's fetch-metadata headers.
4. Waits for Zefir to redirect the browser to
   `http://127.0.0.1:PORT/?code=CODE` (or `?error=refused|failed`).
5. Trades `{"code", "secret"}` at `POST /session` for a session.
6. Requests a ticket at `POST /ticket` with `Authorization: Bearer SESSION` and
   `{"server": "server.treestats.net", "account": "zefir-e2e", "create": true}`. This
   **creates and uses the `zefir-e2e` account on the test server** if it does not exist yet.
7. Runs `gromnie-server-test-client` with `SERVER=host:port`, `ACCOUNT=zefir-e2e`,
   `TICKET=<signed ticket>` and `LOGIN_ONLY=1`, and asserts that it exits 0 and prints the
   logged-in character roster.

The password, session token, and ticket are never printed. On failure the job uploads
`e2e-failure` with a screenshot (`failure.png`, where the password field stays masked), the
page HTML (`failure.html`), and a summary (`failure.txt`); obvious secrets are redacted from
the HTML and text.

## The one required secret

Add the repository secret **`ZEFIR_E2E_PASSWORD`** under Settings → Secrets and variables →
Actions. It is the password of the test account `drudge.pds.treestats.net`
(DID `did:plc:cmmrmkuarp5krum2ykk2q5j6`) on `pds.treestats.net`. That account already
exists on the provider and its domain is covered by the provider's TLS certificate. (The
handle is only the provider login; the game account the ticket is for is `zefir-e2e` on
`server.treestats.net`.)

Optional repository **variables** override the script's defaults:

| Variable | Default | Purpose |
| --- | --- | --- |
| `ZEFIR_SITE` | `https://zefir.treestats.net` | Zefir site to test |
| `ZEFIR_E2E_HANDLE` | `drudge.pds.treestats.net` | Test account handle **or DID**; used in both Zefir's handle form and the provider's login |
| `ZEFIR_E2E_SERVER` | `server.treestats.net` | Server name, DID, or `host:port` for the ticket |
| `ZEFIR_E2E_ACCOUNT` | `zefir-e2e` | Account to create/use on that server |

If `ZEFIR_E2E_PASSWORD` is missing, the workflow fails at its first step with a clear
message instead of running the test.

### Handle or DID

`ZEFIR_E2E_HANDLE` takes either the account's handle or its DID, and the script uses the same
value for Zefir's handle field and for the provider's login identifier. The default is the
handle `drudge.pds.treestats.net`, whose domain `pds.treestats.net` covers with its TLS
certificate. Zefir resolves a handle by fetching `https://<handle>/.well-known/atproto-did`;
if that lookup ever fails (the error is "Couldn't reach the provider of that handle"), set
`ZEFIR_E2E_HANDLE` to the account's DID instead: Zefir accepts a DID in its handle field and
resolves it through `plc.directory`, and the PDS accepts a DID as the login identifier. The
test account's DID is `did:plc:cmmrmkuarp5krum2ykk2q5j6`.

For example, as a repository variable:

```
ZEFIR_E2E_HANDLE=did:plc:cmmrmkuarp5krum2ykk2q5j6
```

## The gromnie test client

The last leg expects `gromnie-server-test-client` to support the ticket-login environment
contract: `TICKET` (log in with the signed ticket instead of `PASSWORD`) and `LOGIN_ONLY=1`
(exit successfully after receiving the character roster). That support comes from a
separate PR in [amoeba/gromnie](https://github.com/amoeba/gromnie). The workflow checks out
gromnie's `main` and fails with a clear message if the client does not have the contract
yet.

## Running it locally

You need the test account's password, Node.js 20 or newer, Chromium, and a built test client:

```bash
# Build the gromnie test client from its checkout (the binary is `test-client`).
cargo build --release --manifest-path ~/src/amoeba/gromnie/Cargo.toml \
  -p gromnie-server-test-client

cd e2e
npm ci
npx playwright install chromium   # add --with-deps on Linux without Chromium's libraries

# Set the password without putting it in this repo or in shell history.
read -rsp 'Test account password: ' ZEFIR_E2E_PASSWORD; echo
export ZEFIR_E2E_PASSWORD
export TEST_CLIENT=~/src/amoeba/gromnie/target/release/test-client

# Optional overrides (defaults shown):
# export ZEFIR_SITE=https://zefir.treestats.net
# export ZEFIR_E2E_HANDLE=drudge.pds.treestats.net
# export ZEFIR_E2E_SERVER=server.treestats.net
# export ZEFIR_E2E_ACCOUNT=zefir-e2e

npm test
```

Without the password or test client you can still run the helper unit tests, which cover
secret/challenge generation, the localhost callback listener, response validation, the test
client environment, and redaction:

```bash
cd e2e
npm run test:unit
```

## Rotating the test account's password

The password is only ever in GitHub's secret store (and your local environment when running
the test by hand); it is never in this repository.

1. Reset the password on the PDS host (Dokku app `pds`):

   ```bash
   docker exec pds.web.1 goat pds admin account reset-password drudge.pds.treestats.net
   ```

   It prints a new temporary password. Use it as the secret value, or sign in at
   <https://pds.treestats.net/account> with it to set your own.
2. Update the secret:

   ```bash
   gh secret set ZEFIR_E2E_PASSWORD -R amoeba/zefir
   ```

3. Run the **E2E login** workflow with **Run workflow** to confirm the new password works.

If the account is ever recreated, point the `ZEFIR_E2E_HANDLE` variable at its handle or DID
and update the secret.
