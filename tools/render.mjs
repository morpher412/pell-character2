// Usage: node tools/render.mjs [--pose name] [--views a,b,c] [--out dir] [--export file.glb] [--noclothes]
import { chromium } from 'playwright-core';
import { chromePath } from './chrome.mjs';
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const views = arg('views', 'front,threeq,side,back').split(',').filter((v) => v !== 'none');
const poses = arg('pose', 'rest').split(',');
const out = path.resolve(arg('out', path.join(root, 'renders')));
fs.mkdirSync(out, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript' };
const b = await chromium.launch({ executablePath: chromePath(), args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await b.newPage({ viewport: { width: 900, height: 1200 } });
page.on('console', (m) => console.log('[page]', m.text()));
page.on('pageerror', (e) => { console.error('[pageerror]', e.message); });
await page.route('http://pell.local/**', (route) => {
  const u = new URL(route.request().url());
  const f = path.join(root, u.pathname === '/' ? 'index.html' : u.pathname);
  if (!fs.existsSync(f)) return route.fulfill({ status: 404, body: 'nf' });
  route.fulfill({ body: fs.readFileSync(f), contentType: types[path.extname(f)] || 'application/octet-stream' });
});
await page.goto('http://pell.local/');
await page.waitForFunction(() => window.apiReady === true, null, { timeout: 60000 });
const info = await page.evaluate((o) => window.api.build(o), { withClothes: !process.argv.includes('--noclothes') });
console.log('build', info.ms + 'ms', 'tris', info.tris, JSON.stringify(info.stats));
if (arg('lights')) await page.evaluate((m) => window.api.lights(m), arg('lights'));
if (arg('inspect')) console.log('inspect', JSON.stringify(await page.evaluate((m) => window.api.inspect(m), arg('inspect'))));
if (process.argv.includes('--facetex')) fs.writeFileSync(path.join(out, 'facetex.png'), Buffer.from((await page.evaluate(() => window.api.faceTex())).split(',')[1], 'base64'));
const only = arg('only');
if (only) await page.evaluate((o) => window.api.only(o.split(',')), only);
for (const pose of poses) {
  await page.evaluate((p) => window.api.pose(p), pose);
  if (process.argv.includes('--debug')) console.log(pose, JSON.stringify(await page.evaluate(() => window.api.debug())));
  for (const v of views) {
    const [name, ov] = v.split(':');
    const url = await page.evaluate(([n, o]) => window.api.render(n, o ? JSON.parse(o) : {}), [name, ov]);
    const file = path.join(out, `${pose}_${name}.png`);
    fs.writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
    console.log('wrote', file);
  }
}
const paint = arg('paint');
if (paint) {
  const c = JSON.parse(fs.readFileSync(paint, 'utf8'));
  for (const pose of poses) {
    await page.evaluate((p) => window.api.pose(p), pose);
    const url = await page.evaluate((o) => window.api.renderPaint(o), c);
    fs.writeFileSync(path.join(out, `${pose}_paint.png`), Buffer.from(url.split(',')[1], 'base64'));
  }
}
const check = arg('check');
if (check) {
  const vb64 = fs.readFileSync(check).toString('base64');
  for (const clip of ['', 'Neutral', 'Pointing', 'Resting']) {
    const info = await page.evaluate(([b, c]) => window.api.verify(b, c), [vb64, clip]);
    if (!clip) console.log('reimport', JSON.stringify(info));
    const v = clip === 'Resting' ? 'seated' : 'threeq';
    const url = await page.evaluate((n) => window.api.render(n), v);
    const file = path.join(out, `check_${clip || 'Rest'}_${v}.png`);
    fs.writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
  }
}
const exp = arg('export');
if (exp) {
  const b64 = await page.evaluate(() => window.api.exportGLB());
  fs.writeFileSync(exp, Buffer.from(b64, 'base64'));
  console.log('exported', exp, fs.statSync(exp).size, 'bytes');
  if (process.argv.includes('--verify')) {
    const vb64 = fs.readFileSync(exp).toString('base64');
    for (const clip of ['', 'Neutral', 'Pointing', 'Resting']) {
      const info = await page.evaluate(([b, c]) => window.api.verify(b, c), [vb64, clip]);
      if (!clip) console.log('reimport', JSON.stringify(info));
      const v = clip === 'Resting' ? 'seated' : 'threeq';
      const url = await page.evaluate((n) => window.api.render(n), v);
      const file = path.join(out, `glb_${clip || 'Rest'}_${v}.png`);
      fs.writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
      console.log('wrote', file);
    }
  }
}
await b.close();
