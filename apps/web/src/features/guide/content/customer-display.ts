import { MonitorCogIcon, MonitorIcon } from 'lucide-react';
import type { GuideSection } from '../guide-types';

/**
 * Dual-screen tills (e.g. DBL POS machines on Windows): setting up the machine, then the
 * customer display settings and daily use. `displaySetup-*` shots are illustrations drawn by
 * scripts/guide-shots/display.mjs; the rest are captured from the app.
 */
export const customerDisplaySections: GuideSection[] = [
  {
    key: 'displaySetup',
    icon: MonitorCogIcon,
    roles: ['owner', 'manager'],
    tasks: [
      {
        key: 'connect',
        steps: [{ key: 'screens', shot: 'displaySetup-connect-1' }, { key: 'cable' }],
      },
      {
        key: 'windowsDisplay',
        steps: [
          { key: 'open', shot: 'displaySetup-windowsDisplay-1' },
          { key: 'identify' },
          { key: 'extend' },
          { key: 'main' },
          { key: 'resolution' },
          { key: 'sleep' },
        ],
      },
      {
        key: 'touch',
        steps: [
          { key: 'open' },
          { key: 'setup' },
          { key: 'tap', shot: 'displaySetup-touch-1' },
          { key: 'test' },
        ],
      },
      {
        key: 'browser',
        steps: [
          { key: 'close' },
          { key: 'shortcut', shot: 'displaySetup-browser-1' },
          { key: 'target' },
          { key: 'name' },
          { key: 'permission', shot: 'displaySetup-browser-2' },
          { key: 'popups', shot: 'displaySetup-browser-3' },
          { key: 'startup' },
        ],
      },
    ],
  },
  {
    key: 'customerDisplay',
    icon: MonitorIcon,
    roles: ['owner', 'manager', 'cashier'],
    tasks: [
      {
        key: 'shopSettings',
        steps: [
          { key: 'open', shot: 'customerDisplay-shopSettings-1' },
          { key: 'enable' },
          { key: 'choose' },
        ],
      },
      {
        key: 'tillSettings',
        steps: [
          { key: 'open', shot: 'customerDisplay-tillSettings-1' },
          { key: 'autoOpen' },
          { key: 'welcome' },
          { key: 'slides' },
          { key: 'qr' },
          { key: 'test' },
        ],
      },
      {
        key: 'daily',
        steps: [
          { key: 'open', shot: 'customerDisplay-daily-1' },
          { key: 'fullscreen', shot: 'customerDisplay-daily-2' },
          { key: 'sale', shot: 'customerDisplay-daily-3' },
          { key: 'pay', shot: 'customerDisplay-daily-4' },
          { key: 'thanks', shot: 'customerDisplay-daily-5' },
        ],
      },
      {
        key: 'problems',
        steps: [
          { key: 'sameScreen' },
          { key: 'blocked' },
          { key: 'notUpdating' },
          { key: 'blank' },
          { key: 'touch' },
          { key: 'noMenu' },
        ],
      },
    ],
  },
];
