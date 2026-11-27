import { EMAILS, login, newPage, settle, shot, switchUser } from './lib.mjs';

/**
 * Customer display chapters: illustrations of the Windows / browser setup on a dual-screen till
 * (displaySetup-*), then the settings, the POS menu and the display itself (customerDisplay-*).
 */
export default async function display() {
  await illustrations();
  await inApp();
}

// ─── Illustrations ──────────────────────────────────────────────────────────────────────────
// Simplified drawings, not copies of the real Windows/browser UI: labels match what the user
// looks for, everything else is schematic.

const CSS = `
  * { box-sizing: border-box; margin: 0; }
  body { width: 1366px; height: 768px; font-family: "Segoe UI", system-ui, sans-serif; color: #1f2937;
         background: linear-gradient(180deg, #f4f6fb, #e9edf5); display: flex; flex-direction: column;
         padding: 36px 48px; gap: 24px; overflow: hidden; }
  h1 { font-size: 26px; font-weight: 650; color: #1e2a4a; }
  h1 small { display: block; font-size: 16px; font-weight: 400; color: #5b6478; margin-top: 4px; }
  .badge { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px;
           border-radius: 50%; background: #e8590c; color: #fff; font-weight: 700; font-size: 16px;
           box-shadow: 0 0 0 4px rgba(232, 89, 12, .2); flex-shrink: 0; }
  .ring { outline: 3px solid #e8590c; outline-offset: 4px; border-radius: 6px; }
  .win { background: #fff; border-radius: 10px; box-shadow: 0 12px 40px rgba(30, 42, 74, .18); overflow: hidden; }
  .titlebar { height: 36px; background: #f3f3f3; border-bottom: 1px solid #e1e1e1; display: flex;
              align-items: center; padding: 0 14px; font-size: 13px; color: #444; gap: 8px; }
  .titlebar .dots { margin-left: auto; letter-spacing: 18px; color: #777; }
  .btn { display: inline-flex; align-items: center; padding: 7px 18px; border-radius: 5px; font-size: 14px;
         border: 1px solid #c9c9c9; background: #fdfdfd; }
  .btn.primary { background: #0067c0; color: #fff; border-color: #0067c0; }
  .row { display: flex; align-items: center; gap: 14px; }
  .muted { color: #6b7280; }
  .monitor { display: flex; flex-direction: column; align-items: center; gap: 0; }
  .monitor .bezel { background: #1d2230; border-radius: 12px; padding: 12px; }
  .monitor .glass { background: #fff; border-radius: 4px; overflow: hidden; position: relative; }
  .monitor .neck { width: 40px; height: 34px; background: #3a4152; }
  .monitor .foot { width: 180px; height: 12px; background: #3a4152; border-radius: 6px; }
  .label { margin-top: 14px; text-align: center; font-size: 17px; font-weight: 600; color: #1e2a4a; }
  .label small { display: block; font-weight: 400; color: #5b6478; font-size: 14px; margin-top: 2px; }
`;

async function draw(page, name, body) {
  await page.setContent(
    `<!doctype html><html><head><style>${CSS}</style></head><body>${body}</body></html>`,
  );
  await page.waitForTimeout(150);
  await shot(page, name);
}

/** Tiny sketch of the POS screen (tiles + cart). */
const posSketch = `
  <div style="display:flex;height:100%;font-size:11px">
    <div style="flex:1;padding:10px;display:grid;grid-template-columns:repeat(4,1fr);gap:6px;align-content:start;background:#f4f6fb">
      ${Array.from({ length: 16 }, (_, i) => `<div style="height:42px;border-radius:6px;background:${['#dbe4ff', '#d3f9d8', '#fff3bf', '#ffe3e3'][i % 4]}"></div>`).join('')}
    </div>
    <div style="width:38%;padding:10px;border-left:1px solid #e5e7eb;display:flex;flex-direction:column;gap:6px">
      <b style="font-size:12px">Current sale</b>
      ${['Chocolate Cake', 'Butter Cake', 'Sandwich Bread'].map((n) => `<div style="display:flex;justify-content:space-between"><span>${n}</span><span>···</span></div>`).join('')}
      <div style="margin-top:auto;background:#1e2a4a;color:#fff;border-radius:6px;padding:8px;text-align:center;font-weight:600">Pay</div>
    </div>
  </div>`;

/** Tiny sketch of the customer display (order + total). */
const customerSketch = `
  <div style="display:flex;height:100%;font-size:12px">
    <div style="flex:1;padding:14px;display:flex;flex-direction:column;gap:8px">
      <b style="font-size:14px">Your order</b>
      ${['2 × Chocolate Cake', '1 × Butter Cake', '1 × Sandwich Bread'].map((n) => `<div style="border-bottom:1px solid #eee;padding-bottom:4px">${n}</div>`).join('')}
    </div>
    <div style="width:42%;background:#1e2a4a;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px">
      <span style="opacity:.8">Total</span><b style="font-size:20px">LKR 1,450.00</b>
    </div>
  </div>`;

function monitor({ w, h, inner, label, sub, num }) {
  return `
    <div class="monitor">
      <div class="bezel" style="position:relative">
        <div class="glass" style="width:${w}px;height:${h}px">${inner}</div>
        ${num ? `<span style="position:absolute;top:-14px;left:-14px" class="badge">${num}</span>` : ''}
      </div>
      <div class="neck"></div><div class="foot"></div>
      <div class="label">${label}<small>${sub}</small></div>
    </div>`;
}

async function illustrations() {
  const page = await newPage();

  // How it fits together: one Windows computer, two screens, two windows.
  await draw(
    page,
    'displaySetup-connect-1',
    `<h1>One Windows computer, two screens<small>The POS and the customer display are two windows of the same app, one on each screen.</small></h1>
     <div style="flex:1;display:flex;align-items:center;justify-content:center;gap:90px;position:relative">
       ${monitor({ w: 560, h: 330, inner: posSketch, label: 'Cashier touch screen', sub: 'POS window · main display', num: 1 })}
       ${monitor({ w: 400, h: 240, inner: customerSketch, label: 'Customer screen (faces the customer)', sub: 'Customer display window · second display', num: 2 })}
     </div>
     <div class="row" style="justify-content:center;gap:12px;font-size:15px" >
       <span style="padding:8px 16px;border-radius:8px;background:#1e2a4a;color:#fff;font-weight:600">Windows computer inside the POS</span>
       <span class="muted">→ screen 1 (built in) and screen 2 (built in, or HDMI / VGA at the back)</span>
     </div>`,
  );

  // Windows → Settings → System → Display.
  const screenBox = (n, w, h, on) =>
    `<div style="width:${w}px;height:${h}px;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:40px;font-weight:300;${on ? 'background:#0067c0;color:#fff;border:2px solid #0067c0' : 'background:#e8e8e8;color:#333;border:2px solid #c9c9c9'}">${n}</div>`;
  await draw(
    page,
    'displaySetup-windowsDisplay-1',
    `<h1>Windows Settings → System → Display<small>Right-click the desktop → Display settings. Numbers match the steps below.</small></h1>
     <div class="win" style="flex:1;display:flex;flex-direction:column">
       <div class="titlebar">Settings<span class="dots">—▢✕</span></div>
       <div style="flex:1;padding:22px 34px;display:flex;flex-direction:column;gap:16px">
         <div style="background:#f7f7f7;border-radius:8px;padding:22px;display:flex;align-items:flex-end;gap:26px;position:relative">
           <div class="ring">${screenBox(1, 220, 124, true)}</div>
           ${screenBox(2, 170, 96, false)}
           <span class="muted" style="font-size:13px;margin-left:8px;align-self:center">Select a display to change its settings.<br>1 = cashier screen · 2 = customer screen</span>
           <div class="row" style="margin-left:auto;gap:10px"><span class="badge">2</span><span class="btn ring">Identify</span></div>
         </div>
         <div style="display:grid;grid-template-columns:1fr auto;row-gap:30px;align-items:center;font-size:16px;margin-top:14px">
           <div><b style="font-weight:600">Multiple displays</b><div class="muted" style="font-size:13px">Choose the presentation mode for your displays</div></div>
           <div class="row"><span class="badge">3</span><span class="btn ring" style="min-width:260px;justify-content:space-between">Extend these displays <span>⌄</span></span></div>
           <div><b style="font-weight:600">Make this my main display</b><div class="muted" style="font-size:13px">Tick this on the cashier screen (1)</div></div>
           <div class="row"><span class="badge">4</span><span class="ring" style="display:inline-flex;align-items:center;gap:8px"><span style="width:20px;height:20px;border-radius:4px;background:#0067c0;color:#fff;display:inline-flex;align-items:center;justify-content:center;font-size:14px">✓</span> Make this my main display</span></div>
           <div><b style="font-weight:600">Display resolution</b> and <b style="font-weight:600">Scale</b><div class="muted" style="font-size:13px">Select screen 2 first, then pick the recommended values</div></div>
           <div class="row"><span class="badge">5</span><span class="btn" style="min-width:150px;justify-content:space-between">(Recommended) <span>⌄</span></span><span class="btn">100% <span style="margin-left:10px">⌄</span></span></div>
         </div>
       </div>
     </div>`,
  );

  // Tablet PC Settings → Setup → Touch input.
  const calib = (active) => `
    <div style="height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:20px;text-align:center;font-size:15px;${active ? '' : 'opacity:.35'}">
      <div>Touch this screen to identify it as the touchscreen.</div>
      <div class="muted" style="font-size:13px">If this is not the touchscreen, press Enter to move to the next screen.</div>
    </div>`;
  await draw(
    page,
    'displaySetup-touch-1',
    `<h1>Tablet PC Settings → Setup → Touch input<small>The message moves from screen to screen. Answer it on each screen.</small></h1>
     <div style="flex:1;display:flex;align-items:center;justify-content:center;gap:90px">
       <div style="position:relative">
         ${monitor({ w: 500, h: 290, inner: calib(true), label: 'On the cashier screen: tap it', sub: 'Windows now knows this screen has touch' })}
         <div style="position:absolute;left:50%;top:205px;transform:translateX(-50%);font-size:64px">👆</div>
       </div>
       <div style="position:relative">
         ${monitor({ w: 400, h: 230, inner: calib(true), label: 'On the customer screen: press Enter', sub: 'Skips the screen that has no touch' })}
         <div style="position:absolute;left:50%;top:190px;transform:translateX(-50%)"><span class="btn" style="font-size:18px;font-weight:600;padding:10px 26px;box-shadow:0 3px 0 #bbb">Enter ↵</span></div>
       </div>
     </div>`,
  );

  // Windows "Create Shortcut" box with the POS command line.
  await draw(
    page,
    'displaySetup-browser-1',
    `<h1>Desktop → right-click → New → Shortcut<small>Paste the line from the guide exactly as it is. It shows your own RBP address.</small></h1>
     <div style="flex:1;display:flex;align-items:center;justify-content:center">
       <div class="win" style="width:900px">
         <div class="titlebar">← Create Shortcut<span class="dots">✕</span></div>
         <div style="padding:30px 40px;display:flex;flex-direction:column;gap:16px">
           <div style="font-size:20px;color:#1e3a8a">What item would you like to create a shortcut for?</div>
           <div class="muted" style="font-size:14px">This wizard helps you to create shortcuts to local or network programs, files, folders, computers, or Internet addresses.</div>
           <div style="font-size:15px;margin-top:8px">Type the location of the item:</div>
           <div class="row">
             <span class="badge">1</span>
             <div class="ring" style="flex:1;border:1px solid #7a7a7a;padding:9px 10px;font-family:Consolas,monospace;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --kiosk-printing --app=https://…/pos</div>
             <span class="btn">Browse…</span>
           </div>
           <div class="muted" style="font-size:14px;margin-left:44px">Click Next to continue.</div>
           <div class="row" style="justify-content:flex-end;gap:10px;margin-top:40px;padding-top:16px;border-top:1px solid #eee">
             <span class="badge">2</span><span class="btn primary ring">Next</span><span class="btn">Cancel</span>
           </div>
         </div>
       </div>
     </div>`,
  );

  // Browser permission prompt.
  const browserFrame = (popover, markIcon = false) => `
    <div class="win" style="flex:1;position:relative">
      <div class="titlebar" style="background:#e9ecf1">RBP<span class="dots">—▢✕</span></div>
      <div style="display:flex;align-items:center;gap:10px;padding:8px 14px;border-bottom:1px solid #e5e7eb">
        <span class="muted">←  →  ⟳</span>
        <div style="flex:1;display:flex;align-items:center;gap:8px;background:#f1f3f4;border-radius:18px;padding:7px 14px;font-size:14px">
          ${markIcon ? '<span class="badge" style="width:24px;height:24px;font-size:13px">1</span><span class="ring" style="font-size:15px;padding:0 3px">⚙</span>' : '<span style="font-size:15px">⚙</span>'}<span>your RBP address</span><span class="muted">/pos</span>
        </div>
        <span class="muted">⋯</span>
      </div>
      <div style="position:absolute;inset:86px 0 0 0;opacity:.45;filter:grayscale(.3)">${posSketch}</div>
      ${popover}
    </div>`;
  await draw(
    page,
    'displaySetup-browser-2',
    `<h1>Allow the app to use both screens<small>Chrome asks once, the first time you open the customer display from the POS shortcut.</small></h1>
     ${browserFrame(`
       <div style="position:absolute;top:84px;left:70px;width:440px;background:#fff;border-radius:10px;box-shadow:0 10px 40px rgba(0,0,0,.25);padding:22px;display:flex;flex-direction:column;gap:16px">
         <div style="font-size:15px"><b>your RBP address</b> wants to</div>
         <div class="row" style="font-size:15px"><span style="font-size:22px">⧉</span> Manage windows on all your displays</div>
         <div class="row" style="justify-content:flex-end;gap:10px">
           <span class="btn">Block</span>
           <span class="badge">✓</span><span class="btn primary ring">Allow</span>
         </div>
       </div>`)}`,
  );

  // Site permissions: pop-ups + window management.
  const perm = (name, n) => `
    <div style="display:flex;align-items:center;gap:12px;font-size:15px;padding:6px 0">
      <span style="flex:1">${name}</span>
      <span class="badge">${n}</span><span class="btn ring" style="min-width:110px;justify-content:space-between">Allow <span>⌄</span></span>
    </div>`;
  await draw(
    page,
    'displaySetup-browser-3',
    `<h1>If the display was blocked: site permissions<small>Open your RBP address in a normal Chrome window, select the icon at the left of the address bar, then set both to Allow.</small></h1>
     ${browserFrame(
       `
       <div style="position:absolute;top:84px;left:70px;width:470px;background:#fff;border-radius:10px;box-shadow:0 10px 40px rgba(0,0,0,.25);padding:20px 22px;display:flex;flex-direction:column;gap:6px">
         <b style="font-size:16px;margin-bottom:6px">Permissions for this site</b>
         ${perm('Pop-ups and redirects', 2)}
         ${perm('Window management', 3)}
         <div class="muted" style="font-size:13px;margin-top:8px">Then close this panel and open the customer display again.</div>
       </div>`,
       true,
     )}`,
  );

  await page.context().close();
}

// ─── In the app ─────────────────────────────────────────────────────────────────────────────

const LOCATION = 'Bakery Outlet';
const tile = (page, name) => page.getByRole('button', { name: new RegExp(`^${name}`) }).first();
const dialog = (page) => page.getByRole('dialog').last();

async function hideToasts(page) {
  await page.addStyleTag({ content: '[data-sonner-toaster]{visibility:hidden !important}' });
}

async function inApp() {
  let page = await newPage();
  const context = page.context();

  // Owner: shop-wide choices (Settings → Business).
  // Tall viewport (set before sign-in, which goes full screen): the cropped cards fit
  // without scrolling under the sticky header.
  await page.setViewportSize({ width: 1366, height: 1600 });
  await login(page, EMAILS.owner);
  await page.goto('/settings/business');
  const fieldset = page.locator('fieldset', { hasText: 'Use a customer display' });
  await fieldset.waitFor();
  await settle(page);
  await fieldset.scrollIntoViewIfNeeded();
  await shot(page, 'customerDisplay-shopSettings-1', { locator: fieldset });

  // This till: welcome, a message slide and the payment QR (Settings → Devices).
  await page.goto('/settings/devices');
  const card = page.locator('[data-slot="card"]', { hasText: 'Open with the POS' }).last();
  await card.waitFor();
  await card.getByRole('switch').first().click(); // Open with the POS
  await card.getByLabel('Welcome message').fill('Welcome! Fresh from our oven today');
  await card.getByRole('button', { name: 'Add message' }).click();
  await card.getByLabel('Slide 1 text').fill('Fresh bread every morning from 6 am');
  await card.getByRole('button', { name: 'Add message' }).click();
  await card.getByLabel('Slide 2 text').fill('Birthday cakes made to order');
  await card
    .getByLabel('QR text')
    .fill('DEMO-LANKAQR-0002010102115204599953031445802LK5915PILOT FOODS');
  await settle(page);
  await hideToasts(page);
  await shot(page, 'customerDisplay-tillSettings-1', { locator: card });

  // Cashier side, in a normal-size tab of the same context (same till settings).
  await page.close();
  page = await context.newPage();
  await page.goto('/login');
  await switchUser(page, EMAILS.manager, { location: LOCATION });
  await page.goto('/pos');
  await page.locator('[data-screen-id="POS-001"]').waitFor();
  await settle(page, 600);
  await hideToasts(page);
  // "Open with the POS" is on: the first tap (here, opening the menu) opens the display.
  const opened = context.waitForEvent('page');
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menuitem', { name: 'Customer display' }).waitFor();
  await settle(page);
  await shot(page, 'customerDisplay-daily-1');

  // The display is a popup in the same context, so the POS channel reaches it.
  const display = await opened;
  await page.keyboard.press('Escape');
  await display.setViewportSize({ width: 1366, height: 768 });
  await display.locator('main[data-phase]').waitFor();
  await settle(display, 800);
  await shot(display, 'customerDisplay-daily-2');

  // A sale in progress.
  await page.bringToFront();
  await page.getByText('Bakery', { exact: true }).click();
  await tile(page, 'Chocolate Cake').click();
  await tile(page, 'Chocolate Cake').click();
  await tile(page, 'Butter Cake').click();
  await tile(page, 'Sandwich Bread').click();
  await settle(page);
  await display.locator('main[data-phase="cart"]').waitFor();
  await settle(display, 600);
  await shot(display, 'customerDisplay-daily-3');

  // Paying by bank transfer: amount + QR.
  await page.getByRole('button', { name: /^Pay · / }).click();
  await dialog(page).getByText('Amount due').waitFor();
  await dialog(page).getByRole('button', { name: 'Bank transfer' }).click();
  await settle(page);
  await display.locator('main[data-phase="payment"]').waitFor();
  await settle(display, 600);
  await shot(display, 'customerDisplay-daily-4');

  // Cash instead, with change, then the thank-you screen.
  await dialog(page).getByRole('button', { name: 'Cash' }).click();
  await dialog(page).getByRole('button', { name: 'LKR 1,000.00' }).click();
  await settle(page);
  await page.getByRole('button', { name: /^Take / }).click();
  await display.locator('main[data-phase="thanks"]').waitFor();
  await settle(display, 600);
  await shot(display, 'customerDisplay-daily-5');

  await context.close();
}
