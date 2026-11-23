import { renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { findNavMatch, useBreadcrumbItems } from './use-breadcrumbs';

describe('findNavMatch', () => {
  it('prefers the longest matching nav path', () => {
    expect(findNavMatch('/customers/external-shops')?.item.path).toBe('/customers/external-shops');
    expect(findNavMatch('/customers/external-shops/shp_1')?.item.path).toBe(
      '/customers/external-shops',
    );
  });

  it('still matches the parent item for its own records', () => {
    expect(findNavMatch('/customers')?.item.path).toBe('/customers');
    expect(findNavMatch('/customers/cus_1')?.item.path).toBe('/customers');
  });

  it('returns nothing for paths outside the nav', () => {
    expect(findNavMatch('/nope')).toBeUndefined();
  });
});

describe('useBreadcrumbItems', () => {
  const trail = (path: string) =>
    renderHook(() => useBreadcrumbItems(), {
      wrapper: ({ children }) => <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>,
    }).result.current.map((i) => i.label);

  it('drops the group when it reads the same as the item', () => {
    expect(trail('/customers')).toEqual(['Customers']);
  });

  it('keeps the group when it differs', () => {
    expect(trail('/staff/employees')).toEqual(['Staff', 'Employees']);
  });
});
