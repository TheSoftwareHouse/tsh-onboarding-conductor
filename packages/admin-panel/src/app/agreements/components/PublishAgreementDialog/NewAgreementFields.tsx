import type { ReactElement } from 'react';
import { Controller, useWatch, type Control } from 'react-hook-form';
import { AGREEMENT_TYPES } from '@/api/agreements/agreement-families';
import { FormField, fieldDescribedBy } from '@/components/ui/form/FormField/FormField';
import { Input } from '@/components/ui/Input/Input';
import { Select } from '@/components/ui/Select/Select';
import { TextLink } from '@/components/ui/TextLink/TextLink';
import { ADMIN_ROUTES } from '@/constants/routes';
import { AGREEMENT_TYPE_LABELS } from '../../constants/agreement-types';
import type { NewAgreementValues } from '../../utils/new-agreement-schema';

const TYPE_ITEMS = AGREEMENT_TYPES.map((value) => ({ value, label: AGREEMENT_TYPE_LABELS[value] }));

export interface NewAgreementFieldsProps {
  control: Control<NewAgreementValues>;
  idPrefix: string;
  /** The key the engine refused as already taken; the error shows while the field still holds it. */
  takenKey: string | null;
  /** Called when "Open it" is followed. */
  onOpenTaken: () => void;
}

/** The Key and Type fields of a new agreement. */
export function NewAgreementFields({
  control,
  idPrefix,
  takenKey,
  onOpenTaken,
}: NewAgreementFieldsProps): ReactElement {
  const keyId = `${idPrefix}-key`;
  const typeId = `${idPrefix}-type`;
  const key = useWatch({ control, name: 'key' }).trim();
  const isTaken = takenKey !== null && key === takenKey;

  return (
    <div className="flex flex-col gap-6 p-6">
      <Controller
        control={control}
        name="key"
        render={({ field, fieldState }) => {
          const hasError = fieldState.error !== undefined || isTaken;

          return (
            <FormField
              controlId={keyId}
              label="Key"
              description="Lowercase letters, digits and dashes. Workflows reference the agreement by this key; it cannot be changed later."
              error={
                isTaken ? (
                  <>
                    An agreement with the key {takenKey} already exists.{' '}
                    <TextLink to={ADMIN_ROUTES.agreements.details(takenKey)} onClick={onOpenTaken}>
                      Open it
                    </TextLink>{' '}
                    to publish a new version.
                  </>
                ) : (
                  fieldState.error?.message
                )
              }
            >
              <Input
                id={keyId}
                type="text"
                font="mono"
                autoComplete="off"
                placeholder="kyb-terms"
                aria-invalid={hasError ? true : undefined}
                aria-describedby={fieldDescribedBy(keyId, hasError)}
                name={field.name}
                onChange={field.onChange}
                onBlur={field.onBlur}
                ref={field.ref}
                value={field.value}
              />
            </FormField>
          );
        }}
      />
      <Controller
        control={control}
        name="type"
        render={({ field }) => (
          <FormField
            controlId={typeId}
            label="Type"
            description="Belongs to the agreement: every later version keeps this type."
          >
            <Select
              id={typeId}
              name={field.name}
              font="text"
              items={TYPE_ITEMS}
              value={field.value}
              onValueChange={field.onChange}
              aria-describedby={fieldDescribedBy(typeId, false)}
            />
          </FormField>
        )}
      />
    </div>
  );
}
