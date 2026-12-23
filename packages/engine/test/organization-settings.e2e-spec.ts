import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createOperator, deleteOperators, type Operator } from './admin-session.support';
import { AuditLogEntity } from '../src/audit/entity/audit-log.entity';
import { DEVELOPMENT_ENCRYPTION_KEY } from '../src/config/encryption.config';
import { startE2eServer } from './e2e-server';

// The engine refuses to start without a master key (ADR 0068). The stack's own key is the
// `.env.dist` development key, so a data key left in the shared volume is one this app can unwrap.
const ORIGINAL_ENCRYPTION_KEY = process.env.ENCRYPTION_KEY;
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY ?? DEVELOPMENT_ENCRYPTION_KEY;

const SETTINGS_URL = '/v1/admin/organization/settings';
const SETTINGS_CHANGED_ACTION = 'organization.settings_changed';

type SettingsRow = {
  organization_id: string;
  local_record: string;
  general_notification_url: string | null;
  updated_at: Date;
};
type AuditRow = { resource_type: string; metadata: Record<string, unknown> };

describe('organization settings (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let admin: Operator;
  let manager: Operator;
  // Settings belong to the default organization, a table the suite shares with the volume: the rows
  // present at start are set aside and put back.
  let savedRows: SettingsRow[] = [];

  const getApp = (): NestExpressApplication => {
    if (!app) {
      throw new Error('Test app not initialized');
    }

    return app;
  };

  const http = () => request(getApp().getHttpServer());
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T[]> =>
    getApp().get(DataSource).query(sql, parameters) as Promise<T[]>;

  const settingsRows = () =>
    query<SettingsRow>(
      'SELECT organization_id, local_record, general_notification_url, updated_at FROM organization_settings',
    );

  // The admin is created by this suite, so its audit rows are exactly the ones its calls wrote.
  // Through the entity, so the transformer decrypts `metadata` (ADR 0068).
  const changeRows = async (): Promise<AuditRow[]> => {
    const rows = await getApp()
      .get(DataSource)
      .getRepository(AuditLogEntity)
      .find({ where: { action: SETTINGS_CHANGED_ACTION, actorId: admin.userId } });

    return rows.map((row) => ({
      resource_type: row.resourceType,
      metadata: row.metadata as Record<string, unknown>,
    }));
  };

  // The rows written since `before`, whatever order the database returns them in.
  const changesSince = async (before: AuditRow[]): Promise<AuditRow[]> => {
    const remaining = before.map((row) => JSON.stringify(row));

    return (await changeRows()).filter((row) => {
      const index = remaining.indexOf(JSON.stringify(row));

      if (index === -1) {
        return true;
      }

      remaining.splice(index, 1);

      return false;
    });
  };

  beforeAll(async () => {
    process.env.ADMIN_AUTH_ENABLED = 'true';
    process.env.ADMIN_PANEL_ORIGIN = 'http://localhost:5173';
    process.env.CLIENT_WEBHOOK_BASE_URL = '';

    const { AppModule } = await import('../src/app.module');

    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>({ bodyParser: false });
    app.useBodyParser('json', { strict: false });
    app.useBodyParser('urlencoded', { extended: true });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await startE2eServer(app);

    admin = await createOperator(app, { organizationRole: 'admin', twoFactor: true });
    manager = await createOperator(app, { organizationRole: 'manager', twoFactor: true });

    savedRows = await settingsRows();
    await query('DELETE FROM organization_settings');
  });

  afterAll(async () => {
    let cleanupFailure: unknown;

    if (app) {
      try {
        await query(`DELETE FROM audit_log WHERE action = $1 AND actor_id = $2`, [
          SETTINGS_CHANGED_ACTION,
          admin.userId,
        ]);
        await query('DELETE FROM organization_settings');

        for (const row of savedRows) {
          await query(
            `INSERT INTO organization_settings
               (organization_id, local_record, general_notification_url, updated_at)
             VALUES ($1, $2, $3, $4)`,
            [row.organization_id, row.local_record, row.general_notification_url, row.updated_at],
          );
        }

        await deleteOperators(app);
      } catch (error) {
        cleanupFailure = error;
      } finally {
        await app.close();
        app = undefined;
      }
    }

    if (ORIGINAL_ENCRYPTION_KEY === undefined) {
      delete process.env.ENCRYPTION_KEY;
    } else {
      process.env.ENCRYPTION_KEY = ORIGINAL_ENCRYPTION_KEY;
    }

    if (cleanupFailure) {
      throw cleanupFailure;
    }
  });

  it('reads full for an organization with no row, and writes nothing', async () => {
    const response = await http().get(SETTINGS_URL).set('Cookie', admin.cookie).expect(200);

    expect(response.body).toEqual({ localRecord: 'full', generalNotificationUrl: null });
    expect(await settingsRows()).toEqual([]);
  });

  it('lets an admin change the local record, audits the change once, and audits no repeat', async () => {
    const first = await http()
      .patch(SETTINGS_URL)
      .set('Cookie', admin.cookie)
      .send({ localRecord: 'essentials' })
      .expect(200);

    expect(first.body).toEqual({ localRecord: 'essentials', generalNotificationUrl: null });

    const rows = await settingsRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].local_record).toBe('essentials');

    const audit = await changeRows();
    expect(audit).toHaveLength(1);
    expect(audit[0].resource_type).toBe('organization_settings');
    expect(audit[0].metadata).toEqual({ setting: 'localRecord', from: 'full', to: 'essentials' });

    await http()
      .patch(SETTINGS_URL)
      .set('Cookie', admin.cookie)
      .send({ localRecord: 'essentials' })
      .expect(200);

    expect(await changeRows()).toHaveLength(1);

    const read = await http().get(SETTINGS_URL).set('Cookie', admin.cookie).expect(200);
    expect(read.body).toEqual({ localRecord: 'essentials', generalNotificationUrl: null });
  });

  it('lets a manager read but not change the setting', async () => {
    const read = await http().get(SETTINGS_URL).set('Cookie', manager.cookie).expect(200);
    expect(read.body).toEqual({ localRecord: 'essentials', generalNotificationUrl: null });

    const patch = await http()
      .patch(SETTINGS_URL)
      .set('Cookie', manager.cookie)
      .send({ localRecord: 'full' })
      .expect(403);
    expect(patch.body.code).toBe('ADMIN_PERMISSION_MISSING');

    expect((await settingsRows())[0].local_record).toBe('essentials');
  });

  it('answers 401 without a session', async () => {
    await http().get(SETTINGS_URL).expect(401);
    await http().patch(SETTINGS_URL).send({ localRecord: 'full' }).expect(401);
  });

  it.each([{ localRecord: 'everything' }, {}, { localRecord: 1 }])(
    'rejects %j with 400 and changes nothing',
    async (body) => {
      const response = await http()
        .patch(SETTINGS_URL)
        .set('Cookie', admin.cookie)
        .send(body)
        .expect(400);

      expect(response.body.statusCode).toBe(400);
      expect((await settingsRows())[0].local_record).toBe('essentials');
      expect(await changeRows()).toHaveLength(1);
    },
  );

  it('sets, changes and clears the general notification address, one audit row each', async () => {
    const patch = (generalNotificationUrl: string | null) =>
      http().patch(SETTINGS_URL).set('Cookie', admin.cookie).send({ generalNotificationUrl });
    const before = await changeRows();
    const first = 'https://hooks.example.com/general';
    const second = 'http://localhost:9999/other';

    expect((await patch(first).expect(200)).body).toEqual({
      localRecord: 'essentials',
      generalNotificationUrl: first,
    });
    expect((await patch(second).expect(200)).body.generalNotificationUrl).toBe(second);
    expect((await patch(null).expect(200)).body.generalNotificationUrl).toBeNull();
    // Clearing an address that is already clear changes nothing.
    await patch(null).expect(200);

    const audit = await changesSince(before);

    // Rows written within one millisecond have no reliable order.
    expect(audit).toHaveLength(3);
    expect(audit).toEqual(
      expect.arrayContaining([
        {
          resource_type: 'organization_settings',
          metadata: { setting: 'generalNotificationUrl', from: null, to: first },
        },
        {
          resource_type: 'organization_settings',
          metadata: { setting: 'generalNotificationUrl', from: first, to: second },
        },
        {
          resource_type: 'organization_settings',
          metadata: { setting: 'generalNotificationUrl', from: second, to: null },
        },
      ]),
    );
    expect((await settingsRows())[0]).toMatchObject({
      local_record: 'essentials',
      general_notification_url: null,
    });

    const read = await http().get(SETTINGS_URL).set('Cookie', admin.cookie).expect(200);

    expect(read.body).toEqual({ localRecord: 'essentials', generalNotificationUrl: null });
  });

  it('audits only the setting that changed when both are sent', async () => {
    const before = await changeRows();
    const url = 'https://hooks.example.com/both';

    await http()
      .patch(SETTINGS_URL)
      .set('Cookie', admin.cookie)
      .send({ localRecord: 'essentials', generalNotificationUrl: url })
      .expect(200);

    expect((await changesSince(before)).map(({ metadata }) => metadata)).toEqual([
      { setting: 'generalNotificationUrl', from: null, to: url },
    ]);

    // Put the cases below back on no address.
    await http()
      .patch(SETTINGS_URL)
      .set('Cookie', admin.cookie)
      .send({ generalNotificationUrl: null })
      .expect(200);
  });

  it.each([
    'not a url',
    'ftp://example.com/x',
    'https://user:secret@example.com/x',
    'https://example.com/x#fragment',
    ' https://example.com/x ',
    '',
  ])('rejects the address %j with 400 and changes nothing', async (generalNotificationUrl) => {
    const before = (await changeRows()).length;
    const response = await http()
      .patch(SETTINGS_URL)
      .set('Cookie', admin.cookie)
      .send({ generalNotificationUrl })
      .expect(400);

    if (generalNotificationUrl !== '') {
      expect(response.body.code).toBe('INVALID_NOTIFICATION_ADDRESS');
    }

    expect((await settingsRows())[0].general_notification_url).toBeNull();
    expect(await changeRows()).toHaveLength(before);
  });

  it('refuses a manager changing the address with 403', async () => {
    const response = await http()
      .patch(SETTINGS_URL)
      .set('Cookie', manager.cookie)
      .send({ generalNotificationUrl: 'https://hooks.example.com/manager' })
      .expect(403);

    expect(response.body.code).toBe('ADMIN_PERMISSION_MISSING');
    expect((await settingsRows())[0].general_notification_url).toBeNull();
  });

  // Runs last: the cases above rely on the value still being `essentials` with one audit row.
  it('audits two concurrent identical changes once', async () => {
    const responses = await Promise.all(
      [0, 1].map(() =>
        http().patch(SETTINGS_URL).set('Cookie', admin.cookie).send({ localRecord: 'full' }),
      ),
    );

    expect(responses.map(({ status }) => status)).toEqual([200, 200]);
    expect((await settingsRows())[0].local_record).toBe('full');
    expect((await changeRows()).filter(({ metadata }) => metadata.to === 'full')).toEqual([
      {
        resource_type: 'organization_settings',
        metadata: { setting: 'localRecord', from: 'essentials', to: 'full' },
      },
    ]);
  });
});
