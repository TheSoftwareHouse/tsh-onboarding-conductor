import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agreementQueries } from '@/api/agreements/agreement-queries';
import { publishAgreement, type PublishedAgreement } from '@/api/agreements/agreement-publish';
import { showErrorToast, showSuccessToast } from '@/components/ui/Toast/toast-manager';
import { ApiError } from '@/services/api/api-error';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { PublishAgreementDialog, type PublishAgreementDialogProps } from './PublishAgreementDialog';

vi.mock('@/api/agreements/agreement-publish', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/agreements/agreement-publish')>();
  return { ...actual, publishAgreement: vi.fn() };
});

vi.mock('@/components/ui/Toast/toast-manager', () => ({
  showSuccessToast: vi.fn(),
  showErrorToast: vi.fn(),
}));

const mockedPublish = vi.mocked(publishAgreement);

const PUBLISHED: PublishedAgreement = {
  id: '0193f2c4-7a1e-7d40-9b8e-51c2a0e4f6d3',
  key: 'kyb-terms',
  type: 'terms_and_conditions',
  version: 1,
  publishedAt: '2026-12-07T10:00:00.000Z',
};

const NEW_VERSION: PublishAgreementDialogProps = {
  mode: 'newVersion',
  agreementKey: 'eu-b2c-terms',
  type: 'terms_and_conditions',
  currentVersion: 3,
};

function LocationProbe() {
  return <p data-testid="location">{useLocation().pathname}</p>;
}

function renderDialog(props: PublishAgreementDialogProps, client = createQueryClient()) {
  render(
    <MemoryRouter initialEntries={['/agreements']}>
      <QueryClientProvider client={client}>
        <PublishAgreementDialog {...props} />
        <Routes>
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

function mismatchError(): ApiError {
  return new ApiError('Conflict', {
    status: 409,
    code: 'AGREEMENT_VERSION_MISMATCH',
    body: {
      code: 'AGREEMENT_VERSION_MISMATCH',
      key: 'kyb-terms',
      expectedVersion: 1,
      currentVersion: 2,
    },
  });
}

function conflictError(): ApiError {
  return new ApiError('Conflict', {
    status: 409,
    code: 'AGREEMENT_VERSION_CONFLICT',
    body: { code: 'AGREEMENT_VERSION_CONFLICT' },
  });
}

beforeEach(() => {
  mockedPublish.mockReset();
  vi.mocked(showSuccessToast).mockReset();
  vi.mocked(showErrorToast).mockReset();
});

afterEach(() => {
  cleanup();
});

describe('PublishAgreementDialog, new version', () => {
  it('shows the version change, the consequence and the warning', async () => {
    const user = userEvent.setup();
    renderDialog(NEW_VERSION);

    await user.click(screen.getByRole('button', { name: 'Publish version 4' }));

    const dialog = await screen.findByRole('dialog', { name: 'Publish version 4' });
    expect(within(dialog).getByText('eu-b2c-terms')).toBeInTheDocument();
    expect(within(dialog).getByText('Terms and conditions')).toBeInTheDocument();
    expect(within(dialog).getByText('v3')).toBeInTheDocument();
    expect(within(dialog).getByText('v4')).toBeInTheDocument();
    expect(
      within(dialog).getByText('Customers who accepted an earlier version are not asked again.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/Make the v4 text available/)).toBeInTheDocument();
  });

  it('publishes with the next version expected, then closes and toasts', async () => {
    const user = userEvent.setup();
    mockedPublish.mockResolvedValueOnce({ ...PUBLISHED, key: 'eu-b2c-terms', version: 4 });
    renderDialog(NEW_VERSION);

    await user.click(screen.getByRole('button', { name: 'Publish version 4' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Publish version 4' }));

    await waitFor(() => {
      expect(mockedPublish).toHaveBeenCalledWith({
        key: 'eu-b2c-terms',
        type: 'terms_and_conditions',
        expectedVersion: 4,
      });
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(showSuccessToast).toHaveBeenCalledWith('Published eu-b2c-terms v4');
    expect(screen.getByTestId('location')).toHaveTextContent('/agreements');
  });

  it('toasts that someone published first on a mismatch and closes', async () => {
    const user = userEvent.setup();
    mockedPublish.mockRejectedValueOnce(mismatchError());
    renderDialog(NEW_VERSION);

    await user.click(screen.getByRole('button', { name: 'Publish version 4' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Publish version 4' }));

    await waitFor(() => {
      expect(showErrorToast).toHaveBeenCalledWith(
        'Could not publish',
        expect.stringContaining('Someone published eu-b2c-terms first'),
      );
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('treats a concurrent-publish conflict like a mismatch and invalidates only the narrow keys', async () => {
    const user = userEvent.setup();
    mockedPublish.mockRejectedValueOnce(conflictError());
    const client = createQueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    renderDialog(NEW_VERSION, client);

    await user.click(screen.getByRole('button', { name: 'Publish version 4' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Publish version 4' }));

    await waitFor(() => {
      expect(showErrorToast).toHaveBeenCalledWith(
        'Could not publish',
        'Someone published eu-b2c-terms first. Review the new version, then publish again.',
      );
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(invalidate).toHaveBeenCalledWith({ queryKey: agreementQueries.lists() });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: agreementQueries.detailsFor('eu-b2c-terms'),
    });
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: agreementQueries.all() });
  });

  it('invalidates only the lists and the family on success', async () => {
    const user = userEvent.setup();
    mockedPublish.mockResolvedValueOnce({ ...PUBLISHED, key: 'eu-b2c-terms', version: 4 });
    const client = createQueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    renderDialog(NEW_VERSION, client);

    await user.click(screen.getByRole('button', { name: 'Publish version 4' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Publish version 4' }));

    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: agreementQueries.lists() });
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: agreementQueries.detailsFor('eu-b2c-terms'),
    });
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: agreementQueries.all() });
  });

  it('toasts any other failure and keeps the dialog open', async () => {
    const user = userEvent.setup();
    mockedPublish.mockRejectedValueOnce(new ApiError('Request failed with status 500.'));
    renderDialog(NEW_VERSION);

    await user.click(screen.getByRole('button', { name: 'Publish version 4' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Publish version 4' }));

    await waitFor(() => {
      expect(showErrorToast).toHaveBeenCalledWith(
        'Could not publish the agreement',
        'Request failed with status 500.',
      );
    });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('PublishAgreementDialog, new agreement', () => {
  async function openDialog() {
    const user = userEvent.setup();
    renderDialog({ mode: 'newAgreement' });
    await user.click(screen.getByRole('button', { name: 'New agreement' }));
    const dialog = await screen.findByRole('dialog', { name: 'New agreement' });
    return { user, dialog };
  }

  it('shows the key and type fields with their hints', async () => {
    const { dialog } = await openDialog();

    expect(within(dialog).getByLabelText('Key')).toHaveAttribute('placeholder', 'kyb-terms');
    expect(within(dialog).getByText(/Workflows reference the agreement by this key/)).toBeVisible();
    expect(within(dialog).getByText('Terms and conditions')).toBeInTheDocument();
    expect(
      within(dialog).getByText('Belongs to the agreement: every later version keeps this type.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Publish version 1' })).toBeInTheDocument();
  });

  it('refuses a key that breaks the pattern without calling the engine', async () => {
    const { user, dialog } = await openDialog();

    await user.type(within(dialog).getByLabelText('Key'), 'KYB Terms');
    await user.click(within(dialog).getByRole('button', { name: 'Publish version 1' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Use lowercase letters, digits and dashes',
    );
    expect(mockedPublish).not.toHaveBeenCalled();
  });

  it('publishes version 1, toasts and opens the family', async () => {
    const { user, dialog } = await openDialog();
    mockedPublish.mockResolvedValueOnce(PUBLISHED);

    await user.type(within(dialog).getByLabelText('Key'), 'kyb-terms');
    await user.click(within(dialog).getByRole('button', { name: 'Publish version 1' }));

    await waitFor(() => {
      expect(mockedPublish).toHaveBeenCalledWith({
        key: 'kyb-terms',
        type: 'terms_and_conditions',
        expectedVersion: 1,
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent('/agreements/kyb-terms');
    });
    expect(showSuccessToast).toHaveBeenCalledWith('Published kyb-terms v1');
  });

  it('shows the taken-key error inline on a concurrent-create conflict', async () => {
    const { user, dialog } = await openDialog();
    mockedPublish.mockRejectedValueOnce(conflictError());

    await user.type(within(dialog).getByLabelText('Key'), 'kyb-terms');
    await user.click(within(dialog).getByRole('button', { name: 'Publish version 1' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'An agreement with the key kyb-terms already exists.',
    );
    expect(showErrorToast).not.toHaveBeenCalled();
  });

  it('shows the taken-key error inline with a link to the family', async () => {
    const { user, dialog } = await openDialog();
    mockedPublish.mockRejectedValueOnce(mismatchError());

    await user.type(within(dialog).getByLabelText('Key'), 'kyb-terms');
    await user.click(within(dialog).getByRole('button', { name: 'Publish version 1' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(
      'An agreement with the key kyb-terms already exists. Open it to publish a new version.',
    );
    expect(within(alert).getByRole('link', { name: 'Open it' })).toHaveAttribute(
      'href',
      '/agreements/kyb-terms',
    );
    expect(within(dialog).getByLabelText('Key')).toHaveAttribute('aria-invalid', 'true');
    expect(showErrorToast).not.toHaveBeenCalled();
  });
});
