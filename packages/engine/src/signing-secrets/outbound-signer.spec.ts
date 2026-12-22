import { Webhook } from 'standardwebhooks';
import type { OrganizationSigningSecretEntity } from './entity/organization-signing-secret.entity';
import { bodyMessageId, OutboundSigner } from './outbound-signer';
import type { SigningSecretsService } from './signing-secrets.service';

const CURRENT = `whsec_${Buffer.alloc(32, 1).toString('base64')}`;
const PREVIOUS = `whsec_${Buffer.alloc(32, 2).toString('base64')}`;
const OTHER = `whsec_${Buffer.alloc(32, 3).toString('base64')}`;
const BODY = '{"event":{"id":"evt-1"}}';
const NOW = new Date('2026-12-18T10:00:00.000Z');
const HOUR_MS = 3_600_000;

function createSut(row: Partial<OrganizationSigningSecretEntity>) {
  const service = {
    getOrCreateCurrent: jest.fn().mockResolvedValue({
      secret: CURRENT,
      previousSecret: null,
      previousExpiresAt: null,
      ...row,
    }),
  } as unknown as jest.Mocked<SigningSecretsService>;

  return { service, sut: new OutboundSigner(service) };
}

describe('OutboundSigner', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('produces headers that verify with the current secret', async () => {
    const { sut, service } = createSut({});

    const headers = await sut.sign('org-1', 'evt-1', BODY);

    expect(service.getOrCreateCurrent).toHaveBeenCalledWith('org-1');
    expect(headers['webhook-id']).toBe('evt-1');
    expect(headers['webhook-timestamp']).toBe(String(NOW.getTime() / 1000));
    expect(headers['webhook-signature']).toMatch(/^v1,\S+$/);
    expect(() => new Webhook(CURRENT).verify(BODY, headers)).not.toThrow();
  });

  it('fails verification with a changed body or another secret', async () => {
    const { sut } = createSut({});

    const headers = await sut.sign('org-1', 'evt-1', BODY);

    expect(() => new Webhook(CURRENT).verify(`${BODY} `, headers)).toThrow();
    expect(() => new Webhook(OTHER).verify(BODY, headers)).toThrow();
  });

  it('verifies with either secret while the rotation window is open', async () => {
    const { sut } = createSut({
      previousSecret: PREVIOUS,
      previousExpiresAt: new Date(NOW.getTime() + HOUR_MS),
    });

    const headers = await sut.sign('org-1', 'evt-1', BODY);

    expect(headers['webhook-signature'].split(' ')).toHaveLength(2);
    expect(() => new Webhook(CURRENT).verify(BODY, headers)).not.toThrow();
    expect(() => new Webhook(PREVIOUS).verify(BODY, headers)).not.toThrow();
  });

  it('sends one signature after the window and the old secret no longer verifies', async () => {
    const { sut } = createSut({
      previousSecret: PREVIOUS,
      previousExpiresAt: new Date(NOW.getTime() + HOUR_MS),
    });

    jest.setSystemTime(new Date(NOW.getTime() + 2 * HOUR_MS));
    const headers = await sut.sign('org-1', 'evt-1', BODY);

    expect(headers['webhook-signature'].split(' ')).toHaveLength(1);
    expect(() => new Webhook(CURRENT).verify(BODY, headers)).not.toThrow();
    expect(() => new Webhook(PREVIOUS).verify(BODY, headers)).toThrow();
  });

  it('takes the signing time on every call', async () => {
    const { sut } = createSut({});

    const first = await sut.sign('org-1', 'evt-1', BODY);
    jest.setSystemTime(new Date(NOW.getTime() + 60_000));
    const second = await sut.sign('org-1', 'evt-1', BODY);

    expect(second['webhook-timestamp']).not.toBe(first['webhook-timestamp']);
    expect(second['webhook-id']).toBe(first['webhook-id']);
  });

  describe('bodyMessageId', () => {
    it('appends the body hash to the key, stable for one body and different for another', () => {
      const id = bodyMessageId('onboarding-1:send', BODY);

      expect(id).toMatch(/^onboarding-1:send:[0-9a-f]{64}$/);
      expect(bodyMessageId('onboarding-1:send', BODY)).toBe(id);
      expect(bodyMessageId('onboarding-1:send', `${BODY} `)).not.toBe(id);
    });
  });
});
