// Live end-to-end login test for Zefir.
//
// Acts as Zefir's launcher: makes a secret, listens on 127.0.0.1, opens Zefir's sign-in
// page in headless Chromium, signs in at the AT Protocol provider's OAuth page, waits for
// the localhost callback, trades the code for a session, gets a ticket for the test game
// server, and logs in with that ticket using gromnie-server-test-client.
//
// Configuration: ZEFIR_SITE, ZEFIR_E2E_HANDLE, ZEFIR_E2E_PASSWORD (required),
// ZEFIR_E2E_SERVER, ZEFIR_E2E_ACCOUNT, TEST_CLIENT (required).
// Never prints the password, session token, or ticket.

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

import {
  TIMEOUT_MS,
  redact,
  challengeFor,
  configFromEnv,
  hasLoggedInOutput,
  newSecret,
  parseSession,
  parseTicket,
  signInUrl,
  startCallbackServer,
  testClientEnv,
} from './launcher.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const artifactsDir = path.join(here, 'artifacts');

/** Strings that must never appear in the log or in artifacts. */
const secrets = [];

function log(message) {
  console.log(redact(message, secrets));
}

async function postJson(url, headers, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(
      `POST ${new URL(url).pathname} returned ${response.status} with non-JSON body`,
    );
  }
  if (!response.ok) {
    const why =
      json && typeof json === 'object' && typeof json.error === 'string'
        ? json.error
        : `status ${response.status}`;
    throw new Error(`POST ${new URL(url).pathname} failed: ${redact(why, secrets)}`);
  }
  return json;
}

/** Wait for a click's request and any React transition to settle. */
async function settle(page) {
  await page.waitForLoadState('domcontentloaded', { timeout: TIMEOUT_MS }).catch(() => {});
  await page.waitForTimeout(900);
}

/**
 * Complete the provider's OAuth sign-in and consent screens until the localhost
 * callback fires. The provider is a React app: a username/password form (sometimes
 * handle first, then password) and a consent screen whose checkboxes gate its
 * (initially disabled) Authorize button.
 */
async function completeProviderPages(page, config, callback, secretsList) {
  const deadline = Date.now() + 2 * TIMEOUT_MS;
  let passwordSubmits = 0;
  let lastClick = '';
  let repeats = 0;

  while (Date.now() < deadline) {
    if (callback.settled || page.url().startsWith(callback.url)) return;

    const passwordInput = page
      .locator('input[type="password"], input[name="password"]')
      .first();
    const hasPasswordField = await passwordInput.isVisible().catch(() => false);
    const identifier = page
      .locator('input[name="identifier"], input[name="handle"], input[autocomplete="username"]')
      .first();
    const hasIdentifierField = await identifier.isVisible().catch(() => false);

    if (hasIdentifierField) {
      const readonly = await identifier.getAttribute('readonly').catch(() => null);
      const current = await identifier.inputValue().catch(() => '');
      if (readonly === null && !current) {
        await identifier.fill(config.handle);
      }
    }

    if (hasPasswordField) {
      const current = await passwordInput.inputValue().catch(() => '');
      if (!current) {
        await passwordInput.fill(config.password);
      }
    }

    let pattern;
    if (hasPasswordField) {
      pattern = /^(sign in|log in|continue|next)$/i;
    } else if (hasIdentifierField) {
      // An older provider flow asks for the handle first, then for the password.
      pattern = /^(continue|next|sign in|log in)$/i;
    } else {
      pattern = /^(authorize|allow|approve|accept|confirm|sign in|log in|continue|next|use another account|sign in to an account that is not listed)$/i;
    }

    const button = await findVisibleButton(page, pattern);
    if (!button) {
      await page.waitForTimeout(300);
      continue;
    }

    const consentLike = /authorize|allow|approve|accept/i.test(button.label);
    if (consentLike) {
      // Consent screens gate Authorize behind checkboxes (terms and/or a trust
      // acknowledgement). Tick them before waiting for the button to enable.
      await tickConsentCheckboxes(page);
    }
    if (!(await button.locator.isEnabled().catch(() => false))) {
      await page.waitForTimeout(300);
      continue;
    }

    const signature = hasPasswordField
      ? 'login-form'
      : `${consentLike ? 'consent' : 'button'}:${button.label}`;
    if (signature === lastClick) {
      repeats++;
    } else {
      lastClick = signature;
      repeats = 0;
    }
    if (repeats >= 2) {
      const body = await page.locator('body').innerText().catch(() => '');
      throw new Error(
        `the provider page did not accept "${button.label}": ` +
          redact(firstLines(body, 4), secretsList),
      );
    }
    if (hasPasswordField) {
      passwordSubmits++;
      if (passwordSubmits > 3) {
        throw new Error('the provider login form was submitted more than 3 times');
      }
    }
    await button.locator.click({ timeout: TIMEOUT_MS });
    await settle(page);
  }
  if (callback.settled) return;
  throw new Error('timed out completing the provider sign-in and consent screens');
}

function firstLines(text, count) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, count)
    .join(' | ');
}

/**
 * Find a visible button (enabled or not) whose accessible name matches `pattern`,
 * or the first visible submit button as a fallback.
 */
async function findVisibleButton(page, pattern) {
  const buttons = page.locator('button, input[type="submit"]');
  const count = await buttons.count();
  let fallback = null;
  for (let i = 0; i < count; i++) {
    const locator = buttons.nth(i);
    if (!(await locator.isVisible().catch(() => false))) continue;
    const type = (await locator.getAttribute('type').catch(() => '')) ?? '';
    const label = (
      (await locator.innerText().catch(() => '')) ||
      (await locator.getAttribute('aria-label').catch(() => '')) ||
      (await locator.getAttribute('value').catch(() => '')) ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim();
    if (pattern.test(label)) return { locator, label };
    if (type === 'submit' && !fallback) fallback = { locator, label };
  }
  return fallback;
}

/** Tick every visible, enabled, unchecked checkbox on a consent screen. */
async function tickConsentCheckboxes(page) {
  const boxes = page.getByRole('checkbox');
  const count = await boxes.count().catch(() => 0);
  for (let i = 0; i < count; i++) {
    const box = boxes.nth(i);
    if (!(await box.isVisible().catch(() => false))) continue;
    if (!(await box.isEnabled().catch(() => false))) continue;
    const name = (await box.getAttribute('name').catch(() => '')) ?? '';
    const id = (await box.getAttribute('id').catch(() => '')) ?? '';
    const label =
      (await box.getAttribute('aria-label').catch(() => '')) ??
      (await box.innerText().catch(() => '')) ??
      '';
    if (/remember/i.test(name) || /remember/i.test(id) || /remember/i.test(label)) continue;
    if (await box.isChecked().catch(() => false)) continue;
    await box.check({ timeout: TIMEOUT_MS }).catch(() => {});
    await page.waitForTimeout(100);
  }
}

/** Run gromnie-server-test-client with the signed ticket and LOGIN_ONLY=1. */
function runTestClient(config, ticket, server) {
  return new Promise((resolve) => {
    const safeEnv = {};
    for (const name of ['PATH', 'HOME', 'RUST_LOG', 'NO_COLOR']) {
      if (process.env[name] !== undefined) safeEnv[name] = process.env[name];
    }
    const env = testClientEnv(ticket, server, config.account, safeEnv);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const child = spawn(config.testClient, [], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, TIMEOUT_MS);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({
        code: -1,
        stdout,
        stderr: `${stderr}\ncould not run ${config.testClient}: ${err.message}`,
        timedOut,
      });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

async function saveFailureArtifacts(page, error) {
  await fs.mkdir(artifactsDir, { recursive: true });
  let url = '';
  let title = '';
  let body = '';
  if (page) {
    url = page.url();
    title = await page.title().catch(() => '');
    body = await page.locator('body').innerText().catch(() => '');
    await page
      .screenshot({ path: path.join(artifactsDir, 'failure.png'), fullPage: true })
      .catch(() => {});
    const html = await page.content().catch(() => '');
    await fs.writeFile(path.join(artifactsDir, 'failure.html'), redact(html, secrets));
  }
  const summary = [
    `Error: ${redact(error?.message ?? String(error), secrets)}`,
    `URL: ${redact(url, secrets)}`,
    `Title: ${redact(title, secrets)}`,
    '',
    'Page text:',
    redact(body, secrets).slice(0, 4000),
    '',
  ].join('\n');
  await fs.writeFile(path.join(artifactsDir, 'failure.txt'), summary);
  return {
    url: redact(url, secrets),
    title: redact(title, secrets),
    files: ['failure.png', 'failure.html', 'failure.txt'].map((name) =>
      path.join(artifactsDir, name),
    ),
  };
}

async function main() {
  const config = configFromEnv(process.env);
  secrets.push(config.password);

  const secret = newSecret();
  secrets.push(secret);
  const challenge = challengeFor(secret);
  const callback = await startCallbackServer({ timeoutMs: TIMEOUT_MS });
  callback.settled = false;
  callback.result.then(
    () => {
      callback.settled = true;
    },
    () => {
      callback.settled = true;
    },
  );

  let browser;
  let page;
  try {
    const signIn = signInUrl(config.site, callback.port, challenge);
    log(`Signing in at ${config.site} as ${config.handle} (callback on port ${callback.port})`);

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      locale: 'en-US',
      viewport: { width: 1280, height: 900 },
    });
    context.setDefaultTimeout(TIMEOUT_MS);
    context.setDefaultNavigationTimeout(TIMEOUT_MS);
    page = await context.newPage();
    page.on('dialog', (dialog) => dialog.dismiss().catch(() => {}));

    // Step 1: Zefir's sign-in form for launchers.
    const response = await page.goto(signIn, {
      waitUntil: 'domcontentloaded',
      timeout: TIMEOUT_MS,
    });
    if (!response || !response.ok()) {
      throw new Error(
        `GET ${new URL(signIn).pathname} returned ${response ? response.status() : 'no response'}`,
      );
    }
    const handleInput = page.locator('input[name="handle"]');
    await handleInput.waitFor({ state: 'visible', timeout: TIMEOUT_MS });
    await handleInput.fill(config.handle);
    await page
      .locator('form:has(input[name="handle"]) button')
      .first()
      .click({ timeout: TIMEOUT_MS });
    log('Submitted the handle form.');

    // Zefir POSTs the handle, then redirects (303) to the provider. On failure it
    // stays on /sign-in and shows an error paragraph.
    const siteOrigin = new URL(config.site).origin;
    const deadline = Date.now() + TIMEOUT_MS;
    let zefirError = '';
    let redirected = false;
    while (Date.now() < deadline) {
      const current = new URL(page.url());
      if (current.origin !== siteOrigin || current.pathname !== '/sign-in') {
        redirected = true;
        break;
      }
      const errorText = page.locator('.error').first();
      if (await errorText.isVisible().catch(() => false)) {
        zefirError = (await errorText.innerText().catch(() => '')).trim();
        break;
      }
      await page.waitForTimeout(250);
    }
    if (zefirError) {
      const hint = /provider/i.test(zefirError)
        ? ' If the handle does not resolve, set ZEFIR_E2E_HANDLE to the account\'s DID instead; ' +
          'Zefir accepts a DID in its handle field.'
        : '';
      throw new Error(`Zefir could not start the sign-in: ${zefirError}${hint}`);
    }
    if (!redirected) {
      throw new Error('timed out waiting for Zefir to redirect to the provider');
    }
    log(`Zefir redirected to the provider: ${new URL(page.url()).origin}`);

    // Step 2: the provider's login and consent screens.
    await completeProviderPages(page, config, callback, secrets);

    // Step 3: the browser came back to our listener with the code or error.
    let callbackTimer;
    const { code, error } = await Promise.race([
      callback.result,
      new Promise((_, reject) => {
        callbackTimer = setTimeout(
          () => reject(new Error('timed out waiting for the localhost callback')),
          TIMEOUT_MS,
        );
      }),
    ]).finally(() => clearTimeout(callbackTimer));
    if (code) secrets.push(code);
    if (error) {
      throw new Error(`Zefir sent the launcher an error instead of a code: ${redact(error, secrets)}`);
    }
    if (!code) {
      throw new Error('the callback had neither a code nor an error');
    }
    log('Received the sign-in code on the launcher callback.');

    // Step 4: trade the code and secret for a session.
    const sessionJson = await postJson(new URL('/session', config.site), {}, { code, secret });
    const { session, did, handle } = parseSession(sessionJson);
    secrets.push(session);
    log(`Signed in as ${handle ?? did}.`);

    // Step 5: get a signed ticket for the test game server, creating the account.
    const ticketJson = await postJson(
      new URL('/ticket', config.site),
      { authorization: `Bearer ${session}` },
      { server: config.server, account: config.account, create: true },
    );
    const { ticket, server } = parseTicket(ticketJson);
    secrets.push(ticket);
    log(
      `Got a ticket for ${server.name} (${server.host}:${server.port}) as account ` +
        `"${config.account}".`,
    );

    await browser.close().catch(() => {});
    browser = undefined;
    page = undefined;

    // Step 6: log in to the game server with the ticket and read the roster.
    const result = await runTestClient(config, ticket, server);
    log(
      'test-client output:\n' +
        redact(`${result.stdout}\n${result.stderr}`.trim(), secrets),
    );
    if (result.timedOut) {
      throw new Error(`the test client timed out after ${TIMEOUT_MS / 1000}s`);
    }
    if (result.code !== 0) {
      throw new Error(`the test client exited with code ${result.code}`);
    }
    if (!hasLoggedInOutput(result.stdout)) {
      throw new Error('the test client exited 0 but did not print a logged-in character roster');
    }
    log('SUCCESS: signed in at Zefir and logged in to the game server with the ticket.');
  } catch (error) {
    let details = { url: '', title: '', files: [] };
    try {
      details = await saveFailureArtifacts(page, error);
    } catch (artifactError) {
      console.error(
        `could not save failure artifacts: ${redact(artifactError?.message ?? artifactError, secrets)}`,
      );
    }
    console.error(`E2E FAILED: ${redact(error?.message ?? String(error), secrets)}`);
    if (details.url) console.error(`Page URL: ${details.url}`);
    if (details.title) console.error(`Page title: ${details.title}`);
    if (details.files.length) console.error(`Artifacts: ${details.files.join(', ')}`);
    process.exitCode = 1;
  } finally {
    await browser?.close().catch(() => {});
    await callback.close().catch(() => {});
  }
}

try {
  await main();
} catch (error) {
  // Configuration errors and anything else that escaped the step handler.
  console.error(`E2E FAILED: ${redact(error?.message ?? String(error), secrets)}`);
  process.exitCode = 1;
}
