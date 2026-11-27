/**
 * Real mode with demo data: the app renders before the demo MSW worker is active, so requests
 * that only the worker can answer (demo-token requests, see lib/api.ts) wait on this gate.
 * Server requests never wait. main.tsx opens it once the worker starts — or fails to, in which
 * case demo requests go out and fail like any other unreachable request instead of hanging.
 */
let open!: () => void;

export const demoApiReady = new Promise<void>((resolve) => {
  open = resolve;
});

export function markDemoApiReady() {
  open();
}
