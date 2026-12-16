import {
  buildCustomerDataObjectKey,
  parseBucket,
  parsePrefix,
  serializeCustomerDataCsv,
  serializeCustomerDataJson,
  type CustomerDataEnvelope,
} from './customer-data-file';

const envelope = (overrides: Partial<CustomerDataEnvelope> = {}): CustomerDataEnvelope => ({
  onboardingId: 'ob-1',
  customerId: 'cu-1',
  externalId: 'ext-1',
  data: { firstName: 'Ada', age: 36 },
  ...overrides,
});

describe('buildCustomerDataObjectKey', () => {
  const base = { customerId: 'cu-1', onboardingId: 'ob-1', stepName: 'send_data' };

  it('puts the prefix before the customer folder', () => {
    expect(buildCustomerDataObjectKey({ ...base, prefix: 'out/bank', format: 'json' })).toBe(
      'out/bank/cu-1/ob-1-send_data.json',
    );
  });

  it('starts at the customer folder with no prefix', () => {
    expect(buildCustomerDataObjectKey({ ...base, prefix: '', format: 'csv' })).toBe(
      'cu-1/ob-1-send_data.csv',
    );
  });

  it('ignores one trailing slash on the prefix', () => {
    expect(buildCustomerDataObjectKey({ ...base, prefix: 'out/', format: 'csv' })).toBe(
      'out/cu-1/ob-1-send_data.csv',
    );
  });
});

describe('serializeCustomerDataJson', () => {
  it('equals the HTTP envelope body, UTF-8 without a BOM', () => {
    const body = serializeCustomerDataJson(envelope({ externalId: null }));

    expect(body).toBeInstanceOf(Buffer);
    expect(body[0]).toBe(0x7b);
    expect(JSON.parse(body.toString('utf8'))).toEqual({
      onboardingId: 'ob-1',
      customerId: 'cu-1',
      externalId: null,
      data: { firstName: 'Ada', age: 36 },
    });
  });
});

describe('serializeCustomerDataCsv', () => {
  const csv = (data: Record<string, unknown>, externalId: string | null = 'ext-1'): string =>
    serializeCustomerDataCsv(envelope({ data, externalId })).toString('utf8');

  it('writes the envelope columns, then the data keys in insertion order, with CRLF and no BOM', () => {
    const body = serializeCustomerDataCsv(envelope({ data: { b: 'x', a: 'y' } }));

    expect(body[0]).not.toBe(0xef);
    expect(body.toString('utf8')).toBe(
      'onboardingId,customerId,externalId,b,a\r\nob-1,cu-1,ext-1,x,y\r\n',
    );
  });

  it('quotes cells holding a comma, a quote or a line break, doubling quotes', () => {
    const lines = csv({ a: 'x,y', b: 'say "hi"', c: 'l1\r\nl2', d: 'l1\nl2' });

    expect(lines).toBe(
      'onboardingId,customerId,externalId,a,b,c,d\r\n' +
        'ob-1,cu-1,ext-1,"x,y","say ""hi""","l1\r\nl2","l1\nl2"\r\n',
    );
  });

  it('writes null as an empty cell, booleans as words and objects as JSON text', () => {
    expect(csv({ n: null, t: true, f: false, o: { k: [1, 'a'] } }, null)).toBe(
      'onboardingId,customerId,externalId,n,t,f,o\r\n' +
        'ob-1,cu-1,,,true,false,"{""k"":[1,""a""]}"\r\n',
    );
  });

  it.each([
    ['=', '=SUM(A1)'],
    ['+', '+48123'],
    ['-', '-1+2'],
    ["'", "'t Hart"],
    ['@', '@cmd'],
    ['\t', '\tx'],
    ['\r', '\rx'],
  ])('prefixes a cell starting with %j with an apostrophe', (_trigger, value) => {
    const body = csv({ v: value });
    const cell = body.split('\r\n').slice(1).join('\r\n');

    expect(cell).toContain(`'${value}`);
    expect(cell).not.toMatch(new RegExp(`(^|,)${value.replace(/[+\\]/g, '\\$&')}`));
  });

  it("doubles a leading apostrophe, so stripping one ' restores the value", () => {
    expect(csv({ a: "'t Hart", b: "'=x", c: '=x' })).toBe(
      "onboardingId,customerId,externalId,a,b,c\r\nob-1,cu-1,ext-1,''t Hart,''=x,'=x\r\n",
    );
  });

  it('never neutralizes a number or a boolean', () => {
    expect(csv({ amount: -5, ok: true })).toBe(
      'onboardingId,customerId,externalId,amount,ok\r\nob-1,cu-1,ext-1,-5,true\r\n',
    );
  });

  it('neutralizes before quoting', () => {
    expect(csv({ v: '=a,b' })).toBe(
      'onboardingId,customerId,externalId,v\r\nob-1,cu-1,ext-1,"\'=a,b"\r\n',
    );
  });

  it('neutralizes the envelope columns too', () => {
    const body = serializeCustomerDataCsv(
      envelope({ externalId: '=HYPERLINK("x")', data: {} }),
    ).toString('utf8');

    expect(body).toContain('"\'=HYPERLINK(""x"")"');
  });
});

describe('parseBucket', () => {
  it.each(['abc', 'orchestrator-files', 'a.b-c', 'a'.repeat(63)])('accepts %s', (bucket) => {
    expect(parseBucket(bucket)).toBe(bucket);
  });

  it.each([
    '',
    'ab',
    'a'.repeat(64),
    'Upper',
    '-abc',
    'abc-',
    '.abc',
    'ab_c',
    'a/b',
    'a b',
    'a..b',
    'a.-b',
    'a-.b',
    '192.168.0.1',
  ])('rejects %j', (bucket) => {
    expect(parseBucket(bucket)).toBeUndefined();
  });
});

describe('parsePrefix', () => {
  const engine = 'orchestrator-files';

  it('accepts no prefix in another bucket', () => {
    expect(parsePrefix(undefined, engine, 'bank-bucket')).toBe('');
    expect(parsePrefix('', engine, 'bank-bucket')).toBe('');
  });

  it('accepts nested segments and drops one trailing slash', () => {
    expect(parsePrefix('out/bank_1.v2/', engine, 'bank-bucket')).toBe('out/bank_1.v2');
  });

  it.each(['..', 'a/../b', '.', 'a/./b', '/abs', 'a//b', 'a//', 'a b', 'a/é', '/'])(
    'rejects %j',
    (prefix) => {
      expect(parsePrefix(prefix, engine, 'bank-bucket')).toBeUndefined();
    },
  );

  it('requires a prefix in the engine bucket', () => {
    expect(parsePrefix(undefined, engine, engine)).toBeUndefined();
    expect(parsePrefix('', engine, engine)).toBeUndefined();
  });

  it('refuses onboardings as the first segment in the engine bucket only', () => {
    expect(parsePrefix('onboardings/x', engine, engine)).toBeUndefined();
    expect(parsePrefix('onboardings', engine, engine)).toBeUndefined();
    expect(parsePrefix('deliveries/onboardings', engine, engine)).toBe('deliveries/onboardings');
    expect(parsePrefix('onboardings/x', engine, 'bank-bucket')).toBe('onboardings/x');
  });
});
