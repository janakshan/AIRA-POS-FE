import { basicsSections } from './content/basics';
import { catalogSections } from './content/catalog';
import { customerDisplaySections } from './content/customer-display';
import { inventorySections } from './content/inventory';
import { posSections } from './content/pos';
import { productionSections } from './content/production';
import { reportsSections } from './content/reports';
import { restaurantSections } from './content/restaurant';
import { wholesaleSections } from './content/wholesale';
import type { GuideSection } from './guide-types';

/** Guide chapters in reading order. Text lives in the `guide` i18n namespace. */
export const GUIDE_SECTIONS: GuideSection[] = [
  ...basicsSections,
  ...posSections,
  ...customerDisplaySections,
  ...restaurantSections,
  ...catalogSections,
  ...inventorySections,
  ...productionSections,
  ...wholesaleSections,
  ...reportsSections,
];

/** Screens that exist in the menu but are not built yet (still on PlaceholderPage). */
export const COMING_SOON = ['settings'] as const;

/** Values the guide text may use: `{{origin}}` is this app's address (the guide is served by it). */
export const GUIDE_VALUES = { origin: typeof window === 'undefined' ? '' : window.location.origin };

export const shotUrl = (shot: string) => `/guide/shots/${shot}.jpg`;
