import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = '8107';
const server = spawn(process.execPath, [join(root, 'scripts/dev.mjs')], { env: { ...process.env, PORT: port, WORLD_DATA: '/tmp/shot.json' }, stdio: 'ignore' });
const url = `http://localhost:${port}/`;
for (let i = 0; i < 80; i++) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 150)); }
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: 960, height: 540 } })).newPage();
await page.goto(url);
await page.waitForFunction(() => window.__f1 && window.__f1.watch.active && window.__f1.world.phone);
await page.evaluate(() => { window.__f1.watch.wallet.data.adFree = true; window.__f1.watch.walker.x = -49; window.__f1.watch.walker.y = 48.8; window.__f1.watch.walker.yaw = Math.PI / 2; });
await page.waitForTimeout(500);
await page.keyboard.press('KeyE');
await page.waitForTimeout(6000);
await page.screenshot({ path: '/tmp/live-basketball.png' });
await browser.close(); server.kill();
