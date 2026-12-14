import { useId, type ChangeEvent, type ReactElement } from 'react';
import {
  LOCAL_RECORD_VALUES,
  type LocalRecord,
} from '@/api/organization-settings/organization-settings';
import { Typography } from '@/components/ui/Typography/Typography';

export interface LocalRecordSettingProps {
  /** What the organization keeps of a customer once their data has been sent on. */
  value: LocalRecord;
  /** True when the operator holds `settings:write`; otherwise the value is shown as text. */
  canChange: boolean;
  /** True while the change is in flight. */
  pending: boolean;
  onChange: (value: LocalRecord) => void;
}

export const LOCAL_RECORD_LABEL = 'When customer data is sent on';

export const LOCAL_RECORD_OPTION_LABELS: Record<LocalRecord, string> = {
  full: 'Keep the full record',
  essentials: 'Keep essentials only',
};

/**
 * The organization's default for what is kept of a customer after their data is sent on. An
 * operator without `settings:write` sees the current value as text — the control is hidden, not
 * disabled. A plain select applied on change, like the key-rotation schedule.
 */
export function LocalRecordSetting({
  value,
  canChange,
  pending,
  onChange,
}: LocalRecordSettingProps): ReactElement {
  const selectId = useId();

  if (!canChange) {
    return (
      <div className="flex max-w-2xl flex-col gap-2 border border-border-rule bg-bg-subtle p-5">
        <Typography variant="caps-tiny" className="text-fg-3">
          {LOCAL_RECORD_LABEL}
        </Typography>
        <Typography variant="body-sm" className="text-fg-1">
          {LOCAL_RECORD_OPTION_LABELS[value]}
        </Typography>
      </div>
    );
  }

  return (
    <div className="flex max-w-2xl flex-col gap-2 border border-border-rule bg-bg-subtle p-5">
      <label htmlFor={selectId} className="text-caps-tiny text-fg-3 uppercase">
        {LOCAL_RECORD_LABEL}
      </label>
      <select
        id={selectId}
        name="local-record"
        disabled={pending}
        value={value}
        onChange={(event: ChangeEvent<HTMLSelectElement>) =>
          onChange(event.target.value as LocalRecord)
        }
        className="h-10 w-72 rounded-none border border-border-strong bg-bg-page px-3 text-body-sm text-fg-1 enabled:hover:border-tsh-black disabled:text-fg-disabled"
      >
        {LOCAL_RECORD_VALUES.map((option) => (
          <option key={option} value={option}>
            {LOCAL_RECORD_OPTION_LABELS[option]}
          </option>
        ))}
      </select>
    </div>
  );
}
