import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LocalRecord } from '@/api/organization-settings/organization-settings';
import { LocalRecordSetting } from './LocalRecordSetting';

afterEach(() => {
  cleanup();
});

const renderSetting = (
  value: LocalRecord,
  { canChange = true, pending = false, onChange = vi.fn() } = {},
) => {
  render(
    <LocalRecordSetting
      value={value}
      canChange={canChange}
      pending={pending}
      onChange={onChange}
    />,
  );
  return { onChange };
};

describe('LocalRecordSetting', () => {
  it('offers both options with the one in force selected', () => {
    renderSetting('essentials');

    const select = screen.getByLabelText('When customer data is sent on');
    expect(
      Array.from(select.querySelectorAll('option')).map((option) => option.textContent),
    ).toEqual(['Keep the full record', 'Keep essentials only']);
    expect(select).toHaveValue('essentials');
  });

  it('reports the value chosen on the first change', async () => {
    const user = userEvent.setup();
    const { onChange } = renderSetting('full');

    await user.selectOptions(screen.getByLabelText('When customer data is sent on'), 'essentials');

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('essentials');
  });

  it('cannot be changed while its own write is in flight', () => {
    renderSetting('full', { pending: true });

    expect(screen.getByLabelText('When customer data is sent on')).toBeDisabled();
  });

  it('shows the current value as text, with no control, without permission to change it', () => {
    renderSetting('essentials', { canChange: false });

    expect(screen.getByText('Keep essentials only')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });
});
