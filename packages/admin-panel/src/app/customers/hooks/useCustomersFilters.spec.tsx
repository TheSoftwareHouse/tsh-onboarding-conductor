import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { NuqsAdapter } from 'nuqs/adapters/react-router/v8';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { useCustomersFilters } from './useCustomersFilters';

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <BrowserRouter>
      <NuqsAdapter>{children}</NuqsAdapter>
    </BrowserRouter>
  );
}

function renderFilters(path: string) {
  window.history.replaceState(null, '', path);
  return renderHook(() => useCustomersFilters(), { wrapper: Wrapper });
}

afterEach(() => {
  cleanup();
});

describe('useCustomersFilters', () => {
  it('reads the committed search and page from the URL', () => {
    const { result } = renderFilters('/customers?search=ext&page=3');

    expect(result.current.filters).toEqual({ page: 3, limit: 20, search: 'ext' });
    expect(result.current.appliedFilters).toEqual({ search: 'ext' });
  });

  it('defaults to the first unfiltered page', () => {
    const { result } = renderFilters('/customers');

    expect(result.current.filters).toEqual({ page: 1, limit: 20, search: null });
  });

  it('writes the search and returns to page 1 when filters are applied', async () => {
    const { result } = renderFilters('/customers?page=4');

    act(() => result.current.applyFilters({ search: ' ext-1 ' }));

    await waitFor(() => {
      expect(window.location.search).toBe('?search=ext-1');
    });
  });

  it('moves page while keeping the committed search', async () => {
    const { result } = renderFilters('/customers?search=ext');

    act(() => result.current.goToPage(2));

    // Await the URL write too: nuqs flushes it on a timer, and a flush left pending outlives the
    // test environment (`location is not defined`).
    await waitFor(() => {
      expect(window.location.search).toBe('?search=ext&page=2');
    });
    expect(result.current.filters.page).toBe(2);
    expect(result.current.filters.search).toBe('ext');
  });

  it('clears the search and page on reset', async () => {
    const { result } = renderFilters('/customers?search=ext&page=2');

    act(() => result.current.resetFilters());

    await waitFor(() => {
      expect(window.location.search).toBe('');
    });
    expect(result.current.filters).toEqual({ page: 1, limit: 20, search: null });
  });
});
