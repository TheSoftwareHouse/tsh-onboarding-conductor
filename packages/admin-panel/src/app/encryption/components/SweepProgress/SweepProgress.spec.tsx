import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SweepProgress } from './SweepProgress';

afterEach(() => {
  cleanup();
});

describe('SweepProgress', () => {
  it('describes the sweep onto the active key', () => {
    render(<SweepProgress progress={{ pending: 3, total: 10 }} />);

    expect(screen.getByRole('status')).toHaveTextContent(
      'Encrypting stored data onto the active key: 7 of 10 done, 3 remaining.',
    );
  });

  it('renders nothing once nothing is pending', () => {
    const { container } = render(<SweepProgress progress={{ pending: 0, total: 10 }} />);

    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(container).toBeEmptyDOMElement();
  });
});
