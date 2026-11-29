import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useNewVersion } from './use-new-version';

const serve = (body: unknown, ok = true) =>
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok, json: async () => body } as Response);

describe('useNewVersion (A-379)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('says so when a newer build is live', async () => {
    serve({ build: 'a-later-build' });
    const { result } = renderHook(() => useNewVersion());
    await waitFor(() => expect(result.current).toBe(true));
  });

  it('stays quiet for this build, or when there is no version file', async () => {
    const same = serve({ build: __APP_BUILD__ });
    const { result } = renderHook(() => useNewVersion());
    await waitFor(() => expect(same).toHaveBeenCalled());
    expect(result.current).toBe(false);

    vi.restoreAllMocks();
    const missing = serve({}, false);
    const other = renderHook(() => useNewVersion());
    await waitFor(() => expect(missing).toHaveBeenCalled());
    expect(other.result.current).toBe(false);
  });
});
