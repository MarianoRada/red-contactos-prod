import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = fileURLToPath(new URL('..', import.meta.url));
const wranglerScript = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const node = process.execPath;
const port = 8790 + Math.floor(Math.random() * 100);
const persistDirectory = await mkdtemp(join(tmpdir(), 'red-contactos-auth-'));
const token = randomBytes(32).toString('base64url');
const resetToken = randomBytes(32).toString('base64url');
const email = `admin-${randomBytes(8).toString('hex')}@example.test`;
const password = randomBytes(24).toString('base64url');
const resetPassword = randomBytes(24).toString('base64url');

function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(node, [wranglerScript, ...args], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve(output);
      } else {
        reject(new Error(`wrangler ${args.join(' ')} exited with ${code}\n${output}`));
      }
    });
  });
}

function startWorker() {
  const child = spawn(node, [
    wranglerScript,
    'dev',
    '--local',
    '--persist-to', persistDirectory,
    '--port', String(port),
    '--var', `ADMIN_BOOTSTRAP_TOKEN:${token}`,
    '--var', `ADMIN_PASSWORD_RESET_TOKEN:${resetToken}`,
    '--show-interactive-dev-session=false',
    '--log-level', 'error',
  ], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });

  return { child, getOutput: () => output };
}

async function waitForWorker() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      await fetch(`http://127.0.0.1:${port}/api/auth/session`);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  throw new Error('The local Worker did not start in time.');
}

function cookieValue(setCookie, name) {
  const match = setCookie.match(new RegExp(`(?:^|, )${name}=([^;]+)`));
  if (!match) {
    throw new Error(`Cookie ${name} was not returned.`);
  }

  return match[1];
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function loginRequest(loginEmail, loginPassword, csrfToken, csrfCookie) {
  return fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: `http://127.0.0.1:${port}`,
      Cookie: `rc_csrf=${csrfCookie}`,
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({ email: loginEmail, password: loginPassword }),
  });
}

function loginRateKey(loginEmail) {
  return createHash('sha256')
    .update(`login:${loginEmail}`)
    .digest('hex');
}

async function stopWorker(child) {
  if (child.exitCode !== null) {
    return;
  }

  await new Promise((resolve) => {
    child.once('close', resolve);
    child.kill();
  });
}

async function removePersistDirectory() {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      await rm(persistDirectory, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === 9) {
        throw error;
      }

      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

await run([
  'd1', 'migrations', 'apply', 'DB',
  '--local',
  '--persist-to', persistDirectory,
]);

const worker = startWorker();

try {
  await waitForWorker();

  const bootstrapResponse = await fetch(`http://127.0.0.1:${port}/api/auth/bootstrap`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Admin-Bootstrap-Token': token,
    },
    body: JSON.stringify({ email, password }),
  });
  assert(bootstrapResponse.status === 201, `Bootstrap failed with ${bootstrapResponse.status}.`);

  const sessionResponse = await fetch(`http://127.0.0.1:${port}/api/auth/session`);
  assert(sessionResponse.status === 200, 'Initial session request failed.');
  const sessionBody = await sessionResponse.json();
  const csrfToken = sessionBody.csrfToken;
  const csrfCookie = cookieValue(sessionResponse.headers.get('set-cookie') ?? '', 'rc_csrf');

  const loginResponse = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: `http://127.0.0.1:${port}`,
      Cookie: `rc_csrf=${csrfCookie}`,
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({ email, password }),
  });
  const loginBody = await loginResponse.json();
  assert(loginResponse.status === 200, `Login failed with ${loginResponse.status}.`);
  assert(loginBody.authenticated === true, 'Login did not authenticate the administrator.');

  const resetResponse = await fetch(`http://127.0.0.1:${port}/api/auth/reset-password`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Admin-Password-Reset-Token': resetToken,
    },
    body: JSON.stringify({ email, password: resetPassword }),
  });
  assert(resetResponse.status === 200, `Password reset failed with ${resetResponse.status}.`);

  const resetSessionResponse = await fetch(`http://127.0.0.1:${port}/api/auth/session`);
  const resetSessionBody = await resetSessionResponse.json();
  const resetCsrfToken = resetSessionBody.csrfToken;
  const resetCsrfCookie = cookieValue(
    resetSessionResponse.headers.get('set-cookie') ?? '',
    'rc_csrf'
  );
  const resetLoginResponse = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: `http://127.0.0.1:${port}`,
      Cookie: `rc_csrf=${resetCsrfCookie}`,
      'X-CSRF-Token': resetCsrfToken,
    },
    body: JSON.stringify({ email, password: resetPassword }),
  });
  assert(resetLoginResponse.status === 200, `Login after reset failed with ${resetLoginResponse.status}.`);

  const sequentialEmail = `sequential-${randomBytes(8).toString('hex')}@example.test`;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const response = await loginRequest(
      sequentialEmail,
      resetPassword,
      resetCsrfToken,
      resetCsrfCookie
    );
    assert(response.status === 401, `Sequential failed login ${attempt} returned ${response.status}.`);
  }

  const fifthSequentialAttempt = await loginRequest(
    sequentialEmail,
    resetPassword,
    resetCsrfToken,
    resetCsrfCookie
  );
  assert(fifthSequentialAttempt.status === 401, 'The threshold attempt should still return invalid credentials.');

  const sequentialBlockedAttempt = await loginRequest(
    sequentialEmail,
    resetPassword,
    resetCsrfToken,
    resetCsrfCookie
  );
  assert(sequentialBlockedAttempt.status === 429, 'The attempt after the threshold should be rate limited.');

  const concurrentEmail = `concurrent-${randomBytes(8).toString('hex')}@example.test`;
  const concurrentResponses = await Promise.all(
    Array.from({ length: 8 }, () => loginRequest(
      concurrentEmail,
      resetPassword,
      resetCsrfToken,
      resetCsrfCookie
    ))
  );
  assert(
    concurrentResponses.every((response) => response.status === 401 || response.status === 429),
    'Concurrent failed logins returned an unexpected status.'
  );

  const concurrentBlockedAttempt = await loginRequest(
    concurrentEmail,
    resetPassword,
    resetCsrfToken,
    resetCsrfCookie
  );
  assert(concurrentBlockedAttempt.status === 429, 'Concurrent failed logins did not preserve the accumulated counter.');

  const isolatedEmail = `isolated-${randomBytes(8).toString('hex')}@example.test`;
  const isolatedResponse = await loginRequest(
    isolatedEmail,
    resetPassword,
    resetCsrfToken,
    resetCsrfCookie
  );
  assert(isolatedResponse.status === 401, 'A different email should have an independent login counter.');

  await run([
    'd1', 'execute', 'DB',
    '--local',
    '--persist-to', persistDirectory,
    '--command', `UPDATE auth_login_attempts SET window_started_at = '${new Date(Date.now() - 16 * 60 * 1000).toISOString()}', blocked_until = '${new Date(Date.now() - 60 * 1000).toISOString()}' WHERE rate_key = '${loginRateKey(sequentialEmail)}'`,
  ]);

  const afterExpiryResponse = await loginRequest(
    sequentialEmail,
    resetPassword,
    resetCsrfToken,
    resetCsrfCookie
  );
  assert(afterExpiryResponse.status === 401, 'A failed login after the block expired should be evaluated again.');

  const secondAfterExpiryResponse = await loginRequest(
    sequentialEmail,
    resetPassword,
    resetCsrfToken,
    resetCsrfCookie
  );
  assert(secondAfterExpiryResponse.status === 401, 'The expired counter should restart at one failed attempt.');

  const databaseErrorEmail = `database-error-${randomBytes(8).toString('hex')}@example.test`;
  const databaseErrorRateKey = loginRateKey(databaseErrorEmail);
  const databaseErrorWindowStart = new Date(Date.now() - 60 * 1000).toISOString();
  await run([
    'd1', 'execute', 'DB',
    '--local',
    '--persist-to', persistDirectory,
    '--command', `INSERT INTO auth_login_attempts (rate_key, attempts, window_started_at, blocked_until) VALUES ('${databaseErrorRateKey}', 3, '${databaseErrorWindowStart}', NULL)`,
  ]);
  await run([
    'd1', 'execute', 'DB',
    '--local',
    '--persist-to', persistDirectory,
    '--command', "CREATE TRIGGER auth_login_attempts_test_failure BEFORE UPDATE ON auth_login_attempts BEGIN SELECT RAISE(ABORT, 'test failure'); END",
  ]);

  const databaseErrorResponse = await loginRequest(
    databaseErrorEmail,
    resetPassword,
    resetCsrfToken,
    resetCsrfCookie
  );
  assert(databaseErrorResponse.status >= 500, 'A database write failure should not be reported as a successful login.');

  await run([
    'd1', 'execute', 'DB',
    '--local',
    '--persist-to', persistDirectory,
    '--command', 'DROP TRIGGER auth_login_attempts_test_failure',
  ]);

  const databaseErrorRecoveryResponses = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await loginRequest(
      databaseErrorEmail,
      resetPassword,
      resetCsrfToken,
      resetCsrfCookie
    );
    databaseErrorRecoveryResponses.push(response.status);
  }
  assert(
    databaseErrorRecoveryResponses.join(',') === '401,401,429',
    `Database failure changed the counter unexpectedly: ${databaseErrorRecoveryResponses.join(',')}`
  );

  const failedBeforeSuccessfulLogin = await loginRequest(
    email,
    `${resetPassword}-wrong`,
    resetCsrfToken,
    resetCsrfCookie
  );
  assert(failedBeforeSuccessfulLogin.status === 401, 'The failed login before the successful login should be rejected.');

  const successfulLoginAfterFailure = await loginRequest(
    email,
    resetPassword,
    resetCsrfToken,
    resetCsrfCookie
  );
  assert(successfulLoginAfterFailure.status === 200, 'A valid login should still succeed after a failed attempt.');

  const failedAfterSuccessfulLogin = await loginRequest(
    email,
    `${resetPassword}-wrong`,
    resetCsrfToken,
    resetCsrfCookie
  );
  assert(failedAfterSuccessfulLogin.status === 401, 'A successful login should clear the failed-login counter.');

  console.log('Auth integration passed: bootstrap, login, reset, rate limiting, concurrency, expiry, and counter reset completed in wrangler dev.');
} catch (error) {
  const details = error instanceof Error ? error.message : String(error);
  throw new Error(`${details}\nWorker output:\n${worker.getOutput()}`);
} finally {
  await stopWorker(worker.child);
  await removePersistDirectory();
}
