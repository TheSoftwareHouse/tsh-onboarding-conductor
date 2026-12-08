import type { ReactElement, ReactNode } from 'react';
import { Tabs } from '@base-ui/react/tabs';
import { Typography } from '@/components/ui/Typography/Typography';
import { tv } from '@/lib/tv';
import { AGREEMENT_VIEWS, type AgreementView } from '../hooks/useAgreementDetailsSearchParams';

export interface AgreementTabsProps {
  value: AgreementView;
  onValueChange: (value: AgreementView) => void;
  /** Null while the count is unknown. */
  versionsCount: number | null;
  workflowsCount: number | null;
  versions: ReactNode;
  /** `false` hides the Workflows tab, for an operator without workflow:read. */
  workflows: ReactNode | false;
}

const tab = tv({
  base: 'mr-8 cursor-pointer border-b-2 py-4 last:mr-0',
  variants: {
    active: {
      true: 'border-tsh-black text-fg-1',
      false: 'border-transparent text-fg-3',
    },
  },
});

function isAgreementView(value: unknown): value is AgreementView {
  return AGREEMENT_VIEWS.some((view) => view === value);
}

/** The details page's Versions | Workflows switch with a count beside each label. */
export function AgreementTabs({
  value,
  onValueChange,
  versionsCount,
  workflowsCount,
  versions,
  workflows,
}: AgreementTabsProps): ReactElement {
  const renderTab = (view: AgreementView, label: string, count: number | null): ReactElement => (
    <Tabs.Tab value={view} className={tab({ active: value === view })}>
      <Typography variant="body-md" as="span">
        {label}
      </Typography>{' '}
      {count !== null && <span className="ml-2 font-mono text-mono text-fg-4">{count}</span>}
    </Tabs.Tab>
  );

  return (
    <Tabs.Root
      value={value}
      onValueChange={(next) => {
        if (isAgreementView(next)) {
          onValueChange(next);
        }
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <Tabs.List
        aria-label="Agreement details"
        className="flex flex-none items-end border-b border-border-rule px-8"
      >
        {renderTab('versions', 'Versions', versionsCount)}
        {workflows !== false && renderTab('workflows', 'Workflows', workflowsCount)}
      </Tabs.List>
      <Tabs.Panel value="versions" className="flex min-h-0 flex-1 flex-col">
        {versions}
      </Tabs.Panel>
      {workflows !== false && (
        <Tabs.Panel value="workflows" className="flex min-h-0 flex-1 flex-col">
          {workflows}
        </Tabs.Panel>
      )}
    </Tabs.Root>
  );
}
