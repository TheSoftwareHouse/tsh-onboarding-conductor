import '@testing-library/jest-dom/vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renameOrganization } from '@/api/organization/organization';
import { createQueryClient } from '@/services/query-client/create-query-client';
import { GeneralSection } from './GeneralSection';

vi.mock('@/api/organization/organization', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/organization/organization')>()),
  renameOrganization: vi.fn(),
}));

const { mockedSuccessToast, mockedErrorToast } = vi.hoisted(() => ({
  mockedSuccessToast: vi.fn(),
  mockedErrorToast: vi.fn(),
}));

vi.mock('@/components/ui/Toast/toast-manager', () => ({
  showSuccessToast: mockedSuccessToast,
  showErrorToast: mockedErrorToast,
}));

const ORGANIZATION = { id: 'org-1', name: 'Acme' };

function renderSection(canRename: boolean) {
  const client = createQueryClient();
  const view = (organization: typeof ORGANIZATION) => (
    <QueryClientProvider client={client}>
      <GeneralSection organization={organization} canRename={canRename} />
    </QueryClientProvider>
  );
  const result = render(view(ORGANIZATION));

  return {
    ...result,
    rerenderWith: (organization: typeof ORGANIZATION) => result.rerender(view(organization)),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(renameOrganization).mockResolvedValue({} as never);
});

afterEach(() => {
  cleanup();
});

describe('GeneralSection', () => {
  it('saves the trimmed name and reports it', async () => {
    const user = userEvent.setup();
    renderSection(true);

    const input = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(input);
    await user.type(input, '  Globex  ');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(renameOrganization).toHaveBeenCalledWith('org-1', 'Globex'));
    await waitFor(() => expect(mockedSuccessToast).toHaveBeenCalledWith('Organization renamed'));
    expect(screen.getByText('org-1')).toBeInTheDocument();
    expect(input).toHaveValue('Globex');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('disables Save and Discard while the name is unchanged', async () => {
    const user = userEvent.setup();
    renderSection(true);

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Discard changes' })).toBeDisabled();

    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'x');

    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Discard changes' })).toBeEnabled();
  });

  it('restores the saved name on Discard', async () => {
    const user = userEvent.setup();
    renderSection(true);

    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'x');
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));

    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Acme');
  });

  it('shows a name refetched from the server when the field is untouched', async () => {
    const user = userEvent.setup();
    const { rerenderWith } = renderSection(true);

    rerenderWith({ ...ORGANIZATION, name: 'Globex' });

    const input = screen.getByRole('textbox', { name: 'Name' });
    await waitFor(() => expect(input).toHaveValue('Globex'));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

    await user.type(input, 'x');
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));

    expect(input).toHaveValue('Globex');
  });

  it('keeps an edit in progress when a refetched name arrives', async () => {
    const user = userEvent.setup();
    const { rerenderWith } = renderSection(true);

    const input = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(input);
    await user.type(input, 'Initech');
    rerenderWith({ ...ORGANIZATION, name: 'Globex' });

    await waitFor(() => expect(input).toHaveValue('Initech'));
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));

    expect(input).toHaveValue('Globex');
  });

  it('refuses a whitespace-only name without calling the API', async () => {
    const user = userEvent.setup();
    renderSection(true);

    const input = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(input);
    await user.type(input, '   ');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Enter a name.');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(/Enter a name\./);
    expect(renameOrganization).not.toHaveBeenCalled();
  });

  it('keeps the edited value and shows an error toast when the rename fails', async () => {
    vi.mocked(renameOrganization).mockRejectedValue(new Error('Boom'));
    const user = userEvent.setup();
    renderSection(true);

    const input = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(input);
    await user.type(input, 'Globex');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(mockedErrorToast).toHaveBeenCalledWith('Organization not renamed', 'Boom'),
    );
    expect(input).toHaveValue('Globex');
    expect(mockedSuccessToast).not.toHaveBeenCalled();
  });

  it('shows a manager the name and ID as text, with no form', () => {
    renderSection(false);

    expect(screen.getByText('Acme')).toBeInTheDocument();
    expect(screen.getByText('org-1')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('renders nothing parent-related', () => {
    renderSection(true);

    expect(screen.queryByText(/parent/i)).not.toBeInTheDocument();
  });
});
