import { describe, expect, it, vi } from 'vitest';
import type { RbpApi } from '../endpoints';
import { createRealContext } from './context';
import type { Client } from './http';
import { realSync } from './sync';

const clientReturning = (body: unknown) => ({ get: vi.fn(async () => body) }) as unknown as Client;

describe('real sync adapter (BACKEND_TICKET_OFFLINE_08)', () => {
  it('maps the changes it knows and asks for a snapshot for the rest', async () => {
    const ctx = createRealContext();
    const { sync } = realSync(
      clientReturning({
        cursor: 42,
        hasMore: false,
        changes: [
          {
            seq: 41,
            entity: 'employee',
            id: 'emp_1',
            op: 'upsert',
            data: {
              id: 'emp_1',
              fullName: 'Mia',
              offlinePinCheck: '$argon2id$x',
              permissions: ['pos.return.create', 'pos.open_item', 'unknown.code'],
            },
          },
          { seq: 42, entity: 'customer', id: 'cus_1', op: 'delete', data: null },
        ],
      }),
      ctx,
      { sync: {} } as unknown as RbpApi,
    );
    const res = await sync.changes('40');
    expect(res.cursor).toBe('42');
    expect(res.changes[0]).toMatchObject({
      entity: 'employee',
      op: 'upsert',
      data: {
        id: 'emp_1',
        fullName: 'Mia',
        offlinePinCheck: '$argon2id$x',
        isActive: true,
        // The server's names, translated for the offline PIN check.
        permissions: ['pos.refund', 'pos.openItem'],
      },
    });
    expect(res.changes[1]).toMatchObject({ entity: 'customer', op: 'delete' });

    const { sync: other } = realSync(
      clientReturning({
        cursor: 1,
        hasMore: false,
        changes: [{ seq: 1, entity: 'locationProduct', id: 'p', op: 'upsert', data: {} }],
      }),
      ctx,
      { sync: {} } as unknown as RbpApi,
    );
    await expect(other.changes('0')).rejects.toMatchObject({ code: 'RESNAPSHOT', status: 410 });
  });

  it('reads the changed collections through the adapter instead of a new snapshot', async () => {
    const ctx = createRealContext();
    ctx.me = { currentLocation: { id: 'loc_1' }, device: { id: 'dev_1' } } as never;
    const tablesList = vi.fn(async () => [{ id: 'tbl_1', name: 'T1', status: 'OCCUPIED' }]);
    const products = vi.fn(async () => [{ productId: 'prd_1', name: 'Kottu' }]);
    const settings = vi.fn(async () => ({ openItemEnabled: true }));
    const { sync } = realSync(
      clientReturning({
        cursor: 9,
        hasMore: false,
        changes: [
          { seq: 5, entity: 'table', id: 'tbl_1', op: 'upsert', data: { raw: true } },
          { seq: 6, entity: 'table', id: 'tbl_gone', op: 'delete', data: null },
          { seq: 7, entity: 'stock', id: 'prd_1', op: 'upsert', data: { raw: true } },
          { seq: 8, entity: 'posSettings', id: 'loc_1', op: 'upsert', data: { raw: true } },
          { seq: 9, entity: 'till', id: 'other_device', op: 'delete', data: null },
        ],
      }),
      ctx,
      {
        sync: {},
        tables: { list: tablesList },
        catalog: { locationProducts: { list: products } },
        pos: { settings },
      } as unknown as RbpApi,
    );
    const res = await sync.changes('4');
    expect(res.changes).toEqual([
      { seq: '8', entity: 'posSettings', id: '*', op: 'replace', data: { openItemEnabled: true } },
      {
        seq: '6',
        entity: 'table',
        id: 'tbl_1',
        op: 'upsert',
        data: { id: 'tbl_1', name: 'T1', status: 'OCCUPIED' },
      },
      { seq: '6', entity: 'table', id: 'tbl_gone', op: 'delete', data: null },
      {
        seq: '7',
        entity: 'locationProduct',
        id: 'prd_1',
        op: 'upsert',
        data: { productId: 'prd_1', name: 'Kottu' },
      },
    ]);
    expect(tablesList).toHaveBeenCalledTimes(1);
    expect(products).toHaveBeenCalledTimes(1);
  });
});
