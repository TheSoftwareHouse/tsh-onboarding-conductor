import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { ApiError } from '@/services/api/api-error';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccessContext, type Access } from '@/lib/use-access';
import { Toaster } from '@/components/ui/Toast/Toaster';
import { EncryptionPage } from './EncryptionPage';
import {
  ADD_KEY_SUCCESS_TITLE,
  ROTATION_OFF_SUCCESS_TITLE,
  rotationSetTitle,
} from './constants/encryption-toasts';
import {
  addEncryptionKey,
  fetchEncryptionState,
  requestReencryption,
  setEncryptionRotationInterval,
  type EncryptionKey,
  type EncryptionState,
} from '@/api/encryption/admin-encryption';

vi.mock('@/api/encryption/admin-encryption', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/encryption/admin-encryption')>();

  return {
    ...actual,
    fetchEncryptionState: vi.fn(),
    setEncryptionRotationInterval: vi.fn(),
    addEncryptionKey: vi.fn(),
    requestReencryption: vi.fn(),
  };
});

const mockedFetchEncryptionState = vi.mocked(fetchEncryptionState);
const mockedSetEncryptionRotationInterval = vi.mocked(setEncryptionRotationInterval);
const mockedAddEncryptionKey = vi.mocked(addEncryptionKey);
const mockedRequestReencryption = vi.mocked(requestReencryption);

const RING_CONFLICT_MESSAGE =
  'Another change to the encryption keys landed at the same moment. Reload the page and try again.';

const ACTIVE_KEY_ID = '01a0ae98-ad4d-72ac-9f17-74e08efa00fd';
const PENDING_KEY_ID = '01a0ae98-73f5-7287-b137-2b6ee967156e';
const SUPERSEDED_KEY_ID = '01a0ae98-0000-7000-8000-000000000001';

function createKey(overrides: Partial<EncryptionKey> = {}): EncryptionKey {
  return {
    id: ACTIVE_KEY_ID,
    createdAt: '2026-09-17T09:00:36.572Z',
    createdBy: 'operator-oid',
    activatedAt: '2026-09-17T09:00:51.557Z',
    deletedAt: null,
    active: true,
    pendingActivation: false,
    ...overrides,
  };
}

function createState(overrides: Partial<EncryptionState> = {}): EncryptionState {
  return {
    keys: [createKey()],
    rotation: { interval: '1w', nextRotationAt: '2026-09-24T09:00:36.572Z' },
    progress: { pending: 0, total: 12 },
    reencrypting: false,
    ...overrides,
  };
}

const EMPTY_STATE = createState({ keys: [], progress: { pending: 0, total: 12 } });

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const ALL_ACCESS: Access = {
  can: () => true,
  canInOrganization: () => true,
  isSuperadmin: false,
  organizationRole: 'admin',
  platformRole: null,
};

const READ_ONLY_ACCESS: Access = {
  ...ALL_ACCESS,
  can: (permission) => permission.endsWith(':read'),
};

let access: Access = ALL_ACCESS;

function renderPage(): ReturnType<typeof render> {
  const client = createQueryClient();

  return render(
    <MemoryRouter initialEntries={['/encryption']}>
      <QueryClientProvider client={client}>
        <Toaster>
          <AccessContext.Provider value={access}>
            <EncryptionPage eyebrow="Build" title="Encryption" />
          </AccessContext.Provider>
        </Toaster>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

/** The page's own status line — the first live region; the sweep's progress line is the second. */
function statusLine(): HTMLElement {
  return screen.getAllByRole('status')[0];
}

/** The toast root for `title` — `Toast.Title`/`Description` also carry `data-type`, so this walks to the outermost match. */
async function findToast(title: string): Promise<HTMLElement> {
  const nodes = await screen.findAllByText(title);
  for (const node of nodes) {
    let root: Element | null = null;
    for (let current: Element | null = node; current; current = current.parentElement) {
      if (current.hasAttribute('data-type')) {
        root = current;
      }
    }
    if (root) {
      return root as HTMLElement;
    }
  }
  throw new Error(`No toast root found for "${title}"`);
}

async function renderReady(state: EncryptionState = createState()): Promise<void> {
  mockedFetchEncryptionState.mockResolvedValueOnce(state);
  renderPage();
  await waitFor(() => {
    expect(mockedFetchEncryptionState).toHaveBeenCalledTimes(1);
  });
  await screen.findByRole('region', { name: 'Encryption status' });
}

beforeEach(() => {
  mockedFetchEncryptionState.mockReset();
  mockedSetEncryptionRotationInterval.mockReset();
  mockedAddEncryptionKey.mockReset();
  mockedRequestReencryption.mockReset();
});

afterEach(() => {
  cleanup();
  access = ALL_ACCESS;
});

describe('EncryptionPage', () => {
  it('hides every write control without encryption:write but still shows the state and keys', async () => {
    access = READ_ONLY_ACCESS;

    await renderReady();

    for (const name of ['Add key', 'Re-encrypt all']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('region', { name: 'Key rotation schedule' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Encryption status' })).toBeInTheDocument();
  });

  it('shows the write controls with encryption:write', async () => {
    await renderReady();

    expect(screen.getByRole('button', { name: 'Add key' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Re-encrypt all' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Key rotation schedule' })).toBeInTheDocument();
  });

  it('shows a loading status and nothing else while the state is being fetched', () => {
    const { promise } = deferred<EncryptionState>();
    mockedFetchEncryptionState.mockReturnValueOnce(promise);

    renderPage();

    expect(screen.getByRole('status')).toHaveTextContent('Loading encryption settings…');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Encryption status' })).not.toBeInTheDocument();
  });

  it('explains a failed request instead of showing an empty page', async () => {
    mockedFetchEncryptionState.mockRejectedValueOnce(
      new ApiError('Request failed with status 500.', { status: 500 }),
    );

    renderPage();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Unable to load encryption settings');
    expect(alert).toHaveTextContent('Request failed with status 500.');
    expect(screen.queryByText(/Showing \d+ encryption key/)).not.toBeInTheDocument();
  });

  it('retries a failed request from the failure state', async () => {
    mockedFetchEncryptionState.mockRejectedValueOnce(
      new ApiError('Request failed with status 500.', { status: 500 }),
    );
    renderPage();
    await screen.findByRole('alert');
    mockedFetchEncryptionState.mockResolvedValueOnce(EMPTY_STATE);

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('region', { name: 'Encryption status' })).toBeInTheDocument();
    expect(mockedFetchEncryptionState).toHaveBeenCalledTimes(2);
  });

  it('summarises the state and renders one card per key, in each of the three chip states', async () => {
    await renderReady(
      createState({
        keys: [
          createKey({ id: PENDING_KEY_ID, active: false, pendingActivation: true }),
          createKey(),
          createKey({
            id: SUPERSEDED_KEY_ID,
            createdBy: null,
            active: false,
            deletedAt: '2026-09-17T09:00:36.575Z',
          }),
        ],
      }),
    );

    expect(statusLine()).toHaveTextContent('Encryption is on. Showing 3 encryption keys.');
    expect(
      within(screen.getByRole('region', { name: 'Encryption status' })).getByText('On'),
    ).toBeInTheDocument();

    const pendingCard = screen.getByRole('group', { name: `Encryption key ${PENDING_KEY_ID}` });
    const activeCard = screen.getByRole('group', { name: `Encryption key ${ACTIVE_KEY_ID}` });
    const supersededCard = screen.getByRole('group', {
      name: `Encryption key ${SUPERSEDED_KEY_ID}`,
    });
    expect(within(pendingCard).getByText('Pending activation')).toBeInTheDocument();
    expect(within(activeCard).getByText('Active')).toBeInTheDocument();
    expect(within(supersededCard).getByText('Retired')).toBeInTheDocument();
    expect(within(supersededCard).getByText('Added outside the panel')).toBeInTheDocument();
  });

  it('shows the empty key message when the ring has no keys yet', async () => {
    await renderReady(EMPTY_STATE);

    expect(statusLine()).toHaveTextContent('Encryption is on. Showing 0 encryption keys.');
    expect(screen.getByText('No encryption keys yet')).toBeInTheDocument();
  });

  it('reads Encrypting while the sweep has rows left, and offers no switch to turn encryption off', async () => {
    await renderReady(createState({ progress: { pending: 5, total: 12 } }));

    expect(statusLine()).toHaveTextContent(
      'Encryption is on. Stored data is still being encrypted. Showing 1 encryption key.',
    );
    expect(
      within(screen.getByRole('region', { name: 'Encryption status' })).getByText('Encrypting'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /turn encryption/i })).not.toBeInTheDocument();
  });

  it('requires a two-click confirm before adding a key, then reports success and refetches', async () => {
    const user = userEvent.setup();
    await renderReady();

    mockedAddEncryptionKey.mockResolvedValueOnce(PENDING_KEY_ID);
    mockedFetchEncryptionState.mockResolvedValueOnce(
      createState({
        keys: [
          createKey({ id: PENDING_KEY_ID, active: false, pendingActivation: true }),
          createKey(),
        ],
        progress: { pending: 12, total: 12 },
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Add key' }));
    expect(mockedAddEncryptionKey).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Confirm add key' }));

    await waitFor(() => {
      expect(mockedAddEncryptionKey).toHaveBeenCalledTimes(1);
    });
    const toast = await findToast(ADD_KEY_SUCCESS_TITLE);
    expect(toast).toHaveAttribute('data-type', 'success');
    await waitFor(() => {
      expect(statusLine()).toHaveTextContent(
        'Encryption is on. Stored data is still being encrypted. Showing 2 encryption keys.',
      );
    });
    expect(mockedFetchEncryptionState).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole('group', { name: `Encryption key ${PENDING_KEY_ID}` }),
    ).toBeInTheDocument();
  });

  it('reports a refused add-key request without refetching', async () => {
    const user = userEvent.setup();
    await renderReady();

    mockedAddEncryptionKey.mockRejectedValueOnce(
      new ApiError(RING_CONFLICT_MESSAGE, {
        status: 409,
        code: 'ENCRYPTION_KEY_RING_CONFLICT',
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Add key' }));
    await user.click(screen.getByRole('button', { name: 'Confirm add key' }));

    const toast = await findToast('Unable to add a key:');
    expect(toast).toHaveAttribute('data-type', 'error');
    expect(within(toast).getByText(RING_CONFLICT_MESSAGE)).toBeInTheDocument();
    expect(mockedFetchEncryptionState).toHaveBeenCalledTimes(1);
  });

  it('requests re-encryption behind a two-click confirm, and reports it as accepted', async () => {
    const user = userEvent.setup();
    await renderReady();

    const stillReencrypting = createState({
      reencrypting: true,
      progress: { pending: 5, total: 12 },
    });
    mockedRequestReencryption.mockResolvedValueOnce(stillReencrypting);

    await user.click(screen.getByRole('button', { name: 'Re-encrypt all' }));
    expect(mockedRequestReencryption).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Confirm re-encrypt' }));

    await waitFor(() => {
      expect(mockedRequestReencryption).toHaveBeenCalledTimes(1);
    });
    const toast = await findToast(
      'Re-encrypting stored onboardings. This continues in the background; a second toast reports the result.',
    );
    expect(toast).toHaveAttribute('data-type', 'progress');
    expect(mockedFetchEncryptionState).toHaveBeenCalledTimes(1);
  });

  it('reports a refused re-encrypt request without refetching', async () => {
    const user = userEvent.setup();
    await renderReady();

    mockedRequestReencryption.mockRejectedValueOnce(
      new ApiError(RING_CONFLICT_MESSAGE, {
        status: 409,
        code: 'ENCRYPTION_KEY_RING_CONFLICT',
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Re-encrypt all' }));
    await user.click(screen.getByRole('button', { name: 'Confirm re-encrypt' }));

    const toast = await findToast('Unable to re-encrypt stored onboardings:');
    expect(toast).toHaveAttribute('data-type', 'error');
    expect(mockedFetchEncryptionState).toHaveBeenCalledTimes(1);
  });

  it('applies a chosen rotation interval on the first change and reports it', async () => {
    const user = userEvent.setup();
    await renderReady();

    const scheduled = createState({
      rotation: { interval: '48h', nextRotationAt: '2099-09-19T09:00:36.572Z' },
    });
    mockedSetEncryptionRotationInterval.mockResolvedValueOnce(scheduled);

    await user.selectOptions(screen.getByLabelText('Automatic key rotation'), 'Every 48 hours');

    expect(mockedSetEncryptionRotationInterval).toHaveBeenCalledWith('48h');
    const toast = await findToast(rotationSetTitle('48h'));
    expect(toast).toHaveAttribute('data-type', 'success');
    await waitFor(() => {
      expect(statusLine()).toHaveTextContent('Encryption is on. Showing 1 encryption key.');
    });
    expect(mockedFetchEncryptionState).toHaveBeenCalledTimes(1);
  });

  it('turns automatic rotation off, and says the key then changes only on request', async () => {
    const user = userEvent.setup();
    await renderReady();

    mockedSetEncryptionRotationInterval.mockResolvedValueOnce(
      createState({ rotation: { interval: null, nextRotationAt: null } }),
    );

    await user.selectOptions(
      screen.getByLabelText('Automatic key rotation'),
      'Off — rotate only on request',
    );

    expect(mockedSetEncryptionRotationInterval).toHaveBeenCalledWith(null);
    const toast = await findToast(ROTATION_OFF_SUCCESS_TITLE);
    expect(toast).toHaveAttribute('data-type', 'success');
  });

  it('reports a refused schedule change without touching the state', async () => {
    const user = userEvent.setup();
    await renderReady();

    mockedSetEncryptionRotationInterval.mockRejectedValueOnce(
      new ApiError(RING_CONFLICT_MESSAGE, {
        status: 409,
        code: 'ENCRYPTION_KEY_RING_CONFLICT',
      }),
    );

    await user.selectOptions(screen.getByLabelText('Automatic key rotation'), 'Every 2 weeks');

    const toast = await findToast('Unable to change automatic key rotation:');
    expect(toast).toHaveAttribute('data-type', 'error');
    expect(within(toast).getByText(RING_CONFLICT_MESSAGE)).toBeInTheDocument();
    expect(mockedFetchEncryptionState).toHaveBeenCalledTimes(1);
  });

  it('offers no Refresh control: the state is re-read only while a change is in flight', async () => {
    await renderReady();

    expect(screen.queryByRole('button', { name: 'Refresh' })).not.toBeInTheDocument();
  });

  it('words the progress line for the sweep onto the active key', async () => {
    await renderReady(createState({ progress: { pending: 5, total: 12 } }));

    expect(
      screen.getByText('Encrypting stored data onto the active key: 7 of 12 done, 5 remaining.'),
    ).toBeInTheDocument();
  });

  it('hides the progress line once nothing is pending', async () => {
    await renderReady(createState({ progress: { pending: 0, total: 12 } }));

    expect(screen.queryByText(/stored onboardings/)).not.toBeInTheDocument();
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });
});
