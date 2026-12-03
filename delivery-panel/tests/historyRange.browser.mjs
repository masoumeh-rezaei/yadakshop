import assert from 'node:assert/strict';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const panelRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(panelRoot, 'tests/fixtures/history-range');
const modules = resolve(panelRoot, 'node_modules');
const output = resolve(panelRoot, '../artifacts/history-range-move');
await mkdir(output, { recursive: true });
const vite = await createServer({ root, configFile: false, plugins: [react(), tailwind()],
  resolve: { alias: [
    { find: /^react$/, replacement: resolve(modules, 'react/index.js') },
    { find: /^react\/jsx-runtime$/, replacement: resolve(modules, 'react/jsx-runtime.js') },
    { find: /^react\/jsx-dev-runtime$/, replacement: resolve(modules, 'react/jsx-dev-runtime.js') },
    { find: /^react-dom\/client$/, replacement: resolve(modules, 'react-dom/client.js') },
    { find: /^react-dom$/, replacement: resolve(modules, 'react-dom/index.js') },
  ] }, server: { host: '127.0.0.1', port: 0, fs: { allow: [resolve(panelRoot, '..')] } } });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}`;
const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), headless: true });
const errors = [];
async function exercise(page, touch = false) {
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url); await page.waitForFunction(() => window.fixture);
  const slider = page.locator('.history-range');
  const value = () => slider.locator('input').evaluateAll(inputs => inputs.map(input => Number(input.value)));
  const observations = () => page.evaluate(() => window.observations);
  async function expectRange(expected) {
    await page.waitForFunction(expected => JSON.stringify([...document.querySelectorAll('.history-range input')].map(input => Number(input.value))) === JSON.stringify(expected), expected);
  }
  async function reset(range = [600, 840]) { await page.evaluate(range => window.fixture.range(range), range); await expectRange(range); await page.waitForTimeout(20); }
  async function point(minute) { const box = await slider.boundingBox(); return { x: box.x + 11 + (box.width - 22) * minute / 1440, y: box.y + 16 }; }
  const cdp = touch ? await page.context().newCDPSession(page) : null;
  const down = async minute => {
    const position = await point(minute);
    if (touch) await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...position, id: 1 }] });
    else { await page.mouse.move(position.x, position.y); await page.mouse.down(); }
  };
  const move = async (minute, yOffset = 0) => {
    const position = await point(minute);
    position.y += yOffset;
    if (touch) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...position, id: 1 }] });
    else await page.mouse.move(position.x, position.y, { steps: 8 });
  };
  const up = async () => { if (touch) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); else await page.mouse.up(); };
  await down(720); assert.deepEqual(await value(), [600, 840]);
  await move(840); await expectRange([720, 960]); await page.waitForTimeout(320);
  assert.equal((await observations()).commits.length, 0, 'Dragging must only preview until release.');
  await up(); assert.deepEqual((await observations()).commits, [[720, 960]]);
  await reset();
  const scrollBefore = await page.evaluate(() => window.scrollY);
  await down(720); await move(840, 80); await expectRange([720, 960]); await up();
  assert.deepEqual((await observations()).commits, [[720, 960]]);
  assert.equal(await page.evaluate(() => window.scrollY), scrollBefore);
  await reset(); await down(720); await move(1440); await expectRange([1200, 1440]);
  await move(735); await expectRange([615, 855]); await move(0); await expectRange([0, 240]);
  await move(720); await expectRange([600, 840]); await up();
  assert.equal((await observations()).commits.length, 1);
  await reset(); await down(600); await move(480); await up(); await expectRange([480, 840]);
  await reset(); await down(840); await move(960); await up(); await expectRange([600, 960]);
  await reset(); await down(200); await move(260); await up(); await expectRange([660, 900]);
  await reset([0, 1440]); await down(720); await move(900); await up(); await expectRange([0, 1440]);
  assert.equal((await observations()).commits.length, 0);
  await reset([600, 601]); await down(200); await move(260); await up(); await expectRange([660, 661]);
  console.log(`PASS: ${touch ? 'touch' : 'mouse'} translates the range on selected/unselected track, preserves width at day boundaries, reverses without drift, keeps endpoint resizing, and commits only on release.`);
  if (!touch) {
    await reset(); await slider.focus(); await page.keyboard.down('ArrowRight'); await expectRange([601, 841]);
    await page.waitForTimeout(320); assert.equal((await observations()).commits.length, 0);
    await page.keyboard.up('ArrowRight'); await page.waitForTimeout(300); assert.equal((await observations()).commits.length, 1);
    await reset(); await slider.focus(); await page.keyboard.press('Shift+ArrowLeft'); await expectRange([590, 830]);
    await page.keyboard.press('Home'); await expectRange([0, 240]); await page.keyboard.press('End'); await expectRange([1200, 1440]);
    await reset(); await slider.locator('input').first().focus(); await page.keyboard.press('ArrowRight'); await expectRange([601, 840]);
    await reset(); await down(720); await move(800); await expectRange([680, 920]);
    await page.evaluate(() => window.fixture.day('2026-12-02')); await expectRange([0, 1440]); await up();
    assert.equal((await observations()).commits.length, 0, 'Switching days must cancel a stale gesture.');
    await reset(); await page.evaluate(() => window.fixture.loading(true)); await page.waitForTimeout(50);
    await down(720); await move(900); await up(); await expectRange([600, 840]); assert.equal((await observations()).commits.length, 0);
    await page.evaluate(() => window.fixture.loading(false)); await page.waitForTimeout(50);
    await reset(); await down(720); await move(800); await expectRange([680, 920]);
    await slider.evaluate(element => element.releasePointerCapture(1)); await move(810); await page.waitForTimeout(30);
    const count = (await observations()).commits.length; await up(); assert.equal(count, 1); assert.equal((await observations()).commits.length, 1);
    console.log('PASS: whole-range and endpoint keyboard access remain distinct; day changes, loading and lost capture clean up gestures without duplicate/stale commits.');
  }
  await reset(); await down(720); await move(780); await up();
  await page.screenshot({ path: resolve(output, touch ? 'touch.png' : 'desktop.png'), fullPage: true });
}
try {
  const desktop = await browser.newPage({ viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce' });
  await exercise(desktop);
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  await exercise(mobile, true);
  assert.deepEqual(errors, []);
} finally { await browser.close(); await vite.close(); }
