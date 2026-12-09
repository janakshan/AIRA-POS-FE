import { describe, expect, it, vi } from 'vitest';
import { createConnectionMonitor } from './connection';

function setup(probeResults: boolean[] = [], browserOnline = true) {
  let clock = 1_000_000;
  const intervals: (() => void)[] = [];
  const probe = vi.fn(async () => probeResults.shift() ?? true);
  const monitor = createConnectionMonitor({
    probe,
    browserOnline,
    now: () => clock,
    setInterval: (fn) => {
      intervals.push(fn);
      return intervals.length;
    },
    clearInterval: () => {
      intervals.length = 0;
    },
  });
  const tick = async (ms: number) => {
    clock += ms;
    for (const fn of [...intervals]) fn();
    await Promise.resolve();
    await Promise.resolve();
  };
  return { monitor, probe, tick, intervals };
}

const ok = { ms: 200, outcome: 'answered' as const, status: 200 };
const slow = { ms: 6_000, outcome: 'answered' as const, status: 200 };
const dead = { ms: 15_000, outcome: 'network' as const };

describe('connection monitor', () => {
  it('stays online through good answers and one slow one', () => {
    const { monitor } = setup();
    monitor.report(slow);
    monitor.report(ok);
    monitor.report(slow);
    expect(monitor.getState()).toMatchObject({ status: 'online', strikes: 1 });
  });

  it('goes offline after three slow answers in a row (reason slow)', () => {
    const { monitor } = setup();
    for (let i = 0; i < 3; i++) monitor.report(slow);
    expect(monitor.getState()).toMatchObject({ status: 'offline', reason: 'slow' });
  });

  it('calls it unreachable when requests fail or a proxy says the server is down', () => {
    const { monitor } = setup();
    monitor.report(dead);
    monitor.report({ ms: 100, outcome: 'answered', status: 502 });
    monitor.report(dead);
    expect(monitor.getState()).toMatchObject({ status: 'offline', reason: 'unreachable' });
  });

  it('a 4xx is the server answering: no strike', () => {
    const { monitor } = setup();
    for (let i = 0; i < 5; i++) monitor.report({ ms: 100, outcome: 'answered', status: 409 });
    expect(monitor.getState()).toMatchObject({ status: 'online', strikes: 0 });
  });

  it('comes back only after probes have succeeded for a minute', async () => {
    const { monitor, tick } = setup([true, true, true, true, true, true, true, true]);
    for (let i = 0; i < 3; i++) monitor.report(slow);
    await tick(10_000);
    expect(monitor.getState().status).toBe('offline');
    await tick(50_000);
    expect(monitor.getState().status).toBe('offline');
    await tick(10_000);
    expect(monitor.getState()).toMatchObject({ status: 'online', reason: null, strikes: 0 });
  });

  it('opened with no line (the browser still says online): back after one good probe', async () => {
    // FRONTEND_TICKET_OFFLINE_18: no answer yet this session, so nothing says the line flaps.
    const { monitor, tick } = setup([true]);
    for (let i = 0; i < 3; i++) monitor.report(dead);
    expect(monitor.getState()).toMatchObject({ status: 'offline', reason: 'unreachable' });
    await tick(10_000);
    expect(monitor.getState()).toMatchObject({ status: 'online', reason: null });
  });

  it('a line that answered and then died still waits the minute', async () => {
    const { monitor, tick } = setup([true, true]);
    monitor.report(ok);
    for (let i = 0; i < 3; i++) monitor.report(dead);
    await tick(10_000);
    expect(monitor.getState().status).toBe('offline');
  });

  it('a failed probe restarts the minute', async () => {
    const { monitor, tick } = setup([true, true, false, true, true, true, true, true, true, true]);
    monitor.report(ok); // the line worked before it died
    for (let i = 0; i < 3; i++) monitor.report(dead);
    await tick(10_000); // good
    await tick(10_000); // good
    await tick(10_000); // bad
    await tick(50_000); // good (restart)
    expect(monitor.getState().status).toBe('offline');
    await tick(60_000);
    expect(monitor.getState().status).toBe('online');
  });

  it('never comes back online while a payment holds it', async () => {
    const { monitor, tick } = setup();
    for (let i = 0; i < 3; i++) monitor.report(slow);
    const release = monitor.hold();
    await tick(10_000);
    await tick(70_000);
    expect(monitor.getState().status).toBe('offline');
    release();
    expect(monitor.getState().status).toBe('online');
  });

  it('follows the browser: offline at once, back after one good probe', async () => {
    const { monitor, probe } = setup();
    monitor.setBrowserOnline(false);
    expect(monitor.getState()).toMatchObject({ status: 'offline', reason: 'browser' });
    monitor.setBrowserOnline(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(probe).toHaveBeenCalled();
    expect(monitor.getState().status).toBe('online');
  });

  it('starts offline when the browser does', () => {
    const { monitor } = setup([], false);
    expect(monitor.getState()).toMatchObject({ status: 'offline', reason: 'browser' });
  });

  it('manual "Work offline" stays until switched off, and does not probe meanwhile', async () => {
    const { monitor, probe, tick } = setup();
    monitor.setManualOffline(true);
    expect(monitor.getState()).toMatchObject({ status: 'offline', reason: 'manual' });
    await tick(120_000);
    expect(probe).not.toHaveBeenCalled();
    expect(monitor.getState().status).toBe('offline');
    monitor.setManualOffline(false);
    await Promise.resolve();
    await Promise.resolve();
    expect(monitor.getState().status).toBe('online');
  });

  it('tells subscribers about changes', () => {
    const { monitor } = setup();
    const seen: string[] = [];
    monitor.subscribe((s) => seen.push(s.status));
    for (let i = 0; i < 3; i++) monitor.report(slow);
    expect(seen.at(-1)).toBe('offline');
  });
});
