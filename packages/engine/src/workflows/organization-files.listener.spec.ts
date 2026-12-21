import { OrganizationCreatedListeners } from '../auth/organization-created-listeners';
import { OrganizationFilesListener } from './organization-files.listener';
import type { WorkflowRegistryService } from './workflow-registry.service';

describe('OrganizationFilesListener', () => {
  it('publishes the files into a created organisation once registered', async () => {
    const listeners = new OrganizationCreatedListeners();
    const publishFilesInto = jest.fn().mockResolvedValue(undefined);
    new OrganizationFilesListener(listeners, {
      publishFilesInto,
    } as unknown as WorkflowRegistryService).onModuleInit();

    await listeners.notify('org-1');

    expect(publishFilesInto).toHaveBeenCalledWith('org-1');
  });
});
