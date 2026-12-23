const http = require('node:http');
const process = require('node:process');
const { setTimeout: delay } = require('node:timers/promises');
const { URL } = require('node:url');

const crypto = require('node:crypto');

const HOST = '127.0.0.1';
const PATH = '/v1/onboardings';
const WORKFLOWS_PATH = '/v1/admin/workflows';
const WORKFLOW_VERSIONS_PATTERN = /^\/v1\/admin\/workflows\/([^/]+)\/versions$/;
const WORKFLOW_LIST_KEYS = new Set(['page', 'limit', 'search', 'scope', 'hasDraft']);
const CUSTOMERS_PATH = '/v1/admin/customers';
const CUSTOMER_DETAIL_PATTERN =
  /^\/v1\/admin\/customers\/([^/]+)(?:\/(onboardings|agreements|data))?$/;
const CUSTOMER_LIST_KEYS = new Set(['page', 'limit', 'search']);
const AUTH_PREFIX = '/v1/auth/';
const ADMIN_SESSION_PATH = '/v1/admin/session';
const PANEL_ORIGIN = process.env.PANEL_ORIGIN || process.env.BASE_URL || 'http://localhost:5174';
const RESPONSE_DELAY_MS = 250;
const ALLOWED_KEYS = new Set([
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
 * below: this fixture is CommonJS and cannot import the TypeScript source.
 */
const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
/**
 * Every status the panel offers in its filter dropdown. Kept in step by hand with
 * `ADMIN_ONBOARDING_STATUSES` in `src/api/onboardings/admin-onboardings.ts` — this
 * fixture is CommonJS and cannot import the TypeScript source. A status missing here comes back
 * as a 400, so selecting it in the panel would fail the run rather than exercise it.
 */
const VALID_STATUSES = new Set([
  'awaiting_user',
  'awaiting_manual_review',
  'approved',
  'rejected',
  'invalid',
]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Cookie-session stand-in for the engine's better-auth endpoints, for the paths and response
 * shapes the better-auth 1.7.25 client uses. Accounts are chosen by email so specs running in
 * parallel never share state; every mutation (enrolling in two-factor) lives on the session.
 */
const SESSION_COOKIE = 'fixture_session';
const PENDING_COOKIE = 'fixture_pending';
const PASSWORD = 'correct-horse-battery';
/** The only authenticator code the fixture accepts. */
const TOTP_CODE = '123456';
const TOTP_SECRET = 'JBSWY3DPEHPK3PXP';
const BACKUP_CODES = ['aaaa-1111', 'bbbb-2222', 'cccc-3333', 'dddd-4444'];

const ACCOUNTS = {
  'operator@example.com': { id: 'user-operator', twoFactorEnabled: true, hasPermission: true },
  'enrolling@example.com': { id: 'user-enrolling', twoFactorEnabled: false, hasPermission: true },
  'viewer@example.com': { id: 'user-viewer', twoFactorEnabled: true, hasPermission: false },
  // May do everything but read customers, so the panel hides the Customers section from them.
  'nocustomers@example.com': {
    id: 'user-nocustomers',
    twoFactorEnabled: true,
    hasPermission: true,
    withoutPermissions: ['customer:read'],
  },
  // May read the organization settings but not change them: the panel shows the value as text.
  'manager@example.com': {
    id: 'user-manager',
    twoFactorEnabled: true,
    hasPermission: true,
    withoutPermissions: ['settings:write', 'organization:update'],
    // The Organization page shows its sections only inside an organization.
    organizations: [{ id: 'org-alpha', name: 'Alpha', slug: 'alpha' }],
  },
  // Belongs to two organizations, so the panel offers its organization switcher.
  'switcher@example.com': {
    id: 'user-switcher',
    twoFactorEnabled: true,
    hasPermission: true,
    organizations: [
      { id: 'org-alpha', name: 'Alpha', slug: 'alpha' },
      { id: 'org-beta', name: 'Beta', slug: 'beta' },
    ],
  },
};

/** The one organization whose onboarding list differs: it holds only the special record. */
const NARROW_ORGANIZATION_ID = 'org-beta';

function organizationsOf(email) {
  return ACCOUNTS[email].organizations ?? [];
}

/** The account's organizations as its session sees them, with any rename applied. */
function organizationsForSession(session) {
  return organizationsOf(session.email).map((organization) => ({
    ...organization,
    name: session.organizationNames[organization.id] ?? organization.name,
  }));
}

const sessions = new Map();
const pendingChallenges = new Map();
/** Whether admin routes demand a session; off for the passes that run with the gate disabled. */
let enforceAuth = false;

function createSession(email, twoFactorEnabled) {
  return {
    email,
    twoFactorEnabled,
    hasPermission: ACCOUNTS[email].hasPermission,
    // As the engine's session hook does: a new session acts in the user's first organization.
    activeOrganizationId: organizationsOf(email)[0]?.id ?? null,
    // The organization-settings default, held on the session so tests running in parallel never share it.
    localRecord: 'full',
    generalNotificationUrl: null,
    // Renames made through `/organization/update`, held on the session for the same reason.
    organizationNames: {},
  };
}

function readCookie(request, name) {
  const cookies = (request.headers.cookie || '').split(';');

  for (const cookie of cookies) {
    const [key, ...value] = cookie.trim().split('=');

    if (key === name) {
      return value.join('=');
    }
  }

  return null;
}

function cookieHeader(name, value, maxAge) {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

function findSession(request) {
  const token = readCookie(request, SESSION_COOKIE);

  return token === null ? null : (sessions.get(token) ?? null);
}

function toUser(session) {
  const { id } = ACCOUNTS[session.email];

  return {
    id,
    email: session.email,
    name: session.email.split('@')[0],
    emailVerified: true,
    image: null,
    role: 'user',
    twoFactorEnabled: session.twoFactorEnabled,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
  };
}

function toSessionPayload(token, session) {
  return {
    session: {
      id: `session-${token}`,
      token,
      userId: ACCOUNTS[session.email].id,
      activeOrganizationId: session.activeOrganizationId,
      expiresAt: '2099-01-01T00:00:00.000Z',
      createdAt: '2026-07-01T00:00:00.000Z',
      updatedAt: '2026-07-01T00:00:00.000Z',
    },
    user: toUser(session),
  };
}

function startSession(email, twoFactorEnabled) {
  const token = crypto.randomUUID();
  const session = createSession(email, twoFactorEnabled);

  sessions.set(token, session);

  return { token, session, cookies: [cookieHeader(SESSION_COOKIE, token, 3600)] };
}

function readJsonBody(request) {
  return new Promise((resolve) => {
    const chunks = [];

    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}

function sendAuthError(response, status, code, message) {
  sendJson(response, status, { code, message });
}

/** Answers one `/v1/auth/*` request; returns false for a path the fixture does not emulate. */
async function respondToAuth(request, response, pathname) {
  const route = `${request.method} ${pathname.slice(AUTH_PREFIX.length - 1)}`;
  const session = findSession(request);
  const token = readCookie(request, SESSION_COOKIE);

  switch (route) {
    case 'GET /get-session':
      sendJson(response, 200, session ? toSessionPayload(token, session) : null);
      return true;

    case 'GET /organization/list':
      sendJson(response, 200, session ? organizationsForSession(session) : []);
      return true;

    case 'GET /organization/get-full-organization': {
      const organization = session
        ? organizationsForSession(session).find(({ id }) => id === session.activeOrganizationId)
        : undefined;

      sendJson(
        response,
        200,
        organization ? { ...organization, members: [], invitations: [] } : null,
      );
      return true;
    }

    case 'POST /organization/set-active': {
      const { organizationId } = await readJsonBody(request);
      const organization = session
        ? organizationsForSession(session).find((candidate) => candidate.id === organizationId)
        : undefined;

      if (!organization) {
        sendAuthError(response, 403, 'NOT_A_MEMBER', 'You are not a member of this organization');
        return true;
      }

      session.activeOrganizationId = organization.id;
      sendJson(response, 200, { ...organization, members: [], invitations: [] });
      return true;
    }

    case 'POST /organization/update': {
      // Like better-auth: the named organization, else the session's active one.
      const { organizationId, data } = await readJsonBody(request);
      const targetId = organizationId || session?.activeOrganizationId;
      const active = session
        ? organizationsForSession(session).find(({ id }) => id === targetId)
        : undefined;

      if (!active) {
        sendAuthError(response, 403, 'NOT_A_MEMBER', 'You are not a member of this organization');
        return true;
      }

      if ((ACCOUNTS[session.email].withoutPermissions ?? []).includes('organization:update')) {
        sendAuthError(
          response,
          403,
          'YOU_ARE_NOT_ALLOWED_TO_UPDATE_THIS_ORGANIZATION',
          'You are not allowed to update this organization',
        );
        return true;
      }

      session.organizationNames[active.id] = data.name;
      sendJson(response, 200, { ...active, name: data.name, members: [], invitations: [] });
      return true;
    }

    case 'GET /list-accounts':
      sendJson(response, 200, session ? [{ id: 'account-1', providerId: 'credential' }] : []);
      return true;

    case 'POST /two-factor/disable': {
      const { password } = await readJsonBody(request);

      if (!session) {
        sendAuthError(response, 401, 'UNAUTHORIZED', 'Unauthorized');
      } else if (password !== PASSWORD) {
        sendAuthError(response, 400, 'INVALID_PASSWORD', 'Invalid password');
      } else {
        session.twoFactorEnabled = false;
        sendJson(response, 200, { status: true });
      }

      return true;
    }

    case 'POST /sign-in/email': {
      const { email, password } = await readJsonBody(request);
      const account = ACCOUNTS[email];

      if (!account || password !== PASSWORD) {
        sendAuthError(response, 401, 'INVALID_EMAIL_OR_PASSWORD', 'Invalid email or password');
        return true;
      }

      if (account.twoFactorEnabled) {
        const challenge = crypto.randomUUID();

        pendingChallenges.set(challenge, email);
        response.setHeader('set-cookie', cookieHeader(PENDING_COOKIE, challenge, 600));
        sendJson(response, 200, { twoFactorRedirect: true, twoFactorMethods: ['totp'] });
        return true;
      }

      const started = startSession(email, false);

      response.setHeader('set-cookie', started.cookies);
      sendJson(response, 200, {
        redirect: false,
        token: started.token,
        user: toUser(started.session),
      });
      return true;
    }

    case 'POST /two-factor/enable': {
      const { password } = await readJsonBody(request);

      if (!session) {
        sendAuthError(response, 401, 'UNAUTHORIZED', 'Unauthorized');
      } else if (password !== PASSWORD) {
        sendAuthError(response, 400, 'INVALID_PASSWORD', 'Invalid password');
      } else {
        sendJson(response, 200, {
          totpURI: `otpauth://totp/Fixture:${session.email}?secret=${TOTP_SECRET}&issuer=Fixture`,
          backupCodes: BACKUP_CODES,
        });
      }

      return true;
    }

    case 'POST /two-factor/verify-totp':
    case 'POST /two-factor/verify-backup-code': {
      const { code } = await readJsonBody(request);
      const accepted = route.endsWith('verify-totp') ? TOTP_CODE : BACKUP_CODES[0];

      if (code !== accepted) {
        sendAuthError(response, 401, 'INVALID_CODE', 'Invalid code');
        return true;
      }

      // Enrolment verification runs against an existing session; a sign-in challenge runs against
      // the pending cookie and only now creates the session.
      if (session) {
        session.twoFactorEnabled = true;
        sendJson(response, 200, { token, user: toUser(session) });
        return true;
      }

      const challenge = readCookie(request, PENDING_COOKIE);
      const email = challenge === null ? undefined : pendingChallenges.get(challenge);

      if (email === undefined) {
        sendAuthError(response, 401, 'INVALID_TWO_FACTOR_COOKIE', 'Invalid two factor cookie');
        return true;
      }

      pendingChallenges.delete(challenge);
      const started = startSession(email, true);

      response.setHeader('set-cookie', [...started.cookies, cookieHeader(PENDING_COOKIE, '', 0)]);
      sendJson(response, 200, { token: started.token, user: toUser(started.session) });
      return true;
    }

    case 'POST /sign-out':
      if (token !== null) {
        sessions.delete(token);
      }

      response.setHeader('set-cookie', cookieHeader(SESSION_COOKIE, '', 0));
      sendJson(response, 200, { success: true });
      return true;

    default:
      return false;
  }
}

/**
 * The engine's admin guard, in the order it applies: session, second factor, permission. Returns
 * true when it has already answered with a refusal.
 */
function refuseAdminRequest(request, response) {
  if (!enforceAuth) {
    return false;
  }

  const session = findSession(request);

  sendCorsHeaders(response);

  if (!session) {
    sendJson(response, 401, {
      statusCode: 401,
      code: 'ADMIN_SESSION_REQUIRED',
      message: 'An admin session is required.',
    });
    return true;
  }

  if (!session.hasPermission) {
    sendJson(response, 403, {
      statusCode: 403,
      code: 'ADMIN_PERMISSION_MISSING',
      message: 'The admin permission is missing.',
    });
    return true;
  }

  return false;
}

function createRecord(sequence) {
  const index = sequence + 1;

  return {
    onboardingId: `018f1e2a-${String(index).padStart(4, '0')}-7000-8000-00000000${String(index).padStart(4, '0')}`,
    workflowId:
      index % 8 === 0
        ? 'kyc-enhanced-with-an-excessively-long-workflow-identifier-for-scroll-testing'
        : index % 3 === 0
          ? 'kyc-basic'
          : 'kyc-standard',
    workflowVersion: (index % 4) + 1,
    status: index % 2 === 0 ? 'approved' : 'awaiting_user',
    currentStep:
      index % 8 === 0
        ? 'collect-documents-with-a-long-step-name-to-force-table-overflow'
        : index % 2 === 0
          ? null
          : 'collect-documents',
    expiresAt: index % 2 === 0 ? null : '2026-08-01T00:00:00.000Z',
    createdAt: `2026-07-${String((index % 28) + 1).padStart(2, '0')}T00:00:00.000Z`,
    updatedAt: `2026-07-${String((index % 28) + 2).padStart(2, '0')}T00:00:00.000Z`,
    completedAt: index % 2 === 0 ? '2026-07-05T00:00:00.000Z' : null,
    context: { hidden: `fixture-context-row-${index}` },
  };
}

const SPECIAL_RECORD_ID = '018f1e2a-eeee-7000-8000-00000000000e';

const RESPONSES = [
  ...Array.from({ length: 39 }, (_, sequence) => createRecord(sequence)),
  {
    onboardingId: SPECIAL_RECORD_ID,
    workflowId: 'kyc basic / encoding?',
    workflowVersion: 7,
    status: 'approved',
    currentStep: 'final review / qa?',
    expiresAt: '2026-08-03T00:00:00.000Z',
    createdAt: '2026-07-07T00:00:00.000Z',
    updatedAt: '2026-07-08T00:00:00.000Z',
    completedAt: '2026-07-09T00:00:00.000Z',
    context: { hidden: 'fixture-context-special' },
  },
];

const WORKFLOW_TIMESTAMP = '2026-07-01T00:00:00.000Z';

/** Every workflow id the onboarding rows and the spec's cases filter by, so each can be picked. */
const WORKFLOWS = [
  'kyc-standard',
  'kyc-basic',
  'kyc-enhanced-with-an-excessively-long-workflow-identifier-for-scroll-testing',
  'kyc basic / encoding?',
  'kyc-reloaded',
  'no-onboardings',
].map((workflowId) => ({
  workflowId,
  name: null,
  scope: 'fixtures',
  servingVersion: 1,
  versionCount: 2,
  draftCount: 0,
  inProgressCount: 0,
  createdAt: WORKFLOW_TIMESTAMP,
  updatedAt: WORKFLOW_TIMESTAMP,
}));

/** Newest first, as the engine lists them; the draft must not reach the panel's version select. */
function versionsFor(workflowId) {
  const versions =
    workflowId === 'kyc basic / encoding?'
      ? [
          [8, 'draft'],
          [7, 'published'],
          [6, 'retired'],
        ]
      : [
          [2, 'published'],
          [1, 'retired'],
        ];

  return versions.map(([version, status]) => ({
    version,
    status,
    createdAt: WORKFLOW_TIMESTAMP,
    updatedAt: WORKFLOW_TIMESTAMP,
  }));
}

function isUuid(value) {
  return UUID_PATTERN.test(value);
}

function validateQueryParams(searchParams) {
  const seenKeys = new Set();

  for (const [key, value] of searchParams.entries()) {
    if (!ALLOWED_KEYS.has(key) || seenKeys.has(key)) {
      return null;
    }

    seenKeys.add(key);

    if (value.trim().length === 0) {
      return null;
    }

    if (key === 'status' && !VALID_STATUSES.has(value)) {
      return null;
    }

    if (key === 'workflowVersion' && (!/^\d+$/.test(value) || Number.parseInt(value, 10) < 1)) {
      return null;
    }

    if ((key === 'page' || key === 'limit') && !/^\d+$/.test(value)) {
      return null;
    }

    if (key === 'page' && Number.parseInt(value, 10) < 1) {
      return null;
    }

    if (
      key === 'limit' &&
      (Number.parseInt(value, 10) < 1 || Number.parseInt(value, 10) > MAX_LIMIT)
    ) {
      return null;
    }

    if (key === 'onboardingId' && !isUuid(value)) {
      return null;
    }
  }

  return searchParams;
}

function matchesQuery(record, searchParams) {
  const status = searchParams.get('status');
  if (status !== null && record.status !== status) {
    return false;
  }

  const workflowId = searchParams.get('workflowId');
  if (workflowId !== null && record.workflowId !== workflowId) {
    return false;
  }

  const workflowVersion = searchParams.get('workflowVersion');
  if (workflowVersion !== null && String(record.workflowVersion) !== workflowVersion) {
    return false;
  }

  const currentStep = searchParams.get('currentStep');
  if (currentStep !== null && record.currentStep !== currentStep) {
    return false;
  }

  const onboardingId = searchParams.get('onboardingId');
  if (onboardingId !== null && record.onboardingId !== onboardingId) {
    return false;
  }

  return true;
}

/** Cuts the matching rows down to the requested page, as the engine's `paginateQueryBuilder` does. */
function paginate(records, searchParams) {
  const page = Number.parseInt(searchParams.get('page') ?? String(DEFAULT_PAGE), 10);
  const limit = Number.parseInt(searchParams.get('limit') ?? String(DEFAULT_LIMIT), 10);
  const total = records.length;
  const offset = (page - 1) * limit;

  return {
    items: records.slice(offset, offset + limit),
    meta: {
      pagination: {
        page,
        limit,
        total,
        totalPages: total > 0 ? Math.ceil(total / limit) : 0,
      },
    },
  };
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
  });
  response.end(JSON.stringify(payload));
}

/** The panel sends its session cookie cross-origin, so credentials are allowed for its origin. */
function sendCorsHeaders(response) {
  response.setHeader('access-control-allow-origin', PANEL_ORIGIN);
  response.setHeader('access-control-allow-credentials', 'true');
  response.setHeader('access-control-allow-methods', 'GET, POST, PUT, PATCH, OPTIONS');
  response.setHeader('access-control-allow-headers', 'content-type');
  response.setHeader('access-control-max-age', '86400');
  response.setHeader('vary', 'origin');
}

function recordRequest(request) {
  const url = new URL(request.url || '/', `http://${HOST}`);

  return {
    method: request.method || 'UNKNOWN',
    pathname: url.pathname,
    search: url.search,
    origin: request.headers.origin || null,
    headers: request.headers || {},
  };
}

function isKnownPath(pathname) {
  return (
    pathname === PATH ||
    pathname === WORKFLOWS_PATH ||
    pathname === CUSTOMERS_PATH ||
    CUSTOMER_DETAIL_PATTERN.test(pathname) ||
    pathname === ADMIN_SESSION_PATH ||
    WORKFLOW_VERSIONS_PATTERN.test(pathname)
  );
}

function isValidRequest(record) {
  const isAuthRequest = record.pathname.startsWith(AUTH_PREFIX);

  return (
    record.origin === PANEL_ORIGIN &&
    (isAuthRequest
      ? ['GET', 'POST', 'OPTIONS'].includes(record.method)
      : isKnownPath(record.pathname) && ['GET', 'OPTIONS'].includes(record.method))
  );
}

async function respondWithUnexpected(response, record) {
  sendCorsHeaders(response);
  sendJson(response, 400, {
    error: 'Unexpected request',
    request: record,
  });
}

function respondToWorkflowsList(requestUrl, response) {
  const params = requestUrl.searchParams;

  for (const key of params.keys()) {
    if (!WORKFLOW_LIST_KEYS.has(key)) {
      throw new Error(`Fixture received an unsupported query string: ${requestUrl.search}`);
    }
  }

  const search = (params.get('search') ?? '').toLowerCase();
  const matching = WORKFLOWS.filter((workflow) =>
    workflow.workflowId.toLowerCase().includes(search),
  );

  sendCorsHeaders(response);
  sendJson(response, 200, paginate(matching, params));
}

const CUSTOMER_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHARED_EXTERNAL_ID_FRAGMENT = 'acme';

/** Newest first, as the engine orders the list: the latest onboarding states are approved, awaiting the user, and none. */
const CUSTOMERS = [
  {
    id: '018f1e2a-c001-7000-8000-000000000001',
    externalId: 'acme-alpha-001',
    createdAt: '2026-03-04T10:00:00.000Z',
    documentExpiry: { expiresAt: '2030-05-15', termless: false },
    latestOnboarding: {
      id: '018f1e2a-d001-7000-8000-000000000001',
      status: 'approved',
      createdAt: '2026-03-04T10:05:00.000Z',
    },
  },
  {
    id: '018f1e2a-c002-7000-8000-000000000002',
    externalId: 'acme-beta-002',
    createdAt: '2026-03-03T10:00:00.000Z',
    documentExpiry: { expiresAt: null, termless: true },
    latestOnboarding: {
      id: '018f1e2a-d002-7000-8000-000000000002',
      status: 'awaiting_user',
      createdAt: '2026-03-03T10:05:00.000Z',
    },
  },
  {
    id: '018f1e2a-c003-7000-8000-000000000003',
    externalId: null,
    createdAt: '2026-03-02T10:00:00.000Z',
    documentExpiry: null,
    latestOnboarding: null,
  },
  {
    id: '018f1e2a-c004-7000-8000-000000000004',
    externalId: `legacy-${SHARED_EXTERNAL_ID_FRAGMENT.toUpperCase()}-004`,
    createdAt: '2026-03-01T10:00:00.000Z',
    documentExpiry: null,
    latestOnboarding: null,
  },
];

/** The engine's search rule: the exact customer id when the term is a UUID, or a case-insensitive part of the external id. */
function respondToCustomersList(requestUrl, response) {
  const params = requestUrl.searchParams;

  for (const key of params.keys()) {
    if (!CUSTOMER_LIST_KEYS.has(key)) {
      throw new Error(`Fixture received an unsupported query string: ${requestUrl.search}`);
    }
  }

  const search = params.get('search');
  const needle = (search ?? '').toLowerCase();
  const matching = CUSTOMERS.filter(
    (customer) =>
      search === null ||
      (CUSTOMER_UUID_PATTERN.test(search) && customer.id === needle) ||
      (customer.externalId ?? '').toLowerCase().includes(needle),
  );

  sendCorsHeaders(response);
  sendJson(response, 200, paginate(matching, params));
}

/** What each customer's detail routes report; a customer absent here has no onboardings, agreements or data. */
const CUSTOMER_DETAILS = {
  '018f1e2a-c001-7000-8000-000000000001': {
    onboardings: [
      {
        id: '018f1e2a-d001-7000-8000-000000000001',
        workflowKey: 'kyc-standard',
        workflowVersion: 2,
        status: 'approved',
        createdAt: '2026-03-04T10:05:00.000Z',
        completedAt: '2026-03-04T10:30:00.000Z',
      },
      {
        id: '018f1e2a-d003-7000-8000-000000000003',
        workflowKey: 'kyc-basic',
        workflowVersion: 1,
        status: 'rejected',
        createdAt: '2026-03-04T09:00:00.000Z',
        completedAt: null,
      },
    ],
    agreements: [
      {
        key: 'terms-of-service',
        type: 'terms',
        version: 3,
        acceptedAt: '2026-03-04T10:10:00.000Z',
        onboardingId: '018f1e2a-d001-7000-8000-000000000001',
      },
    ],
    data: [
      {
        onboardingId: '018f1e2a-d001-7000-8000-000000000001',
        workflowKey: 'kyc-standard',
        workflowVersion: 2,
        createdAt: '2026-03-04T10:05:00.000Z',
        fields: [
          { key: 'first_name', label: 'First name', value: 'Ada' },
          { key: 'consent', label: 'Consent', value: true },
        ],
        otherData: { legacy_flag: 'kept' },
        localRecordDroppedAt: null,
      },
    ],
  },
};

function respondToCustomerDetail(customerId, section, response) {
  const customer = CUSTOMERS.find((candidate) => candidate.id === customerId);

  sendCorsHeaders(response);

  if (customer === undefined) {
    sendJson(response, 404, {
      statusCode: 404,
      code: 'CUSTOMER_NOT_FOUND',
      message: 'Customer not found.',
    });
    return;
  }

  const details = CUSTOMER_DETAILS[customer.id] ?? { onboardings: [], agreements: [], data: [] };

  if (section === undefined) {
    sendJson(response, 200, {
      id: customer.id,
      externalId: customer.externalId,
      createdAt: customer.createdAt,
      documentExpiry: customer.documentExpiry,
    });
  } else if (section === 'data') {
    sendJson(response, 200, {
      customerId: customer.id,
      keptData: details.keptData ?? null,
      onboardings: details.data,
    });
  } else {
    sendJson(response, 200, { items: details[section] });
  }
}

function respondToWorkflowVersions(workflowId, response) {
  sendCorsHeaders(response);
  sendJson(response, 200, { items: versionsFor(workflowId) });
}

/** Every permission the engine grants an admin; the refusals the specs cover come from the guarded routes. */
const ADMIN_PERMISSIONS = [
  'onboarding:read',
  'customer:read',
  'onboarding:review',
  'onboarding:export',
  'workflow:read',
  'workflow:write',
  'workflow:publish',
  'connector:read',
  'connector:write',
  'encryption:read',
  'encryption:write',
  'audit:read',
  'agreement:read',
  'agreement:write',
  'organization:update',
  'settings:read',
  'settings:write',
  'member:create',
  'member:update',
  'member:delete',
  'invitation:create',
  'invitation:cancel',
];

function respondToAdminSession(request, response) {
  const session = findSession(request);

  sendCorsHeaders(response);

  if (!session) {
    sendJson(response, 401, {
      statusCode: 401,
      code: 'ADMIN_SESSION_REQUIRED',
      message: 'An admin session is required.',
    });
    return;
  }

  sendJson(response, 200, {
    userId: ACCOUNTS[session.email].id,
    email: session.email,
    platformRole: null,
    organizationId: session.activeOrganizationId,
    organizationRole: 'admin',
    permissions: ADMIN_PERMISSIONS.filter(
      (permission) => !(ACCOUNTS[session.email].withoutPermissions ?? []).includes(permission),
    ),
    passwordChangeRequired: false,
  });
}

async function respondToGet(request, response) {
  const requestUrl = new URL(request.url || '/', `http://${HOST}`);
  const versionsMatch = WORKFLOW_VERSIONS_PATTERN.exec(requestUrl.pathname);

  if (requestUrl.pathname === CUSTOMERS_PATH) {
    respondToCustomersList(requestUrl, response);
    return;
  }

  const customerMatch = CUSTOMER_DETAIL_PATTERN.exec(requestUrl.pathname);

  if (customerMatch !== null) {
    respondToCustomerDetail(decodeURIComponent(customerMatch[1]), customerMatch[2], response);
    return;
  }

  if (versionsMatch !== null) {
    respondToWorkflowVersions(decodeURIComponent(versionsMatch[1]), response);
    return;
  }

  if (requestUrl.pathname === WORKFLOWS_PATH) {
    respondToWorkflowsList(requestUrl, response);
    return;
  }

  const query = validateQueryParams(requestUrl.searchParams);

  if (query === null) {
    throw new Error(`Fixture received an unsupported query string: ${requestUrl.search}`);
  }

  // Onboardings are scoped to the active organization: the narrow one sees only one record.
  const narrow = findSession(request)?.activeOrganizationId === NARROW_ORGANIZATION_ID;
  const filtered = RESPONSES.filter(
    (record) =>
      matchesQuery(record, query) && (!narrow || record.onboardingId === SPECIAL_RECORD_ID),
  );

  if (RESPONSE_DELAY_MS > 0) {
    await delay(RESPONSE_DELAY_MS);
  }

  sendCorsHeaders(response);
  sendJson(response, 200, paginate(filtered, query));
}

/** In-memory draft families for the workflow editor spec, keyed by workflow id; documents are never validated. */
const DRAFT_FAMILIES = new Map();
const DRAFT_ROUTE = /^\/v1\/admin\/workflows\/([^/]+)\/versions(?:\/(\d+)(\/document)?)?$/;
// Each test names its own draft, so one test's save is never another test's starting document.
const DRAFT_ID_PREFIX = 'editor-draft-';

/** The draft family for `workflowId`, created empty on first use; undefined for any other id. */
function findDraftFamily(workflowId) {
  if (!workflowId.startsWith(DRAFT_ID_PREFIX)) {
    return undefined;
  }

  if (!DRAFT_FAMILIES.has(workflowId)) {
    DRAFT_FAMILIES.set(workflowId, {
      version: 1,
      createdAt: '2026-07-01T00:00:00.000Z',
      updatedAt: '2026-07-01T00:00:00.000Z',
      document: { id: workflowId, version: 1, name: 'Editor draft', steps: [] },
    });
  }

  return DRAFT_FAMILIES.get(workflowId);
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function toDraftSummary(workflowId, family) {
  return {
    workflowId,
    version: family.version,
    status: 'draft',
    name: family.document.name ?? null,
    createdAt: family.createdAt,
    updatedAt: family.updatedAt,
  };
}

/** Answers a draft route, or returns false when the request is not one. */
async function respondToDraftRoute(request, response, pathname) {
  const match = DRAFT_ROUTE.exec(pathname);
  if (match === null) {
    return false;
  }

  const workflowId = decodeURIComponent(match[1]);
  const family = findDraftFamily(workflowId);
  // Any other workflow's versions belong to the onboardings filter's handler.
  if (family === undefined) {
    return false;
  }

  const version = match[2] === undefined ? null : Number.parseInt(match[2], 10);
  sendCorsHeaders(response);

  if (request.method === 'OPTIONS') {
    response.writeHead(204);
    response.end();
    return true;
  }

  if (version !== null && version !== family.version) {
    sendJson(response, 404, { code: 'WORKFLOW_NOT_FOUND' });
    return true;
  }

  if (version === null && request.method === 'GET') {
    sendJson(response, 200, {
      items: [
        {
          version: family.version,
          status: 'draft',
          createdAt: family.createdAt,
          updatedAt: family.updatedAt,
        },
      ],
    });
    return true;
  }

  if (version !== null && match[3] !== undefined && request.method === 'GET') {
    sendJson(response, 200, { ...toDraftSummary(workflowId, family), document: family.document });
    return true;
  }

  if (version !== null && match[3] === undefined && request.method === 'PUT') {
    family.document = JSON.parse(await readBody(request));
    family.updatedAt = new Date().toISOString();
    sendJson(response, 200, toDraftSummary(workflowId, family));
    return true;
  }

  return false;
}

const ORGANIZATION_SETTINGS_PATH = '/v1/admin/organization/settings';
const LOCAL_RECORD_VALUES = ['full', 'essentials'];

/** Answers the organization-settings route, or returns false when the request is not one. */
async function respondToOrganizationSettings(request, response, pathname) {
  if (pathname !== ORGANIZATION_SETTINGS_PATH) {
    return false;
  }

  sendCorsHeaders(response);

  if (request.method === 'OPTIONS') {
    response.writeHead(204);
    response.end();
    return true;
  }

  if (refuseAdminRequest(request, response)) {
    return true;
  }

  const session = findSession(request);

  if (request.method === 'PATCH') {
    const update = JSON.parse(await readBody(request));
    const hasLocalRecord = 'localRecord' in update;
    const hasNotificationUrl = 'generalNotificationUrl' in update;

    if (!hasLocalRecord && !hasNotificationUrl) {
      sendJson(response, 400, {
        statusCode: 400,
        message: ['at least one setting must be provided'],
        error: 'Bad Request',
      });
      return true;
    }

    if (hasLocalRecord && !LOCAL_RECORD_VALUES.includes(update.localRecord)) {
      sendJson(response, 400, {
        statusCode: 400,
        message: ['localRecord must be one of the following values: full, essentials'],
        error: 'Bad Request',
      });
      return true;
    }

    if (hasLocalRecord) {
      session.localRecord = update.localRecord;
    }

    if (hasNotificationUrl) {
      session.generalNotificationUrl = update.generalNotificationUrl;
    }
  }

  sendJson(response, 200, {
    localRecord: session?.localRecord ?? 'full',
    generalNotificationUrl: session?.generalNotificationUrl ?? null,
  });
  return true;
}

const server = http.createServer(async (request, response) => {
  const { pathname } = new URL(request.url || '/', `http://${HOST}`);

  if (
    request.headers.origin === PANEL_ORIGIN &&
    (await respondToOrganizationSettings(request, response, pathname))
  ) {
    return;
  }

  // Draft routes are not onboarding reads: they bypass the runner's onboarding request audit.
  if (pathname.startsWith('/v1/admin/workflows') && request.headers.origin === PANEL_ORIGIN) {
    if (await respondToDraftRoute(request, response, pathname)) {
      return;
    }
  }

  const record = recordRequest(request);

  if (typeof process.send === 'function') {
    process.send({ type: 'request', request: record });
  }

  if (!isValidRequest(record)) {
    if (typeof process.send === 'function') {
      process.send({ type: 'unexpected-request', request: record });
    }

    await respondWithUnexpected(response, record);
    return;
  }

  if (request.method === 'OPTIONS') {
    sendCorsHeaders(response);
    response.writeHead(204);
    response.end();
    return;
  }

  try {
    if (record.pathname.startsWith(AUTH_PREFIX)) {
      sendCorsHeaders(response);

      if (!(await respondToAuth(request, response, record.pathname))) {
        throw new Error(`Fixture does not emulate ${record.method} ${record.pathname}`);
      }

      return;
    }

    // The session read is answered before the admin guard: it is how the panel learns the permissions.
    if (record.pathname === ADMIN_SESSION_PATH) {
      respondToAdminSession(request, response);
      return;
    }

    if (refuseAdminRequest(request, response)) {
      return;
    }

    await respondToGet(request, response);
  } catch (error) {
    if (typeof process.send === 'function') {
      process.send({
        type: 'unexpected-request',
        request: record,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    sendCorsHeaders(response);
    sendJson(response, 500, {
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

// The runner switches enforcement per pass: the passes with the gate off send no session cookie.
process.on('message', (message) => {
  if (message && typeof message === 'object' && message.type === 'enforce-auth') {
    enforceAuth = message.value === true;
  }
});

server.listen(0, HOST, () => {
  const address = server.address();

  if (!address || typeof address === 'string') {
    throw new Error('Engine fixture failed to bind to an ephemeral loopback port.');
  }

  // `localhost` rather than the loopback address: the panel is served from `localhost`, and the
  // SameSite=Lax session cookie is only sent back to a host on the same site.
  const url = `http://localhost:${address.port}`;

  if (typeof process.send === 'function') {
    process.send({ type: 'ready', url });
  } else {
    process.stdout.write(`${url}\n`);
  }
});

function closeServer() {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

let shuttingDown = false;

async function shutdown() {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  await closeServer();
}

process.on('SIGINT', () => {
  void shutdown().then(() => process.exit(0));
});

process.on('SIGTERM', () => {
  void shutdown().then(() => process.exit(0));
});
