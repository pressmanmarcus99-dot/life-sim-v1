// Workplaces: walk to the Harbor Construction door, start a shift and drive the forklift.  npm run e2e:jobs
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(process.env.E2E_OUT ?? join(root, 'e2e-out'));
await mkdir(outDir, { recursive: true });
const port = process.env.E2E_PORT ?? '8107';
const server = spawn(process.execPath, [join(root, 'scripts/dev.mjs')], { env: { ...process.env, PORT: port, WORLD_DATA: join(outDir, `jobs-${Date.now()}.json`) }, stdio: 'ignore' });
const url = `http://localhost:${port}/`;
for (let i = 0; i < 80; i++) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 150)); }
const results = [];
const check = (n, ok, d = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const problems = [];
try {
  const ctx = await browser.newContext({ viewport: { width: 960, height: 540 } });
  const a = await ctx.newPage();
  a.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  a.on('console', (m) => { if (m.type() === 'error') problems.push(`console.error: ${m.text()}`); });
  await a.goto(url);
  await a.waitForFunction(() => window.__f1 && window.__f1.watch.active && window.__f1.world.phone);
  await a.evaluate(() => { window.__f1.watch.wallet.data.adFree = true; });
  const W = () => a.evaluate(() => window.__f1.watch.debug());
  await a.evaluate(() => { const w = window.__f1.watch; w.walker.x = 75; w.walker.y = -38.5; w.walker.yaw = Math.PI / 2; });
  await a.waitForTimeout(600);
  check('a prompt offers entry at the construction door', /Harbor Construction/.test((await W()).prompt || ''), (await W()).prompt);
  await a.keyboard.press('KeyE');
  await a.waitForTimeout(400);
  check('E opens the job panel', (await W()).panel === 'job:construction', (await W()).panel);
  await a.click('#w-panel button[data-panel="start:forklift"]');
  await a.waitForFunction(() => window.__f1.watch.debug().state === 'job' && window.__f1.watch.debug().job?.phase === 'play', null, { timeout: 8000 });
  check('the server gave a shift and the forklift job started', true);
  const s0 = (await W()).job.fork;
  await a.keyboard.down('KeyW');
  await a.waitForTimeout(1500);
  await a.keyboard.up('KeyW');
  const s1 = (await W()).job.fork;
  check('W drives the forklift forward', Math.hypot(s1.x - s0.x, s1.y - s0.y) > 1, `${s1.x.toFixed(1)},${s1.y.toFixed(1)}`);
  await a.keyboard.down('KeyR');
  await a.waitForTimeout(1500);
  await a.keyboard.up('KeyR');
  const s2 = (await W()).job.fork;
  check('R raises the forks', s2.forkH > 0.5, s2.forkH.toFixed(2));
  await a.keyboard.down('KeyA');
  await a.keyboard.down('KeyW');
  await a.waitForTimeout(1600);
  await a.keyboard.up('KeyW');
  await a.keyboard.up('KeyA');
  const s3 = (await W()).job.fork;
  check('A steers left', Math.abs(s3.yaw - s2.yaw) > 0.05, `${s2.yaw.toFixed(2)} -> ${s3.yaw.toFixed(2)}`);
  await a.screenshot({ path: join(outDir, 'job-forklift.png') });
  await a.keyboard.press('Escape');
  await a.waitForTimeout(500);
  check('Esc leaves the site back to the street', (await W()).state === 'town');
  // Landscaping: a second workplace with its own machine
  await a.evaluate(() => { const w = window.__f1.watch; w.walker.x = 91; w.walker.y = -38.5; w.walker.yaw = Math.PI / 2; });
  await a.waitForTimeout(600);
  check('the landscaping door offers entry', /Greenfield/.test((await W()).prompt || ''), (await W()).prompt);
  await a.keyboard.press('KeyE');
  await a.waitForTimeout(400);
  await a.click('#w-panel button[data-panel="start:mower"]');
  await a.waitForFunction(() => window.__f1.watch.debug().job?.phase === 'play', null, { timeout: 8000 });
  await a.keyboard.press('Space');
  await a.keyboard.down('KeyW');
  await a.waitForTimeout(2500);
  await a.keyboard.up('KeyW');
  check('the hud shows the blades on and a mown percentage', /Blades\s*ON/i.test(await a.textContent('#w-job')) && /Mowed\s*[1-9]/.test(await a.textContent('#w-job')), (await a.textContent('#w-job')).slice(0, 80));
  await a.screenshot({ path: join(outDir, 'job-mower.png') });
  await a.keyboard.press('Escape');
  await a.waitForTimeout(400);
  check('no page errors', problems.length === 0, problems.join(' | ').slice(0, 300));
} catch (e) {
  check('script ran to the end', false, String(e).slice(0, 300));
} finally {
  await browser.close();
  server.kill();
}
const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
