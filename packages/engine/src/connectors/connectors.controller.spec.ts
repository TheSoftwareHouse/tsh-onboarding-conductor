import { GUARDS_METADATA, HTTP_CODE_METADATA } from '@nestjs/common/constants';
import type { ArgumentMetadata } from '@nestjs/common';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { ADMIN_ACCESS_UNKNOWN_ACTOR } from '../audit/audit.types';
import { ADMIN_PERMISSION_METADATA, AdminSessionGuard } from '../auth/admin-session.guard';
import type {
  ConnectorSettingsAdminService,
  ConnectorSettingsView,
} from './connector-settings-admin.service';
import { ConnectorsController } from './connectors.controller';
import { ConnectorNotFoundException } from './errors/connector-not-found.exception';
import { PatchConnectorSettingsRequestDto } from './dto/patch-connector-settings.request.dto';
import { ReplaceConnectorSettingsQueryDto } from './dto/replace-connector-settings.query.dto';
import { UpdateConnectorSettingsRequestDto } from './dto/update-connector-settings.request.dto';

const noReplaceQuery = new ReplaceConnectorSettingsQueryDto();

const createServiceStub = (): jest.Mocked<ConnectorSettingsAdminService> =>
  ({
    findSettings: jest.fn(),
    listSettings: jest.fn(),
    listOptions: jest.fn(),
    replaceSettings: jest.fn(),
    mergeSettings: jest.fn(),
    removeSettings: jest.fn(),
  }) as unknown as jest.Mocked<ConnectorSettingsAdminService>;

const buildView = (overrides: Partial<ConnectorSettingsView> = {}): ConnectorSettingsView => ({
  id: 'sendgrid_email',
  type: 'email_delivery',
  scope: 'built-in',
  name: 'sendgrid_email',
  configured: true,
  settings: [
    { key: 'apiKey', secret: true, required: true, source: 'stored' },
    { key: 'from', secret: false, required: true, source: 'stored', value: 'ops@tsh.io' },
    { key: 'unused', secret: true, required: false, source: 'unset' },
  ],
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedBy: 'operator-oid',
  ...overrides,
});

describe('ConnectorsController', () => {
  it('guards listOptions with workflow:read, so a workflow editor needs no connector permission', () => {
    const handler = ConnectorsController.prototype.listOptions;

    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toContain(AdminSessionGuard);
    expect(Reflect.getMetadata(ADMIN_PERMISSION_METADATA, handler)).toEqual({
      resource: 'workflow',
      action: 'read',
    });
  });

  it('declares options before the :connectorId route, which would otherwise take it', () => {
    const names = Object.getOwnPropertyNames(ConnectorsController.prototype);

    expect(names.indexOf('listOptions')).toBeLessThan(names.indexOf('get'));
  });

  describe('listOptions', () => {
    it('answers id, name, type and configured only', async () => {
      const service = createServiceStub();
      service.listOptions.mockResolvedValue([
        { id: 'smtp', name: 'SMTP', type: 'email_delivery', configured: false },
      ]);
      const controller = new ConnectorsController(service);

      const response = await controller.listOptions();

      expect(response).toEqual({
        connectors: [{ id: 'smtp', name: 'SMTP', type: 'email_delivery', configured: false }],
      });
    });
  });

  it.each([
    ['list', 'read'],
    ['get', 'read'],
    ['replace', 'write'],
    ['patch', 'write'],
    ['remove', 'write'],
  ] as const)('guards %s with the connector:%s permission', (method, action) => {
    const handler = ConnectorsController.prototype[method];

    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toContain(AdminSessionGuard);
    expect(Reflect.getMetadata(ADMIN_PERMISSION_METADATA, handler)).toEqual({
      resource: 'connector',
      action,
    });
  });

  describe('list', () => {
    it('maps every connector to the response shape, omitting secret values and serializing updatedAt', async () => {
      const service = createServiceStub();
      service.listSettings.mockResolvedValue([
        buildView(),
        buildView({ id: 'smtp', type: 'email_delivery', name: 'smtp', scope: 'users' }),
      ]);
      const controller = new ConnectorsController(service);

      const response = await controller.list();

      expect(response.connectors).toHaveLength(2);
      const [sendgrid, smtp] = response.connectors;
      expect(sendgrid.updatedAt).toBe('2026-01-01T00:00:00.000Z');
      expect(sendgrid.scope).toBe('built-in');
      const secretSetting = sendgrid.settings.find((setting) => setting.key === 'apiKey');
      expect(secretSetting?.value).toBeUndefined();
      const plainSetting = sendgrid.settings.find((setting) => setting.key === 'from');
      expect(plainSetting?.value).toBe('ops@tsh.io');
      expect(smtp.id).toBe('smtp');
      expect(smtp.scope).toBe('users');
    });
  });

  describe('get', () => {
    it('reports every declared source verbatim', async () => {
      const service = createServiceStub();
      service.findSettings.mockResolvedValue(buildView());
      const controller = new ConnectorsController(service);

      const response = await controller.get('sendgrid_email');

      expect(service.findSettings).toHaveBeenCalledWith('sendgrid_email');
      expect(response.settings.map((setting) => setting.source)).toEqual([
        'stored',
        'stored',
        'unset',
      ]);
      expect(response.updatedAt).toBe('2026-01-01T00:00:00.000Z');
      expect(response.updatedBy).toBe('operator-oid');
      expect(response.scope).toBe('built-in');
    });

    it('lets an unknown connector type surface as the service own 404', async () => {
      const service = createServiceStub();
      service.findSettings.mockRejectedValue(new ConnectorNotFoundException());
      const controller = new ConnectorsController(service);

      await expect(controller.get('nope')).rejects.toThrow(ConnectorNotFoundException);
    });
  });

  describe('replace', () => {
    const metadata: ArgumentMetadata = {
      type: 'body',
      metatype: UpdateConnectorSettingsRequestDto,
      data: '',
    };
    const validationPipe = new ValidationPipe({ whitelist: true, transform: true });

    it('rejects a body whose settings is not an object', async () => {
      await expect(
        validationPipe.transform({ settings: 'not-an-object' }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('accepts a well-shaped settings map', async () => {
      const dto = (await validationPipe.transform(
        { settings: { apiKey: 'sk-live' } },
        metadata,
      )) as UpdateConnectorSettingsRequestDto;

      expect(dto.settings).toEqual({ apiKey: 'sk-live' });
    });

    it('resolves updated_by from the session user id and forwards the validated settings', async () => {
      const service = createServiceStub();
      service.replaceSettings.mockResolvedValue(buildView());
      const controller = new ConnectorsController(service);
      const dto = new UpdateConnectorSettingsRequestDto();
      dto.settings = { apiKey: 'sk-live' };

      await controller.replace('sendgrid_email', dto, noReplaceQuery, {
        adminSession: { userId: 'operator-oid' },
      } as never);

      expect(service.replaceSettings).toHaveBeenCalledWith(
        'sendgrid_email',
        { apiKey: 'sk-live' },
        'operator-oid',
        false,
      );
    });

    it('resolves the unknown-actor constant with no adminSession on the request, without throwing', async () => {
      const service = createServiceStub();
      service.replaceSettings.mockResolvedValue(buildView());
      const controller = new ConnectorsController(service);
      const dto = new UpdateConnectorSettingsRequestDto();
      dto.settings = { apiKey: 'sk-live' };

      await controller.replace('sendgrid_email', dto, noReplaceQuery, {} as never);

      expect(service.replaceSettings).toHaveBeenCalledWith(
        'sendgrid_email',
        { apiKey: 'sk-live' },
        ADMIN_ACCESS_UNKNOWN_ACTOR,
        false,
      );
    });

    it('forwards `replace=true` from the query string as the opt-in flag', async () => {
      const service = createServiceStub();
      service.replaceSettings.mockResolvedValue(buildView());
      const controller = new ConnectorsController(service);
      const dto = new UpdateConnectorSettingsRequestDto();
      dto.settings = { apiKey: 'sk-live' };
      const query = new ReplaceConnectorSettingsQueryDto();
      query.replace = 'true';

      await controller.replace('sendgrid_email', dto, query, {} as never);

      expect(service.replaceSettings).toHaveBeenCalledWith(
        'sendgrid_email',
        { apiKey: 'sk-live' },
        ADMIN_ACCESS_UNKNOWN_ACTOR,
        true,
      );
    });
  });

  describe('patch', () => {
    const metadata: ArgumentMetadata = {
      type: 'body',
      metatype: PatchConnectorSettingsRequestDto,
      data: '',
    };
    const validationPipe = new ValidationPipe({ whitelist: true, transform: true });

    it('rejects a body whose settings is not an object', async () => {
      await expect(
        validationPipe.transform({ settings: 'not-an-object' }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('accepts a settings map whose values are strings or null', async () => {
      const dto = (await validationPipe.transform(
        { settings: { from: 'ops@tsh.io', apiKey: null } },
        metadata,
      )) as PatchConnectorSettingsRequestDto;

      expect(dto.settings).toEqual({ from: 'ops@tsh.io', apiKey: null });
      expect(dto.settings.apiKey).toBeNull();
    });

    it('delegates to mergeSettings with the body settings and the resolved operator, returning the response shape', async () => {
      const service = createServiceStub();
      service.mergeSettings.mockResolvedValue(buildView());
      const controller = new ConnectorsController(service);
      const dto = new PatchConnectorSettingsRequestDto();
      dto.settings = { from: 'ops@tsh.io', apiKey: null };

      const response = await controller.patch('sendgrid_email', dto, {
        adminSession: { userId: 'operator-oid' },
      } as never);

      expect(service.mergeSettings).toHaveBeenCalledWith(
        'sendgrid_email',
        { from: 'ops@tsh.io', apiKey: null },
        'operator-oid',
      );
      expect(response.id).toBe('sendgrid_email');
      expect(response.type).toBe('email_delivery');
      const secretSetting = response.settings.find((setting) => setting.key === 'apiKey');
      expect(secretSetting?.value).toBeUndefined();
    });

    it('resolves the unknown-actor constant with no adminSession on the request', async () => {
      const service = createServiceStub();
      service.mergeSettings.mockResolvedValue(buildView());
      const controller = new ConnectorsController(service);
      const dto = new PatchConnectorSettingsRequestDto();
      dto.settings = { from: 'ops@tsh.io' };

      await controller.patch('sendgrid_email', dto, {} as never);

      expect(service.mergeSettings).toHaveBeenCalledWith(
        'sendgrid_email',
        { from: 'ops@tsh.io' },
        ADMIN_ACCESS_UNKNOWN_ACTOR,
      );
    });
  });

  describe('remove', () => {
    it('answers 204, resolves the operator identity and calls through to the service', async () => {
      const service = createServiceStub();
      service.removeSettings.mockResolvedValue(undefined);
      const controller = new ConnectorsController(service);

      await expect(
        controller.remove('sendgrid_email', {
          adminSession: { userId: 'operator-oid' },
        } as never),
      ).resolves.toBeUndefined();
      expect(service.removeSettings).toHaveBeenCalledWith('sendgrid_email', 'operator-oid');

      const httpCode = Reflect.getMetadata(
        HTTP_CODE_METADATA,
        ConnectorsController.prototype.remove,
      ) as number | undefined;
      expect(httpCode).toBe(204);
    });

    it('resolves the unknown-actor constant with no adminSession on the request', async () => {
      const service = createServiceStub();
      service.removeSettings.mockResolvedValue(undefined);
      const controller = new ConnectorsController(service);

      await controller.remove('sendgrid_email', {} as never);

      expect(service.removeSettings).toHaveBeenCalledWith(
        'sendgrid_email',
        ADMIN_ACCESS_UNKNOWN_ACTOR,
      );
    });
  });
});
