import type { CustomerEssentials } from './customers/customer-essentials';
import {
  collectConditionReferences,
  evaluateCondition,
  type RawWorkflowCondition,
} from './workflow-condition';

describe('evaluateCondition', () => {
  const context = {
    country: 'US',
    age: 18,
    presentNull: null,
  };

  it('evaluates all/any/not compositions against the provided context', () => {
    expect(
      evaluateCondition(
        {
          all: [
            { field: 'country', equals: 'US' },
            { field: 'age', equals: 18 },
          ],
        },
        context,
      ),
    ).toBe(true);

    expect(
      evaluateCondition(
        {
          all: [
            { field: 'country', equals: 'CA' },
            { field: 'age', equals: 18 },
          ],
        },
        context,
      ),
    ).toBe(false);

    expect(
      evaluateCondition(
        {
          any: [
            { field: 'country', equals: 'CA' },
            { field: 'age', equals: 18 },
          ],
        },
        context,
      ),
    ).toBe(true);

    expect(
      evaluateCondition(
        {
          any: [
            { field: 'country', equals: 'CA' },
            { field: 'age', equals: 19 },
          ],
        },
        context,
      ),
    ).toBe(false);

    expect(evaluateCondition({ not: { field: 'country', equals: 'CA' } }, context)).toBe(true);
    expect(evaluateCondition({ not: { field: 'country', equals: 'US' } }, context)).toBe(false);
  });

  it('uses strict scalar equality and membership checks', () => {
    expect(evaluateCondition({ field: 'age', equals: 18 }, context)).toBe(true);
    expect(evaluateCondition({ field: 'age', equals: '18' }, context)).toBe(false);
    expect(evaluateCondition({ field: 'country', in: ['US', 'CA'] }, context)).toBe(true);
    expect(evaluateCondition({ field: 'age', in: [18, 20] }, context)).toBe(true);
    expect(evaluateCondition({ field: 'age', in: [19, 20] }, context)).toBe(false);
  });

  it('distinguishes missing values from explicit null and supports isSet', () => {
    expect(evaluateCondition({ field: 'missing', equals: null }, context)).toBe(false);
    expect(evaluateCondition({ field: 'presentNull', equals: null }, context)).toBe(true);
    expect(evaluateCondition({ field: 'presentNull', isSet: true }, context)).toBe(true);
    expect(evaluateCondition({ field: 'missing', isSet: false }, context)).toBe(true);
    expect(evaluateCondition({ field: 'presentNull', isSet: false }, context)).toBe(false);
  });

  it('collects referenced field names recursively', () => {
    expect(
      collectConditionReferences({
        all: [{ field: 'country', equals: 'US' }, { not: { field: 'age', in: [18, 20] } }],
      }),
    ).toEqual(['country', 'age']);
  });

  describe('score condition leaf', () => {
    const scores = { risk: 50 };

    it('evaluates gte at, above, and below the threshold', () => {
      expect(evaluateCondition({ score: 'risk', gte: 50 }, context, scores)).toBe(true);
      expect(evaluateCondition({ score: 'risk', gte: 40 }, context, scores)).toBe(true);
      expect(evaluateCondition({ score: 'risk', gte: 60 }, context, scores)).toBe(false);
    });

    it('evaluates gt at, above, and below the threshold', () => {
      expect(evaluateCondition({ score: 'risk', gt: 50 }, context, scores)).toBe(false);
      expect(evaluateCondition({ score: 'risk', gt: 40 }, context, scores)).toBe(true);
      expect(evaluateCondition({ score: 'risk', gt: 60 }, context, scores)).toBe(false);
    });

    it('evaluates lte at, above, and below the threshold', () => {
      expect(evaluateCondition({ score: 'risk', lte: 50 }, context, scores)).toBe(true);
      expect(evaluateCondition({ score: 'risk', lte: 40 }, context, scores)).toBe(false);
      expect(evaluateCondition({ score: 'risk', lte: 60 }, context, scores)).toBe(true);
    });

    it('evaluates lt at, above, and below the threshold', () => {
      expect(evaluateCondition({ score: 'risk', lt: 50 }, context, scores)).toBe(false);
      expect(evaluateCondition({ score: 'risk', lt: 40 }, context, scores)).toBe(false);
      expect(evaluateCondition({ score: 'risk', lt: 60 }, context, scores)).toBe(true);
    });

    it('resolves a score leaf nested inside all, any and not', () => {
      expect(
        evaluateCondition(
          {
            all: [
              { score: 'risk', gte: 50 },
              { field: 'country', equals: 'US' },
            ],
          },
          context,
          scores,
        ),
      ).toBe(true);

      expect(
        evaluateCondition(
          {
            any: [
              { score: 'risk', gte: 60 },
              { field: 'country', equals: 'CA' },
            ],
          },
          context,
          scores,
        ),
      ).toBe(false);

      expect(evaluateCondition({ not: { score: 'risk', gte: 60 } }, context, scores)).toBe(true);
    });

    it('returns false when the named score is missing from the map', () => {
      expect(evaluateCondition({ score: 'missing', gte: 0 }, context, scores)).toBe(false);
    });

    it('returns false when no scores argument is provided at all', () => {
      expect(evaluateCondition({ score: 'risk', gte: 0 }, context)).toBe(false);
    });
  });

  describe('customer condition leaf', () => {
    const now = new Date('2026-12-14T15:30:00Z');
    const expiring = (expiresAt: string): CustomerEssentials => ({
      documentExpiry: { expiresAt },
      acceptedAgreementKeys: ['tos'],
    });
    const evaluate = (
      condition: RawWorkflowCondition,
      customer: CustomerEssentials | null | undefined,
    ): boolean => evaluateCondition(condition, context, undefined, customer, now);

    it('evaluates documentValidDays in whole days from the UTC evaluation date', () => {
      const customer = expiring('2027-01-13');

      expect(evaluate({ customer: 'documentValidDays', gte: 30 }, customer)).toBe(true);
      expect(evaluate({ customer: 'documentValidDays', gt: 30 }, customer)).toBe(false);
      expect(evaluate({ customer: 'documentValidDays', lte: 30 }, customer)).toBe(true);
      expect(evaluate({ customer: 'documentValidDays', lt: 30 }, customer)).toBe(false);
      expect(evaluate({ customer: 'documentValidDays', gte: 31 }, customer)).toBe(false);
    });

    it('counts an expired document as negative days', () => {
      const customer = expiring('2026-12-13');

      expect(evaluate({ customer: 'documentValidDays', lt: 0 }, customer)).toBe(true);
      expect(evaluate({ customer: 'documentValidDays', gte: 0 }, customer)).toBe(false);
    });

    it('treats a termless document as unbounded', () => {
      const customer: CustomerEssentials = {
        documentExpiry: { termless: true },
        acceptedAgreementKeys: [],
      };

      expect(evaluate({ customer: 'documentValidDays', gte: 9999 }, customer)).toBe(true);
      expect(evaluate({ customer: 'documentValidDays', gt: 9999 }, customer)).toBe(true);
      expect(evaluate({ customer: 'documentValidDays', lte: 9999 }, customer)).toBe(false);
      expect(evaluate({ customer: 'documentValidDays', lt: 9999 }, customer)).toBe(false);
      expect(evaluate({ customer: 'documentExpiry', isSet: true }, customer)).toBe(true);
    });

    it('is false for every comparator when the expiry is unknown', () => {
      const customer: CustomerEssentials = { documentExpiry: null, acceptedAgreementKeys: [] };

      for (const condition of [
        { customer: 'documentValidDays', gte: 0 },
        { customer: 'documentValidDays', gt: 0 },
        { customer: 'documentValidDays', lte: 0 },
        { customer: 'documentValidDays', lt: 0 },
      ] as const) {
        expect(evaluate(condition, customer)).toBe(false);
      }
      expect(evaluate({ customer: 'documentExpiry', isSet: true }, customer)).toBe(false);
      expect(evaluate({ customer: 'documentExpiry', isSet: false }, customer)).toBe(true);
    });

    it('reads documentExpiry isSet from a date', () => {
      expect(evaluate({ customer: 'documentExpiry', isSet: true }, expiring('2027-01-13'))).toBe(
        true,
      );
      expect(evaluate({ customer: 'documentExpiry', isSet: false }, expiring('2027-01-13'))).toBe(
        false,
      );
    });

    it('evaluates agreementAccepted against the accepted keys', () => {
      expect(evaluate({ customer: 'agreementAccepted', key: 'tos' }, expiring('2027-01-13'))).toBe(
        true,
      );
      expect(
        evaluate({ customer: 'agreementAccepted', key: 'privacy' }, expiring('2027-01-13')),
      ).toBe(false);
    });

    it('is false for every leaf but isSet false when there is no customer', () => {
      for (const customer of [null, undefined]) {
        expect(evaluate({ customer: 'documentExpiry', isSet: true }, customer)).toBe(false);
        expect(evaluate({ customer: 'documentExpiry', isSet: false }, customer)).toBe(true);
        expect(evaluate({ customer: 'documentValidDays', gte: 0 }, customer)).toBe(false);
        expect(evaluate({ customer: 'agreementAccepted', key: 'tos' }, customer)).toBe(false);
      }
    });

    it('resolves a customer leaf inside all, any and not', () => {
      const customer = expiring('2027-01-13');

      expect(
        evaluate(
          {
            all: [
              { customer: 'agreementAccepted', key: 'tos' },
              { not: { customer: 'documentValidDays', lt: 10 } },
            ],
          },
          customer,
        ),
      ).toBe(true);
      expect(evaluate({ any: [{ customer: 'agreementAccepted', key: 'privacy' }] }, customer)).toBe(
        false,
      );
    });

    it('does not report a customer leaf as a context field reference', () => {
      expect(
        collectConditionReferences({
          all: [
            { customer: 'agreementAccepted', key: 'tos' },
            { field: 'country', equals: 'US' },
          ],
        }),
      ).toEqual(['country']);
    });
  });
});
