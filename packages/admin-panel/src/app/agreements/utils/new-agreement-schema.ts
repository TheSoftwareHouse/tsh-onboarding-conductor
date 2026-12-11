import { z } from 'zod';
import { AGREEMENT_TYPES } from '@/api/agreements/agreement-families';
import { MAX_AGREEMENT_KEY_LENGTH } from '../constants/new-agreement';

const KEY_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

/** The engine's publish precondition on a new agreement: a key and its type. */
export const newAgreementSchema = z.object({
  key: z
    .string()
    .trim()
    .min(1, 'A key is required.')
    .max(MAX_AGREEMENT_KEY_LENGTH, `The key is at most ${MAX_AGREEMENT_KEY_LENGTH} characters.`)
    .regex(
      KEY_PATTERN,
      'Use lowercase letters, digits and dashes, starting with a letter or digit.',
    ),
  type: z.enum(AGREEMENT_TYPES),
});

export type NewAgreementValues = z.infer<typeof newAgreementSchema>;
