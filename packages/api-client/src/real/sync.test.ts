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
              permissions: ['pos.refund'],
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
      data: { id: 'emp_1', fullName: 'Mia', offlinePinCheck: '$argon2id$x', isActive: true },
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
});
