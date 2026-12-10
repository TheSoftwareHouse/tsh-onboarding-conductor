import { memo, type ReactElement } from 'react';
import { CUSTOMER_MODE } from '@tsh/ddl-schema/workflow-contract';
import { STEP_TYPE } from '@tsh/ddl-schema/step-types';
import { getWorkflowJsonSchema } from '@tsh/ddl-schema/workflow-schema';
import { Button } from '@/components/ui/Button/Button';
import { Select } from '@/components/ui/Select/Select';
import { Typography } from '@/components/ui/Typography/Typography';
import type { AuthoredDocument } from '../../../utils/authored-document';
import { setAgreements, setInitial, setRootKeys } from '../../../utils/authored-edits';
import type { ProjectedStep } from '../../../utils/authored-projection';
import {
  buildDefault,
  humanize,
  isComposite,
  isEmptyValue,
  type Schema,
} from '../../../utils/config-schema';
import { AgreementList } from '../Agreements/AgreementList';
import { ClearButton } from '../EntryActions';
import { InspectorBand } from '../InspectorBand';
import { PanelClose } from '../PanelClose';
import { SchemaForm } from '../SchemaForm/SchemaForm';

export interface WorkflowSettingsProps {
  doc: AuthoredDocument;
  /** The canvas's projection of `doc`. */
  steps: readonly ProjectedStep[];
  readOnly: boolean;
  onChange: (doc: AuthoredDocument) => void;
  onClose: () => void;
}

/** Root keys the generated form edits; `id` and `version` are fixed, `steps` and `agreements` have their own editors. */
const EDITED_KEYS = ['name', 'webhook', 'scoring'] as const;

/** The initial select's value for "the first step", which is what an unset `initial` means. */
const FIRST_STEP = '\u0000first';

/** The customer select's value for a root with no `customer`, which leaves the steps to decide. */
const SET_BY_STEPS = 'set-by-steps';

function readRootSchema(key: string): Schema {
  return (getWorkflowJsonSchema() as { properties: Record<string, Schema> }).properties[key]!;
}

/** The document's own settings, drawn from the root of the workflow schema, so each is editable without the JSON tab. */
export const WorkflowSettings = memo(function WorkflowSettings({
  doc,
  steps,
  readOnly,
  onChange,
  onClose,
}: WorkflowSettingsProps): ReactElement {
  // An empty value unsets the key, so clearing the name drops it rather than writing "".
  function setKey(key: (typeof EDITED_KEYS)[number], next: unknown): void {
    onChange(setRootKeys(doc, [key], isEmptyValue(next) ? {} : { [key]: next }));
  }

  function handleInitial(initial: string): void {
    if (initial !== FIRST_STEP) {
      onChange(setInitial(doc, initial));
      return;
    }
    const next = { ...doc };
    delete next.initial;
    onChange(next);
  }

  // A create-customer step publishes the customer, so the root declaration is the compiler's to derive.
  const creator = steps.find(({ step }) => step.type === STEP_TYPE.createCustomer)?.step.name;
  const requiresExisting = doc.customer?.mode === CUSTOMER_MODE.requiresExisting;
  // A step plus a root `requires-existing` is a document the compiler refuses; keeping the select
  // live lets the operator clear the root here instead of in the JSON tab.
  // A workflow creates a business or a customer, never both (ADR 0067): a create-business step
  // locks the select too, with the same exception for a root `requires-existing`.
  const businessCreator = steps.find(({ step }) => step.type === STEP_TYPE.createBusiness)?.step
    .name;
  const customerLocked =
    (creator !== undefined || businessCreator !== undefined) && !requiresExisting;

  function handleCustomer(mode: string): void {
    onChange(
      setRootKeys(
        doc,
        ['customer'],
        mode === CUSTOMER_MODE.requiresExisting
          ? { customer: { mode: CUSTOMER_MODE.requiresExisting } }
          : {},
      ),
    );
  }

  return (
    <aside className="flex w-96 shrink-0 flex-col overflow-y-auto border-l border-border-rule xl:w-md 2xl:w-lg">
      <header className="flex flex-col gap-2 border-b border-border-hair px-6 py-5">
        <div className="flex items-center justify-between gap-3">
          <Typography variant="caps-tiny" as="span" className="text-fg-4">
            Workflow settings
          </Typography>
          <PanelClose onClose={onClose} />
        </div>
        <Typography variant="mono" as="h2" className="wrap-anywhere text-fg-1">
          {doc.id ?? '—'}
        </Typography>
        <Typography variant="body-sm" as="span">
          Version {doc.version ?? '—'}
        </Typography>
      </header>
      <InspectorBand title="Start">
        <div className="flex items-center justify-between gap-2">
          <Typography variant="body-sm" as="span">
            Initial step
          </Typography>
          <Select
            aria-label="Initial step"
            items={[
              { value: FIRST_STEP, label: `First step (${doc.steps[0]?.name ?? 'none'})` },
              ...doc.steps.map((step) => ({ value: step.name, label: step.name })),
            ]}
            value={doc.initial ?? FIRST_STEP}
            disabled={readOnly}
            className="h-8 w-56"
            onValueChange={handleInitial}
          />
        </div>
      </InspectorBand>
      <InspectorBand title="Customer">
        <div className="flex items-center justify-between gap-2">
          <Typography variant="body-sm" as="span">
            Customer
          </Typography>
          <Select
            aria-label="Customer"
            items={[
              { value: SET_BY_STEPS, label: 'Set by the steps' },
              { value: CUSTOMER_MODE.requiresExisting, label: 'Requires an existing customer' },
            ]}
            value={requiresExisting ? CUSTOMER_MODE.requiresExisting : SET_BY_STEPS}
            disabled={readOnly || customerLocked}
            className="h-8 w-56"
            onValueChange={handleCustomer}
          />
        </div>
        {businessCreator !== undefined && (
          <Typography variant="meta">
            A business is created by the step "{businessCreator}".
          </Typography>
        )}
        {businessCreator === undefined && customerLocked && (
          <Typography variant="meta">Set by the step "{creator}".</Typography>
        )}
        {creator !== undefined && requiresExisting && (
          <Typography variant="meta">
            The step "{creator}" creates the customer, so this workflow cannot also require an
            existing one. Choose "Set by the steps".
          </Typography>
        )}
      </InspectorBand>
      {/* One band per setting, so each reads as its own section rather than one long form. */}
      {EDITED_KEYS.map((key) => {
        const schema = readRootSchema(key);
        const isSet = doc[key] !== undefined;
        const label = humanize(key);
        let trailing: ReactElement | undefined;
        if (!readOnly && isSet) {
          trailing = (
            <ClearButton
              label={`Remove ${label.toLowerCase()}`}
              onClick={() => setKey(key, undefined)}
            />
          );
        } else if (!readOnly && isComposite(schema)) {
          trailing = (
            <Button
              variant="outline"
              size="sm"
              aria-label={`Set ${label.toLowerCase()}`}
              onClick={() => setKey(key, buildDefault(schema))}
            >
              Set
            </Button>
          );
        }
        return (
          <InspectorBand key={key} title={label} trailing={trailing}>
            {!isSet && isComposite(schema) ? (
              <Typography variant="meta">Not set</Typography>
            ) : (
              <SchemaForm
                schema={schema}
                name={key}
                label={label}
                value={doc[key]}
                readOnly={readOnly}
                optional
                onChange={(next) => setKey(key, next)}
              />
            )}
          </InspectorBand>
        );
      })}
      <InspectorBand title="Agreements">
        <AgreementList
          agreements={doc.agreements ?? []}
          fieldsByStep={
            new Map(steps.map((projected) => [projected.step.name, projected.agreementFields]))
          }
          readOnly={readOnly}
          onChange={(agreements) => onChange(setAgreements(doc, agreements))}
        />
      </InspectorBand>
    </aside>
  );
});
