/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** `mock` serves /api/v1 from MSW in the browser; `real` calls VITE_API_BASE_URL (NestJS). */
  readonly VITE_API_MODE?: 'mock' | 'real';
  /** Empty = same origin. */
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_ENABLE_DEVTOOLS?: 'true' | 'false';
  /** Go-live release (e.g. `1`): screens whose backend ships later are marked Needs API. */
  readonly VITE_RELEASE?: string;
  /** Real mode: `false` stops serving unconnected modules from demo data. */
  readonly VITE_DEMO_DATA?: 'true' | 'false';
  /** Real mode: `true` lists the test-server logins on the login page (customer demos only). */
  readonly VITE_SHOW_TEST_LOGINS?: 'true' | 'false';
  /** Platform admin (/admin) data: `mock` (default) = MSW, `real` = the server. */
  readonly VITE_ADMIN_API?: 'mock' | 'real';
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** This build's id (A-379), also published as /version.json. */
declare const __APP_BUILD__: string;
