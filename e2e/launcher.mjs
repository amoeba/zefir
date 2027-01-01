// Helpers that act like Zefir's launcher: make a secret, listen on localhost for the
// browser's callback, and trade its result for a session and a ticket. Kept apart from
// the browser code so they can be tested without the network.

import crypto from 'node:crypto';
import http from 'node:http';
import { once } from 'node:events';

export const DEFAULTS = {
  site: 'https://zefir.treestats.net',
  handle: 'zefir-e2e.pds.treestats.net',
  server: 'server.treestats.net',
  account: 'zefir-e2e',
};

export const TIMEOUT_MS = 60_000;

export class ConfigError extends Error {}

/** Read the test's configuration from the environment, without echoing secrets. */
export function configFromEnv(env = process.env) {
  const password = env.ZEFIR_E2E_PASSWORD ?? '';
  if (!password) {
    throw new ConfigError(
      'ZEFIR_E2E_PASSWORD is required: set it to the password of the test account, or add it ' +
        'as a GitHub secret for the workflow.',
    );
  }
  const testClient = env.TEST_CLIENT ?? '';
  if (!testClient) {
    throw new ConfigError(
      'TEST_CLIENT is required: set it to the path of a built gromnie-server-test-client ' +
        '(the `test-client` binary).',
    );
  }
  const site = stripSlash(env.ZEFIR_SITE || DEFAULTS.site);
  let parsed;
  try {
    parsed = new URL(site);
  } catch {
    throw new ConfigError(`ZEFIR_SITE is not a valid URL: ${site}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ConfigError('ZEFIR_SITE must be an http or https URL');
  }
  const account = env.ZEFIR_E2E_ACCOUNT || DEFAULTS.account;
  if (!account) {
    throw new ConfigError('ZEFIR_E2E_ACCOUNT must not be empty');
  }
  const handle = (env.ZEFIR_E2E_HANDLE || DEFAULTS.handle).trim();
  if (!handle || /\s/.test(handle)) {
    throw new ConfigError('ZEFIR_E2E_HANDLE must be a handle or a DID, with no spaces');
  }
  return {
    site,
    handle,
    password,
    server: env.ZEFIR_E2E_SERVER || DEFAULTS.server,
    account,
    testClient,
  };
}

function stripSlash(site) {
  return site.replace(/\/+$/, '');
}

/** A fresh 32-byte secret, base64url without padding. */
export function newSecret() {
  return crypto.randomBytes(32).toString('base64url');
}

/** base64url without padding of the secret's SHA-256, as `/sign-in` expects. */
export function challengeFor(secret) {
  return crypto.createHash('sha256').update(secret).digest('base64url');
}

/** The URL that opens Zefir's sign-in page for a launcher. */
export function signInUrl(site, port, challenge) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`port must be an integer from 1024 to 65535, got ${port}`);
  }
  const url = new URL('/sign-in', stripSlash(site) + '/');
  url.searchParams.set('port', String(port));
  url.searchParams.set('challenge', challenge);
  return url.toString();
}

/**
 * Listen on 127.0.0.1 for the browser's redirect from Zefir's `/callback`.
 * Resolves with `{code}` or `{error}`, or rejects after `timeoutMs`.
 */
export async function startCallbackServer({ timeoutMs = TIMEOUT_MS } = {}) {
  let settle;
  const result = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });
  // Avoid an unhandled rejection if the caller checks the promise later.
  result.catch(() => {});

  let done = false;
  let timer;
  const server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }
    if (req.method !== 'GET' || (url.pathname !== '/' && url.pathname !== '')) {
      res.writeHead(404);
      res.end();
      return;
    }
    const code = url.searchParams.get('code');
    const error = url.searchParams.get('error');
    if (!code && !error) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('missing code');
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(
      '<!doctype html><meta charset="utf-8"><title>Zefir E2E</title>' +
        '<p>Signed in. You can close this window.</p>',
    );
    if (!done) {
      done = true;
      clearTimeout(timer);
      settle.resolve({ code, error });
    }
  });

  // Ephemeral ports are above 1024 in practice, but `/sign-in` insists on it.
  let port;
  for (let attempt = 0; attempt < 5; attempt++) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    port = server.address().port;
    if (port >= 1024) break;
    await new Promise((resolve) => server.close(resolve));
  }
  if (port < 1024) {
    server.close();
    throw new Error(`could not listen on a port >= 1024 (got ${port})`);
  }

  timer = setTimeout(() => {
    if (!done) {
      done = true;
      settle.reject(
        new Error(
          `timed out after ${timeoutMs / 1000}s waiting for the callback on ` +
            `http://127.0.0.1:${port}/`,
        ),
      );
    }
  }, timeoutMs);
  timer.unref?.();

  return {
    port,
    url: `http://127.0.0.1:${port}/`,
    result,
    close: () => {
      clearTimeout(timer);
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Check the JSON from `POST /session` and return it. Never include the token in errors. */
export function parseSession(json) {
  if (!json || typeof json !== 'object') {
    throw new Error('POST /session did not return a JSON object');
  }
  const { session, did, handle } = json;
  if (typeof session !== 'string' || !session) {
    throw new Error('POST /session did not return a session token');
  }
  if (typeof did !== 'string' || !did.startsWith('did:')) {
    throw new Error('POST /session did not return a DID');
  }
  if (handle != null && typeof handle !== 'string') {
    throw new Error('POST /session returned a handle that is not a string or null');
  }
  return { session, did, handle: handle ?? null };
}

/** Check the JSON from `POST /ticket` and return it. Never include the ticket in errors. */
export function parseTicket(json) {
  if (!json || typeof json !== 'object') {
    throw new Error('POST /ticket did not return a JSON object');
  }
  const { ticket, server } = json;
  if (typeof ticket !== 'string' || !ticket) {
    throw new Error('POST /ticket did not return a ticket');
  }
  if (!server || typeof server !== 'object') {
    throw new Error('POST /ticket did not return the server');
  }
  const { did, id, name, host, port } = server;
  if (typeof did !== 'string' || !did) {
    throw new Error('POST /ticket returned a server without a DID');
  }
  if (typeof id !== 'string' || !id) {
    throw new Error('POST /ticket returned a server without an id');
  }
  if (typeof name !== 'string' || !name) {
    throw new Error('POST /ticket returned a server without a name');
  }
  if (typeof host !== 'string' || !host) {
    throw new Error('POST /ticket returned a server without a host');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('POST /ticket returned a server without a valid port');
  }
  return { ticket, server: { did, id, name, host, port } };
}

/**
 * The environment for gromnie-server-test-client when logging in with a signed ticket.
 * `base` should only hold variables the client needs (PATH, HOME, RUST_LOG), never the
 * Zefir password or other test secrets.
 */
export function testClientEnv(ticket, server, account, base = {}) {
  return {
    ...base,
    SERVER: `${server.host}:${server.port}`,
    ACCOUNT: account,
    TICKET: ticket,
    LOGIN_ONLY: '1',
  };
}

/** The test client's output after it logged in with the ticket and got the roster. */
export function hasLoggedInOutput(output) {
  return /logged in\b/i.test(output) && !/\bFAILED\b/.test(output);
}

const JWT = /[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{8,}/g;
const BEARER = /(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi;
const SENSITIVE_PARAM =
  /([?&](?:code|secret|ticket|session|request_uri|state|access_token|refresh_token)=)[^&\s"'<>]+/gi;
const SENSITIVE_FIELD =
  /((?:password|secret|ticket|session)\s*[=:]\s*)[^\s&"',;}]+/gi;

/**
 * Remove obvious secrets from text that may be printed or saved as an artifact.
 * `secrets` holds the strings that must never appear (password, session, ticket, ...).
 */
export function redact(text, secrets = []) {
  let out = String(text);
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) {
      out = out.split(secret).join('[redacted]');
    }
  }
  return out
    .replace(JWT, '[redacted-token]')
    .replace(BEARER, '$1[redacted]')
    .replace(SENSITIVE_PARAM, '$1[redacted]')
    .replace(SENSITIVE_FIELD, '$1[redacted]');
}
