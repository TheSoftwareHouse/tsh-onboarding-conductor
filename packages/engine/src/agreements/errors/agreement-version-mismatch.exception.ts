import { ConflictException } from '@nestjs/common';

/**
 * A publish stated the version it must produce and the family's next version is another one: the
 * caller looked at a stale family, or "new agreement" named a key that already exists.
 */
export class AgreementVersionMismatchException extends ConflictException {
  static readonly apiDescription =
    '`expectedVersion` is not the version this publish would produce. `currentVersion` is the ' +
    "family's current version, `null` when `key` has none. Nothing was published.";

  constructor(key: string, expectedVersion: number, currentVersion: number | null) {
    super({
      code: 'AGREEMENT_VERSION_MISMATCH',
      message: 'AGREEMENT_VERSION_MISMATCH',
      key,
      expectedVersion,
      currentVersion,
    });
  }
}
