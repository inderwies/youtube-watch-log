// End-to-end smoke test. Drives the real app in headless Chromium with the Claude
// API stubbed, so it needs no key and makes no network calls.
//
//   npm i -D playwright && npx playwright install chromium
//   node test/smoke.mjs
//
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = 8765;
const server = spawn('python3', [join(HERE, '..', 'serve.py'), String(PORT)], { stdio: 'ignore' });
process.on('exit', () => server.kill());
await new Promise(r => setTimeout(r, 1200));

const BASE = `http://localhost:${PORT}`;
const fail = [];
const ok = m => console.log('  PASS  ' + m);
const check = (cond, m) => cond ? ok(m) : (fail.push(m), console.log('  FAIL  ' + m));

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: [] });
const page = await ctx.newPage();

const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

// Stub the Anthropic API so the photo path is exercised without a key or network.
await page.route('https://api.anthropic.com/**', route => route.fulfill({
  status: 200, contentType: 'application/json',
  body: JSON.stringify({
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: JSON.stringify({
      items: [
        { name: 'Grilled chicken breast', serving: '~180g', calories: 297, protein_g: 56, carbs_g: 0, fat_g: 7 },
        { name: 'Jasmine rice', serving: '1 cup cooked', calories: 205, protein_g: 4, carbs_g: 45, fat_g: 0 },
      ],
      confidence: 'medium', notes: 'Assumed no added oil on the rice.',
    }) }],
  }),
}));

await page.goto(BASE + '/index.html', { waitUntil: 'networkidle' });

console.log('\n[boot]');
check(await page.textContent('#dayTitle') === 'Today', 'opens on today');
check((await page.textContent('#calGoalLbl')).includes('2200'), 'calorie goal defaults to 2200');
check((await page.textContent('#proGoalLbl')).includes('160'), 'protein goal defaults to 160');
check((await page.textContent('#entries')).includes('Nothing logged'), 'empty state shown');

console.log('\n[manual entry]');
await page.click('#btnManual');
await page.fill('[data-f="name"]', 'Greek yogurt');
await page.fill('[data-f="calories"]', '150');
await page.fill('[data-f="protein_g"]', '20');
await page.fill('[data-f="carbs_g"]', '8');
check((await page.textContent('[data-totals]')).includes('150 kcal'), 'live totals update while typing');
await page.click('#sheetSave');
await page.waitForSelector('.entry');
check(await page.textContent('#calNow') === '150', 'calories ring total updated');
check(await page.textContent('#proNow') === '20', 'protein ring total updated');
check((await page.textContent('#remaining')).includes('2050'), 'remaining calories correct');
check((await page.textContent('#remaining')).includes('140g'), 'remaining protein correct');

console.log('\n[photo estimate]');
await page.click('.tab[data-view="settings"]');
await page.fill('#apiKey', 'sk-ant-test-key');
await page.dispatchEvent('#apiKey', 'change');
await page.click('.tab[data-view="today"]');
await page.waitForTimeout(300);
const png = readFileSync(join(HERE, 'meal.png'));
await page.setInputFiles('#photoInput', { name: 'meal.png', mimeType: 'image/png', buffer: png });
await page.waitForSelector('#sheetTitle:has-text("Review estimate")', { timeout: 15000 });
const body = await page.textContent('#sheetBody');
check(body.includes('Assumed no added oil'), 'model notes surfaced for review');
check((await page.locator('[data-item]').count()) === 2, 'two estimated items listed');
check((await page.textContent('[data-totals]')).includes('502 kcal'), 'estimate totals summed');
await page.locator('.itemcard').first().locator('[data-f="calories"]').fill('300');
check((await page.textContent('[data-totals]')).includes('505 kcal'), 'edits recompute totals');
await page.click('#sheetSave');
await page.waitForFunction(() => document.querySelectorAll('.entry').length === 3);
check(await page.textContent('#calNow') === '655', 'photo items added to the day');
check(await page.textContent('#proNow') === '80', 'protein from photo items added');
check(await page.locator('.entry .thumb img').count() > 0, 'photo thumbnail stored and shown');

console.log('\n[edit + delete]');
await page.locator('.entry').first().click();
await page.waitForSelector('#sheetTitle:has-text("Edit food")');
await page.fill('[data-f="protein_g"]', '25');
await page.click('#sheetSave');
await page.waitForTimeout(400);
check(await page.textContent('#proNow') === '85', 'edit persisted');

console.log('\n[day navigation]');
await page.click('#prevDay');
await page.waitForTimeout(250);
check(await page.textContent('#dayTitle') === 'Yesterday', 'previous day reachable');
check(await page.textContent('#calNow') === '0', 'yesterday is empty');
await page.click('#dayTitle');
await page.waitForTimeout(250);
check(await page.textContent('#dayTitle') === 'Today', 'tapping the title returns to today');

console.log('\n[history]');
await page.click('.tab[data-view="history"]');
await page.waitForSelector('.histrow');
check((await page.textContent('#histSummary')).includes('655'), 'history shows the day total');
check((await page.textContent('#histSummary')).includes('0/1'), 'protein-goal counter present');

console.log('\n[csv export]');
await page.click('.tab[data-view="settings"]');
await page.waitForSelector('#btnExport');
const dl = page.waitForEvent('download', { timeout: 10000 });
await page.click('#btnExport');
const download = await dl;
const csvPath = join(HERE, '.tmp-exported.csv');
await download.saveAs(csvPath);
const text = readFileSync(csvPath, 'utf8');
check(download.suggestedFilename().startsWith('food-log-'), 'CSV filename is dated');
check(text.split('\r\n')[0].replace(/^﻿/, '').startsWith('id,date,time,name,serving,calories,protein_g'),
  'CSV header is the documented column set');
check(text.split('\r\n').filter(l => l.trim()).length === 4, 'CSV has one row per logged item');
check(text.includes('Greek yogurt') && text.includes('Jasmine rice'), 'CSV contains the logged foods');

console.log('\n[csv import: round trip + idempotency]');
await page.setInputFiles('#csvInput', csvPath);
await page.waitForTimeout(600);
check((await page.textContent('#toast')).includes('already had'), 're-importing the same file changes nothing');
check((await page.textContent('#storageInfo')).includes('3 items'), 'no duplicates created');

// Re-export after that import: the file must come back byte-identical.
const dl2 = page.waitForEvent('download', { timeout: 10000 });
await page.click('#btnExport');
const csv2 = join(HERE, '.tmp-exported2.csv');
await (await dl2).saveAs(csv2);
check(readFileSync(csv2, 'utf8') === text,
  'export -> import -> export is byte-identical');

// Import into a wiped database: history restored from the CSV alone.
page.on('dialog', d => d.accept());
await page.click('#btnWipe');
await page.waitForTimeout(500);
check((await page.textContent('#storageInfo')).includes('0 items'), 'wipe clears the database');
await page.setInputFiles('#csvInput', csvPath);
await page.waitForTimeout(700);
check((await page.textContent('#storageInfo')).includes('3 items'), 'history restored from CSV after a wipe');
await page.click('.tab[data-view="today"]');
await page.waitForTimeout(400);
check(await page.textContent('#calNow') === '655', 'restored totals match what was exported');

console.log('\n[goals are adjustable]');
await page.click('.tab[data-view="settings"]');
await page.fill('#goalCal', '2600');
await page.dispatchEvent('#goalCal', 'change');
await page.fill('#goalPro', '180');
await page.dispatchEvent('#goalPro', 'change');
await page.reload({ waitUntil: 'networkidle' });
check((await page.textContent('#calGoalLbl')).includes('2600'), 'calorie goal persists across reload');
check((await page.textContent('#proGoalLbl')).includes('180'), 'protein goal persists across reload');
check(await page.textContent('#calNow') === '655', 'entries persist across reload');

console.log('\n[pwa]');
const sw = await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => !!r));
check(sw, 'service worker registered');
const man = await page.evaluate(async () => (await fetch('manifest.webmanifest')).json());
check(man.display === 'standalone' && man.icons.length === 3, 'manifest is installable');

console.log('\n[errors]');
const real = errors.filter(e => !/favicon/i.test(e));
check(real.length === 0, 'no console or page errors' + (real.length ? ': ' + real.slice(0, 3).join(' | ') : ''));

await browser.close();
server.kill();
console.log(`\n${fail.length ? 'FAILED: ' + fail.length : 'ALL PASSED'}`);
process.exit(fail.length ? 1 : 0);
