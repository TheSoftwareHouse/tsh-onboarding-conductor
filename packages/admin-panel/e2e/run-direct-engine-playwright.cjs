const { fork, spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');
const process = require('node:process');

const fixtureScript = path.join(__dirname, 'test-engine-fixture.cjs');
const packageRoot = path.join(__dirname, '..');
const monorepoRoot = path.join(packageRoot, '..', '..');
const envFilePath = path.join(monorepoRoot, '.env.development.local');
const panelOrigin = process.env.BASE_URL || 'http://localhost:5174';
const ONBOARDINGS_PATH = '/v1/onboardings';
const WORKFLOWS_PATH = '/v1/admin/workflows';
const ADMIN_SESSION_PATH = '/v1/admin/session';
const WORKFLOW_VERSIONS_PATTERN = /^\/v1\/admin\/workflows\/[^/]+\/versions$/;
const WORKFLOW_LIST_KEYS = new Set(['page', 'limit', 'search', 'scope', 'hasDraft']);
const CUSTOMERS_PATH = '/v1/admin/customers';
const CUSTOMER_DETAIL_PATTERN =
  /^\/v1\/admin\/customers\/[^/]+(?:\/(?:onboardings|agreements|data))?$/;
const CUSTOMER_LIST_KEYS = new Set(['page', 'limit', 'search']);
const ALLOWED_QUERY_KEYS = new Set([
  'page',
  'limit',
  'status',
  'workflowId',
  'workflowVersion',
  'currentStep',
  'onboardingId',
]);
/**
 * Mirrors the engine's shared pagination contract by hand, for the same reason as the status list
 * below: this runner is CommonJS and cannot import the TypeScript source.
 */
const MAX_LIMIT = 100;
/**
 * Every status the panel offers in its filter dropdown. Kept in step by hand with
 * `ADMIN_ONBOARDING_STATUSES` in `src/api/onboardings/admin-onboardings.ts` — this
 * runner is CommonJS and cannot import the TypeScript source. A status missing here is rejected
 * as an invalid query, so selecting it in the panel would fail the run rather than exercise it.
 */
const VALID_STATUSES = new Set([
  'awaiting_user',
  'awaiting_manual_review',
  'approved',
  'rejected',
  'invalid',
]);

/**
 * Marks the specs that need the sign-in gate active. They run in their own pass against a dev
 * server built with sign-in on; every other spec runs with it off.
 */
const AUTH_ENABLED_TAG = '@auth-enabled';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isValidSearch(search) {
  const params = new URLSearchParams(search);
  const seenKeys = new Set();

  for (const [key, value] of params.entries()) {
    if (!ALLOWED_QUERY_KEYS.has(key) || seenKeys.has(key) || value.trim().length === 0) {
      return false;
    }

    seenKeys.add(key);

    if (key === 'status' && !VALID_STATUSES.has(value)) {
      return false;
    }

    if (key === 'workflowVersion' && (!/^\d+$/.test(value) || Number.parseInt(value, 10) < 1)) {
      return false;
    }

    if (key === 'page' && (!/^\d+$/.test(value) || Number.parseInt(value, 10) < 1)) {
      return false;
    }

    if (
      key === 'limit' &&
      (!/^\d+$/.test(value) ||
        Number.parseInt(value, 10) < 1 ||
        Number.parseInt(value, 10) > MAX_LIMIT)
    ) {
      return false;
    }

    if (key === 'onboardingId' && !UUID_PATTERN.test(value)) {
      return false;
    }
  }

  return true;
}

/** Validates a recorded request by route: the onboardings list's own query, or the pickers' reads. */
function isValidRequestTarget(request) {
  if (request.pathname === ONBOARDINGS_PATH) {
    return isValidSearch(request.search);
  }

  if (request.pathname === WORKFLOWS_PATH) {
    return [...new URLSearchParams(request.search).keys()].every((key) =>
      WORKFLOW_LIST_KEYS.has(key),
    );
  }

  if (request.pathname === CUSTOMERS_PATH) {
    return [...new URLSearchParams(request.search).keys()].every((key) =>
      CUSTOMER_LIST_KEYS.has(key),
    );
  }

  if (CUSTOMER_DETAIL_PATTERN.test(request.pathname)) {
    return request.search === '';
  }

  if (request.pathname === ADMIN_SESSION_PATH) {
    return request.search === '';
  }

  return WORKFLOW_VERSIONS_PATTERN.test(request.pathname) && request.search === '';
}

function waitForServer(url) {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url);
    const socket = net.createConnection(
      { host: parsedUrl.hostname, port: Number(parsedUrl.port) },
      () => {
        socket.end();
        resolve();
      },
    );

    socket.once('error', reject);
  });
}

function normalizeExitCode(code, signal) {
  if (typeof code === 'number') {
    return code;
  }

  if (signal === 'SIGINT') {
    return 130;
  }

  if (signal === 'SIGTERM') {
    return 143;
  }

  return 1;
}

/**
 * Playwright's own CLI, run with the Node executable already running this script.
 *
 * This used to reach Playwright through the package manager, as `node $npm_execpath exec
 * playwright test`, which assumes `npm_execpath` names a JavaScript file. A standalone pnpm
 * (`@pnpm/exe`, which is what Homebrew installs) is a native binary, so Node tried to parse it as
 * a module and the suite died with `SyntaxError: Invalid or unexpected token` before a single test
 * ran. Resolving the CLI drops the assumption along with the package manager: this runner now
 * works whether it was started by pnpm, npm or `node` directly.
 *
 * `@playwright/test` does not export `./cli.js`, so the package entry is resolved and its sibling
 * taken — the file the package's own `playwright` bin points at.
 */
function resolvePlaywrightCommand(additionalArgs = []) {
  const playwrightCli = path.join(path.dirname(require.resolve('@playwright/test')), 'cli.js');

  // `pnpm --filter … test:e2e -- <spec>` forwards the `--` itself; Playwright would read it as the
  // end of its options and then run every spec of the pass instead of the ones named.
  const forwardedArgs = process.argv.slice(2).filter((argument) => argument !== '--');

  return {
    command: process.execPath,
    // Each pass runs a tag-selected subset, so naming specs that all belong to the other pass
    // leaves this one empty; that is not a failure.
    args: [playwrightCli, 'test', '--pass-with-no-tests', ...additionalArgs, ...forwardedArgs],
  };
}

async function main() {
  const fixture = fork(fixtureScript, [], {
    cwd: packageRoot,
    env: {
      ...process.env,
      PANEL_ORIGIN: panelOrigin,
    },
    stdio: ['inherit', 'pipe', 'pipe', 'ipc'],
  });

  const requests = [];
  let fixtureUrl = null;
  let playwrightProcess = null;
  let completed = false;
  let previousEnvFile = null;

  const fixtureReady = new Promise((resolve, reject) => {
    fixture.once('message', (message) => {
      if (!message || typeof message !== 'object' || message.type !== 'ready') {
        reject(new Error('Engine fixture did not report readiness.'));
        return;
      }

      fixtureUrl = message.url;
      resolve();
    });

    fixture.once('error', reject);
    fixture.once('exit', (code, signal) => {
      if (!completed) {
        reject(
          new Error(
            `Engine fixture exited before Playwright finished (code=${code}, signal=${signal}).`,
          ),
        );
      }
    });
  });

  fixture.stdout.on('data', (chunk) => {
    process.stdout.write(chunk);
  });

  fixture.stderr.on('data', (chunk) => {
    process.stderr.write(chunk);
  });

  fixture.on('message', (message) => {
    if (!message || typeof message !== 'object') {
      return;
    }

    if (message.type === 'request') {
      requests.push(message.request);
      return;
    }

    if (message.type === 'unexpected-request') {
      process.stderr.write(
        `Engine fixture received an unexpected request: ${JSON.stringify(message.request)}\n`,
      );

      if (playwrightProcess && !playwrightProcess.killed) {
        playwrightProcess.kill('SIGTERM');
      }
    }
  });

  const shutdown = async (signal) => {
    completed = true;

    try {
      if (previousEnvFile === null) {
        await fs.unlink(envFilePath);
      } else {
        await fs.writeFile(envFilePath, previousEnvFile);
      }
    } catch (error) {
      if (!error || typeof error !== 'object' || error.code !== 'ENOENT') {
        throw error;
      }
    }

    if (playwrightProcess && !playwrightProcess.killed) {
      playwrightProcess.kill(signal || 'SIGTERM');
    }

    if (!fixture.killed) {
      fixture.kill(signal || 'SIGTERM');
    }
  };

  const handleSignal = async (signal) => {
    await shutdown(signal);
    process.exit(normalizeExitCode(undefined, signal));
  };

  process.once('SIGINT', handleSignal);
  process.once('SIGTERM', handleSignal);

  try {
    await fixtureReady;
    await waitForServer(fixtureUrl);

    try {
      previousEnvFile = await fs.readFile(envFilePath, 'utf8');
    } catch (error) {
      if (!error || typeof error !== 'object' || error.code !== 'ENOENT') {
        throw error;
      }

      previousEnvFile = null;
    }

    /**
     * Vite bakes VITE_* into the bundle when the dev server boots, so whether the sign-in gate is
     * active is a property of the server rather than of an individual test. Covering both states
     * therefore means two passes, each with its own dev server, selected by tag.
     */
    const runPlaywright = async (authEnabled, grepArgs) => {
      // The fixture answers admin routes with 401/403 only while the gate is on; the gate-off
      // passes send no session cookie and must keep reading the onboarding table.
      fixture.send({ type: 'enforce-auth', value: authEnabled });

      await fs.writeFile(
        envFilePath,
        [
          `VITE_ENGINE_API_BASE_URL=${fixtureUrl}`,
          `VITE_AUTH_ENABLED=${authEnabled}`,
          // Pinned rather than omitted. Vite also loads the developer's own .env, so a Microsoft
          // button switched on there would otherwise decide what this suite asserts, and the run
          // would pass or fail per machine.
          'VITE_AUTH_MICROSOFT_ENABLED=false',
          '',
        ].join('\n'),
      );

      const playwrightCommand = resolvePlaywrightCommand(grepArgs);

      playwrightProcess = spawn(playwrightCommand.command, playwrightCommand.args, {
        cwd: packageRoot,
        env: {
          ...process.env,
          BASE_URL: panelOrigin,
          VITE_ENGINE_API_BASE_URL: fixtureUrl,
          VITE_AUTH_ENABLED: String(authEnabled),
          VITE_AUTH_MICROSOFT_ENABLED: 'false',
        },
        stdio: 'inherit',
      });

      return new Promise((resolve, reject) => {
        playwrightProcess.once('exit', (code, signal) => {
          resolve({ code, signal });
        });

        playwrightProcess.once('error', reject);
      });
    };

    // Pass 1: the gate switched off, which is how the onboarding-table suites reach the fixture.
    const mainExit = await runPlaywright(false, ['--grep-invert', AUTH_ENABLED_TAG]);

    let playwrightExit = mainExit;

    // Pass 2: the gate switched on, covering the cookie-session behaviour the first pass cannot reach.
    if (normalizeExitCode(mainExit.code, mainExit.signal) === 0) {
      playwrightExit = await runPlaywright(true, ['--grep', AUTH_ENABLED_TAG]);
    }

    completed = true;

    await shutdown('SIGTERM');

    // Auth requests are the panel's better-auth calls; the fixture answers only the ones it
    // emulates and reports the rest as unexpected. Every other read must stay a valid GET.
    const invalidRequests = requests.filter((request) =>
      request.pathname.startsWith('/v1/auth/')
        ? request.origin !== panelOrigin
        : request.origin !== panelOrigin ||
          !['GET', 'OPTIONS'].includes(request.method) ||
          !isValidRequestTarget(request),
    );

    if (invalidRequests.length > 0) {
      throw new Error(
        `Engine fixture observed invalid requests: ${JSON.stringify(invalidRequests)}`,
      );
    }

    process.exit(normalizeExitCode(playwrightExit.code, playwrightExit.signal));
  } catch (error) {
    completed = true;
    await shutdown('SIGTERM');
    process.stderr.write(
      `${error instanceof Error ? error.stack || error.message : String(error)}\n`,
    );
    process.exit(1);
  }
}

void main();
