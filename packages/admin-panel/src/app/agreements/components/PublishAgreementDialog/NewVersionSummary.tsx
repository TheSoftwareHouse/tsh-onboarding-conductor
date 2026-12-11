import type { ReactElement } from 'react';
import type { AgreementType } from '@/api/agreements/agreement-families';
import { Callout } from '@/components/ui/Callout/Callout';
import { DefinitionList } from '@/components/ui/DefinitionList/DefinitionList';
import { ArrowForward } from '@/components/ui/icons';
import { Typography } from '@/components/ui/Typography/Typography';
import { AGREEMENT_TYPE_LABELS } from '../../constants/agreement-types';

export interface NewVersionSummaryProps {
  agreementKey: string;
  type: AgreementType;
  currentVersion: number;
}

/** What publishing the next version of an existing agreement does, read-only. */
export function NewVersionSummary({
  agreementKey,
  type,
  currentVersion,
}: NewVersionSummaryProps): ReactElement {
  const nextVersion = currentVersion + 1;

  return (
    <div className="flex flex-col gap-6 p-6">
      <DefinitionList
        entries={[
          {
            key: 'agreement',
            term: 'Agreement',
            description: (
              <Typography variant="mono" as="span" className="text-tsh-black">
                {agreementKey}
              </Typography>
            ),
          },
          {
            key: 'type',
            term: 'Type',
            description: (
              <Typography variant="body-sm" as="span" className="text-tsh-black">
                {AGREEMENT_TYPE_LABELS[type]}
              </Typography>
            ),
          },
          {
            key: 'version',
            term: 'Version',
            description: (
              <span className="flex items-center gap-2">
                <Typography variant="mono" as="span" className="text-fg-3">
                  v{currentVersion}
                </Typography>
                <ArrowForward role="img" aria-label="becomes" className="size-4.5" />
                <Typography
                  variant="mono"
                  as="span"
                  className="bg-tsh-yellow-400 px-1.5 py-px text-tsh-black"
                >
                  v{nextVersion}
                </Typography>
              </span>
            ),
          },
        ]}
      />
      <div className="flex flex-col gap-2.5">
        <Typography variant="caps-tiny" className="text-fg-3">
          After publishing
        </Typography>
        <Typography variant="body-sm" className="text-fg-2">
          Customers who accepted an earlier version are not asked again.
        </Typography>
      </div>
      <Callout variant="notice">
        Make the v{nextVersion} text available in your own system before you publish. A published
        version cannot be withdrawn.
      </Callout>
    </div>
  );
}
