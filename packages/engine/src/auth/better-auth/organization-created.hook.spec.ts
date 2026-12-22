import { OrganizationCreatedListeners } from '../organization-created-listeners';
import { runOrganizationCreatedListeners } from './organization-created.hook';

describe('runOrganizationCreatedListeners', () => {
  it('calls every registered listener with the new organisation', async () => {
    const listeners = new OrganizationCreatedListeners();
    const first = jest.fn().mockResolvedValue(undefined);
    const second = jest.fn().mockResolvedValue(undefined);
    listeners.register({ onOrganizationCreated: first });
    listeners.register({ onOrganizationCreated: second });

    await runOrganizationCreatedListeners('org-1', listeners);

    expect(first).toHaveBeenCalledWith('org-1');
    expect(second).toHaveBeenCalledWith('org-1');
  });

  it('does not reject when a listener fails, and still runs the others', async () => {
    const listeners = new OrganizationCreatedListeners();
    const after = jest.fn().mockResolvedValue(undefined);
    listeners.register({ onOrganizationCreated: jest.fn().mockRejectedValue(new Error('boom')) });
    listeners.register({ onOrganizationCreated: after });

    await expect(runOrganizationCreatedListeners('org-1', listeners)).resolves.toBeUndefined();
    expect(after).toHaveBeenCalledWith('org-1');
  });
});
