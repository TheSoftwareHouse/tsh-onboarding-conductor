import { ApiProperty } from '@nestjs/swagger';
import { ENCRYPTION_KEY_ROTATION_INTERVAL_ENUM } from '../../openapi/api-enums';
import type { EncryptionStateView } from '../encryption-admin.service';
import type { EncryptionKeyRotationInterval } from '../encryption-key-rotation';
import { EncryptionKeyResponseDto, toEncryptionKeyResponse } from './encryption-key.response.dto';

/**
 * Derived from the rows themselves, never a stored counter: `total` counts every onboarding and
 * audit-log row, `pending` the ones the background sweep still has to move.
 */
export class SweepProgressResponseDto {
  @ApiProperty({
    type: 'integer',
    minimum: 0,
    description:
      'Rows still stored as plain JSON. A row on a superseded key is not pending — rotation is ' +
      'lazy, so it moves to the current key the next time it is written — unless a ' +
      're-encryption is requested (`reencrypting`).',
  })
  pending!: number;

  @ApiProperty({ type: 'integer', minimum: 0, description: 'Every onboarding and audit-log row.' })
  total!: number;
}

/**
 * The automatic-rotation schedule the active key carries. Both fields are `null` when an operator
 * has turned automatic rotation off.
 */
export class EncryptionRotationResponseDto {
  @ApiProperty({
    ...ENCRYPTION_KEY_ROTATION_INTERVAL_ENUM,
    nullable: true,
    description: 'How often the engine rotates the key on its own; `null` when it does not.',
  })
  interval!: EncryptionKeyRotationInterval | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      "When the next automatic rotation falls due: the active key's `createdAt` plus `interval`. " +
      'Null whenever `interval` is. In the past for a schedule that has come due but whose ' +
      'rotation the engine has not run yet — it checks every ' +
      '`ENCRYPTION_KEY_ROTATION_CHECK_INTERVAL_MS`.',
  })
  nextRotationAt!: string | null;
}

/** The key history, the rotation schedule and the sweep's progress. */
export class EncryptionStateResponseDto {
  @ApiProperty({
    type: () => EncryptionKeyResponseDto,
    isArray: true,
    description: 'Every key that has ever protected stored data, most recent first.',
  })
  keys!: EncryptionKeyResponseDto[];

  @ApiProperty({ type: () => EncryptionRotationResponseDto })
  rotation!: EncryptionRotationResponseDto;

  @ApiProperty({ type: () => SweepProgressResponseDto })
  progress!: SweepProgressResponseDto;

  @ApiProperty({
    description:
      "Whether an operator's request to re-encrypt every stored row onto the active key " +
      'is still outstanding. While it is, `progress.pending` counts rows on a superseded key as ' +
      'work; otherwise those rows are not pending, because rotation is lazy.',
  })
  reencrypting!: boolean;
}

export function toEncryptionStateResponse(view: EncryptionStateView): EncryptionStateResponseDto {
  return {
    keys: view.keys.map(toEncryptionKeyResponse),
    reencrypting: view.reencrypting,
    rotation: {
      interval: view.rotation.interval,
      nextRotationAt: view.rotation.nextRotationAt?.toISOString() ?? null,
    },
    progress: { ...view.progress },
  };
}
