// Mapping rules for importing the old Venmean (VB.NET) POS database into RBP.
// Edit this file, then re-run the import: everything is matched by a stable key, so a re-run
// updates what it created instead of duplicating it.

/** Prefix for category/product codes, so imported rows never collide with other data. */
export const CODE_PREFIX = 'VM';

/** Spelling fixes applied word by word to category and item names (case-insensitive). */
export const WORD_FIXES = [
  [/\bvegetablerice&curry/gi, 'Vegetable Rice & Curry '],
  [/\bvegitable\b|\bvegiitable\b/gi, 'Vegetable'],
  [/\bdisses\b/gi, 'Dishes'],
  [/\bittalian\b/gi, 'Italian'],
  [/\bchines\b/gi, 'Chinese'],
  [/\bburiyani\b/gi, 'Biriyani'],
  [/\bsnak\b/gi, 'Snacks'],
  [/\bshortees\b/gi, 'Short Eats'],
  [/\bcock\b/gi, 'Coke'],
  [/\bchocklate\b|\bchocalate\b/gi, 'Chocolate'],
  [/\bcofee\b/gi, 'Coffee'],
  [/\bnescofee\b/gi, 'Nescafe'],
  [/\bpeace\b/gi, 'Piece'],
  [/\bdevel\b/gi, 'Devilled'],
  [/\bbornless\b/gi, 'Boneless'],
  [/\bsamsa\b/gi, 'Samosa'],
  [/\bpatt\b/gi, 'Patty'],
  [/\bcutlute\b|\bcutlut\b/gi, 'Cutlet'],
  [/\btomatto\b/gi, 'Tomato'],
  [/\bomlette\b|\bomlet\b/gi, 'Omelette'],
  [/\bboilled\b/gi, 'Boiled'],
  [/\bportallo\b/gi, 'Portello'],
  [/\bginger bear\b/gi, 'Ginger Beer'],
  [/\bwaffers\b/gi, 'Wafers'],
  [/\bfluda\b/gi, 'Faluda'],
  [/\bfriedrice\b/gi, 'Fried Rice'],
  [/\bcury\b/gi, 'Curry'],
  [/\btofee\b|\btoffe\b/gi, 'Toffee'],
  [/\bchiken\b/gi, 'Chicken'],
  [/\bvanila\b/gi, 'Vanilla'],
  [/\bmarjarin\b/gi, 'Margarine'],
  [/\bm\/maid\b/gi, 'Minute Maid'],
  [/\bplanedosa\b/gi, 'Plain Dosa'],
  [/\boniondosa\b/gi, 'Onion Dosa'],
  [/\bpaperdosa\b/gi, 'Paper Dosa'],
  [/\bgheedosa\b/gi, 'Ghee Dosa'],
  [/\bmasladosa\b/gi, 'Masala Dosa'],
  [/\beggdosa\b/gi, 'Egg Dosa'],
  [/\bcakepcs\b/gi, 'Cake Pcs'],
  [/\bwattlapam\b/gi, 'Watalappan'],
  [/\bsmbal\b/gi, 'Sambal'],
  [/\bbake rolle\b/gi, 'Baked Roll'],
  [/\btrangel\b/gi, 'Triangle'],
  [/\bmathulai\b/gi, 'Mathulai'],
  [/(\d)\s*ml\b/gi, '$1ml'],
  [/&/g, ' & '],
  [/\bjaffna\b/gi, 'Jaffna'],
  [/\bbig\b/gi, 'Big'],
  [/\bsh\b/gi, 'SH'],
  [/(\w)\(/g, '$1 ('],
];

/** Whole-name overrides by old ItemID, for names the word fixes can't tidy. */
export const ITEM_NAME_OVERRIDES = {
  137: 'Portello 175ml',
  177: 'Mix (Big) Pizza',
  183: 'Veg Jaffna (M) Pizza',
  184: 'Veg Jaffna (Big) Pizza',
  185: 'Chicken Jaffna (S) Pizza',
  187: 'Chicken Jaffna (Big) Pizza',
  190: 'Prawn Jaffna (Big) Pizza',
  194: 'Mutton Jaffna (M) Pizza',
  195: 'Mutton Jaffna (Big) Pizza',
  196: 'Mix Jaffna (S) Pizza',
  197: 'Mix Jaffna (M) Pizza',
  253: 'Chocolate Wafers',
};

/** Category display colours (by old CategoryID); subcategories inherit their parent's colour. */
export const CATEGORY_COLORS = {
  1: '#c0392b', // Kottu
  2: '#2980b9', // Soft Drink
  3: '#27ae60', // Rice
  5: '#8e44ad', // Bakery
  6: '#d35400', // Biriyani
  7: '#16a085', // Soup Kettle
  8: '#e84393', // Ice Cream
  9: '#f39c12', // Chinese Fried Noodles
  10: '#6d4c41', // Tea
  15: '#e74c3c', // Pizza
  16: '#7f8c8d', // Dishes
  17: '#fd79a8', // Sweets
  18: '#e67e22', // Short Eats
  20: '#f1c40f', // Snacks
  21: '#5d4037', // Chocolate
  22: '#a1887f', // Bun
  23: '#00b894', // Sandwich
  24: '#fdcb6e', // Dosa
};
export const DEFAULT_COLOR = '#64748b';

/**
 * The new POS lists only products flagged for the quick pad. The old pad had just 32 buttons (rice
 * and kottu), so show every product; the old pad items still come first via quickPadOrder.
 */
export const SHOW_ALL_ON_POS = true;

/** Old categories whose items are counted in pieces; everything else is a cooked portion. */
export const PCS_CATEGORIES = new Set([2, 5, 8, 10, 17, 18, 20, 21, 22, 23]);

/**
 * Kitchen station per old category, by station code (looked up via /catalog/kitchen-stations).
 * Categories not listed are sold over the counter and don't go to a station.
 */
export const STATION_BY_CATEGORY = {
  1: 'KIT',
  3: 'KIT',
  6: 'KIT',
  7: 'KIT',
  9: 'KIT',
  15: 'KIT',
  16: 'KIT',
  24: 'KIT',
  20: 'KIT',
  2: 'BAR',
  8: 'BAR',
  10: 'BAR',
};

/** Tables: the old system kept only names (T1…T9), no seats or areas. */
export const TABLE_DEFAULTS = { area: 'Main Hall', seats: 4 };

/**
 * Staff, by old StaffId. The old PINs and passwords are encrypted, so new 4-digit PINs are set
 * here. `role` is a role code from /settings/roles. PINs are only set when an employee is first
 * created; a re-run never changes them.
 */
export const STAFF = {
  2: { pin: '4102', role: 'MANAGER' }, // Vageesan (the only active login in the old system)
  3: { pin: '4103', role: 'RESTAURANT_CASHIER' }, // Pream
  4: { pin: '4104', role: 'RESTAURANT_CASHIER' }, // Jothi
  5: { pin: '4105', role: 'RESTAURANT_CASHIER' }, // Kanthan
};

/** Login accounts get <username>@<domain>; passwords come from --user-password (first run only). */
export const USER_EMAIL_DOMAIN = 'penizula.demo';
