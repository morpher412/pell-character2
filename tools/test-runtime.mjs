// Headless test of runtime/PellCharacter.js + runtime/example.html against each exported GLB.
import { chromium } from 'playwright-core';
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.glb': 'model/gltf-binary' };
const b = await chromium.launch({ executablePath: process.env.HOME + '/.cache/ms-playwright/chromium-1252/chrome-linux-arm64/chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
let failed = false;
for (const model of ['pell_meshopt.glb', 'pell.glb', 'pell_raw.glb']) {
  const page = await b.newPage({ viewport: { width: 900, height: 1100 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.route('http://pell.local/**', (route) => {
    const f = path.join(root, new URL(route.request().url()).pathname);
    if (!fs.existsSync(f)) return route.fulfill({ status: 404, body: 'nf' });
    route.fulfill({ body: fs.readFileSync(f), contentType: types[path.extname(f)] || 'application/octet-stream' });
  });
  await page.goto(`http://pell.local/runtime/example.html?model=../out/${model}`);
  await page.waitForFunction(() => window.pellReady, null, { timeout: 120000 });
  const r = await page.evaluate(() => {
    const { pell, THREE } = window;
    const out = { clips: Object.keys(pell.actions), bones: Object.keys(pell.bones).length, lids: !!pell.lids };
    const lid = () => +pell.lids.morphTargetInfluences[pell.lids.morphTargetDictionary.EyesClosed].toFixed(2);
    pell.blinking = false;
    for (const name of ['Neutral', 'Pointing', 'Resting']) {
      pell.stop(); pell.play(name, { fade: 0 }); pell.update(0.016); pell.root.updateMatrixWorld(true);
      // grip X axis should point from the hand toward the middle-finger knuckle
      const g = pell.grip('Left');
      g.updateWorldMatrix(true, false);
      const gx = new THREE.Vector3(1, 0, 0).transformDirection(g.matrixWorld);
      const h = pell.bone('LeftHand').getWorldPosition(new THREE.Vector3());
      const k = pell.bone('LeftHandMiddle1').getWorldPosition(new THREE.Vector3());
      out[name] = { lid: lid(), gripAlign: +gx.dot(k.sub(h).normalize()).toFixed(3) };
    }
    // blink layered over Neutral
    pell.stop(); pell.play('Neutral', { fade: 0 }); pell.blinking = true; pell._blinkT = 0; pell._nextBlink = 0.1;
    let maxLid = 0;
    for (let i = 0; i < 20; i++) { pell.update(0.016); maxLid = Math.max(maxLid, lid()); }
    out.blinkPeak = maxLid;
    pell.blinking = false;
    return out;
  });
  // screenshot: pointing with the glowing pole in the right hand
  await page.evaluate(() => { window.pell.stop(); window.pell.play('Pointing', { fade: 0 }); window.pole.visible = true; window.pell.update(0.016); });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(root, `renders/runtime_${model.replace('.glb', '')}.png`) });
  const ok = !errors.length && r.clips.length === 3 && r.lids && Math.abs(r.Resting.lid - 0.55) < 0.02 && r.Neutral.lid < 0.05 && r.blinkPeak > 0.9 && ['Neutral', 'Pointing', 'Resting'].every((n) => r[n].gripAlign > 0.95);
  failed ||= !ok;
  console.log(ok ? 'PASS' : 'FAIL', model, JSON.stringify(r), errors.length ? 'errors: ' + errors.join(' | ') : '');
  await page.close();
}
await b.close();
process.exit(failed ? 1 : 0);
