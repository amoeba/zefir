// Unit tests for the launcher helpers, without any live network or credentials.
// Run with `npm test` (which runs `node --test launcher.test.mjs`).

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

import {
  ConfigError,
  challengeFor,
  configFromEnv,
  hasLoggedInOutput,
  newSecret,
  parseSession,
  parseTicket,
  redact,
  signInUrl,
  startCallbackServer,
  testClientEnv,
} from './launcher.mjs';

test('secrets are 32 random bytes as base64url without padding', () => {
  const secret = newSecret();
  assert.match(secret, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(Buffer.from(secret, 'base64url').length, 32);
  assert.notEqual(newSecret(), secret);
});

test('challenge is base64url(SHA-256(secret))', () => {
  const secret = 'secret';
  const expected = crypto
    .createHash('sha256')
    .update('secret')
    .digest('base64url');
  assert.equal(challengeFor(secret), expected);
  assert.equal(challengeFor(secret).length, 43);
  assert.doesNotMatch(challengeFor(secret), /=/);
});

test('sign-in URL carries the port and challenge', () => {
  const url = new URL(signInUrl('https://zefir.treestats.net/', 43210, 'abc'));
  assert.equal(url.origin, 'https://zefir.treestats.net');
  assert.equal(url.pathname, '/sign-in');
  assert.equal(url.searchParams.get('port'), '43210');
  assert.equal(url.searchParams.get('challenge'), 'abc');
  assert.throws(() => signInUrl('https://zefir.treestats.net', 80, 'abc'), /port/);
});

test('callback listener captures a code on a port >= 1024', async () => {
  const callback = await startCallbackServer({ timeoutMs: 5000 });
  try {
    assert.ok(callback.port >= 1024 && callback.port <= 65535);
    const ignored = await fetch(new URL('/favicon.ico', callback.url));
    assert.equal(ignored.status, 404);
    const response = await fetch(`${callback.url}?code=ABCD-EFGH`);
    assert.equal(response.status, 200);
    assert.deepEqual(await callback.result, { code: 'ABCD-EFGH', error: null });
  } finally {
    await callback.close();
  }
});

test('callback listener captures an error', async () => {
  const callback = await startCallbackServer({ timeoutMs: 5000 });
  try {
    await fetch(`${callback.url}?error=refused`);
    assert.deepEqual(await callback.result, { code: null, error: 'refused' });
  } finally {
    await callback.close();
  }
});

test('callback listener times out', async () => {
  const callback = await startCallbackServer({ timeoutMs: 50 });
  try {
    await assert.rejects(callback.result, /timed out/);
  } finally {
    await callback.close();
  }
});

test('config comes from the environment with sane defaults', () => {
  const config = configFromEnv({
    ZEFIR_E2E_PASSWORD: 'pw',
    TEST_CLIENT: '/bin/test-client',
  });
  assert.deepEqual(config, {
    site: 'https://zefir.treestats.net',
    handle: 'zefir-e2e.pds.treestats.net',
    password: 'pw',
    server: 'server.treestats.net',
    account: 'zefir-e2e',
    testClient: '/bin/test-client',
  });
  const custom = configFromEnv({
    ZEFIR_SITE: 'http://localhost:8080/',
    ZEFIR_E2E_HANDLE: 'someone.example',
    ZEFIR_E2E_PASSWORD: 'pw',
    ZEFIR_E2E_SERVER: 'play.example.org:9000',
    ZEFIR_E2E_ACCOUNT: 'player',
    TEST_CLIENT: './test-client',
  });
  assert.equal(custom.site, 'http://localhost:8080');
  assert.equal(custom.handle, 'someone.example');
  assert.equal(custom.server, 'play.example.org:9000');
  assert.equal(custom.account, 'player');
});

test('the identifier may be a handle or a DID, and is trimmed', () => {
  const base = { ZEFIR_E2E_PASSWORD: 'pw', TEST_CLIENT: '/bin/test-client' };
  const did = configFromEnv({ ...base, ZEFIR_E2E_HANDLE: ' did:plc:fg3cijclxy5cuwtrwkvp5xpc ' });
  assert.equal(did.handle, 'did:plc:fg3cijclxy5cuwtrwkvp5xpc');
  assert.throws(
    () => configFromEnv({ ...base, ZEFIR_E2E_HANDLE: 'two words' }),
    /ZEFIR_E2E_HANDLE/,
  );
});

test('config errors are clear and never echo the password', () => {
  assert.throws(
    () => configFromEnv({ TEST_CLIENT: '/bin/test-client' }),
    (error) => error instanceof ConfigError && /ZEFIR_E2E_PASSWORD/.test(error.message),
  );
  assert.throws(
    () => configFromEnv({ ZEFIR_E2E_PASSWORD: 'hunter2-secret' }),
    (error) =>
      error instanceof ConfigError &&
      /TEST_CLIENT/.test(error.message) &&
      !error.message.includes('hunter2-secret'),
  );
});

test('session JSON is checked', () => {
  const good = { session: 'tok', did: 'did:plc:abc', handle: 'me.example' };
  assert.deepEqual(parseSession(good), good);
  assert.deepEqual(parseSession({ session: 'tok', did: 'did:plc:abc' }), {
    session: 'tok',
    did: 'did:plc:abc',
    handle: null,
  });
  const leak = 'session-secret-value';
  const bad = [
    null,
    {},
    { session: '', did: 'did:plc:abc' },
    { session: leak, did: 'not-a-did' },
    { session: leak, did: 'did:plc:abc', handle: 3 },
  ];
  for (const json of bad) {
    assert.throws(() => parseSession(json), (error) => !String(error.message).includes(leak));
  }
});

test('ticket JSON is checked and secrets stay out of errors', () => {
  const server = { did: 'did:web:s', id: 's', name: 'Test', host: 'game.example', port: 9000 };
  assert.deepEqual(parseTicket({ ticket: 'T', server }), { ticket: 'T', server });
  for (const port of [0, 70000, '9000', undefined]) {
    assert.throws(() =>
      parseTicket({ ticket: 'SECRET-TICKET', server: { ...server, port } }),
    );
  }
  assert.throws(
    () => parseTicket({ ticket: 'SECRET-TICKET', server: { ...server, host: '' } }),
    (error) => !String(error.message).includes('SECRET-TICKET'),
  );
  assert.throws(() => parseTicket({ server }), /ticket/);
});

test('test-client environment carries the ticket contract and no extra secrets', () => {
  const server = { did: 'did:web:s', id: 's', name: 'Test', host: 'server.treestats.net', port: 9000 };
  const env = testClientEnv('TICKET', server, 'zefir-e2e', { PATH: '/usr/bin' });
  assert.deepEqual(env, {
    PATH: '/usr/bin',
    SERVER: 'server.treestats.net:9000',
    ACCOUNT: 'zefir-e2e',
    TICKET: 'TICKET',
    LOGIN_ONLY: '1',
  });
  assert.equal(env.ZEFIR_E2E_PASSWORD, undefined);
});

test('logged-in output requires the roster line and no failure', () => {
  assert.ok(
    hasLoggedInOutput('Logged in — characters on account "zefir-e2e":\n  Hero (level 1)\n'),
  );
  assert.ok(!hasLoggedInOutput('connecting...'));
  assert.ok(!hasLoggedInOutput('FAILED: Logged in but something broke'));
});

test('redaction removes passwords, tokens and sensitive query parameters', () => {
  const ticket = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJkaWQ6cGxjOmFiYyJ9.c2lnbmF0dXJlLWhlcmU';
  const password = 'correct horse battery staple';
  const session = 'sess-1234567890';
  const text = [
    `password: ${password}`,
    `Authorization: Bearer ${session}`,
    `ticket=${ticket}`,
    'https://zefir.treestats.net/callback?code=ABCD-EFGH&state=xyz&request_uri=opaque',
    '<p>harmless</p>',
  ].join('\n');
  const redacted = redact(text, [password, session, ticket]);
  for (const secret of [password, session, ticket, 'ABCD-EFGH', 'opaque']) {
    assert.ok(!redacted.includes(secret), `leaked ${secret}: ${redacted}`);
  }
  assert.ok(redacted.includes('<p>harmless</p>'));
  assert.ok(!redact(`password: ${password}`).includes(password), 'known field names redact too');
  assert.ok(!redact('Bearer abc.def.ghi').includes('abc.def.ghi'));
});
