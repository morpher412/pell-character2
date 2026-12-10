// Combine several PNGs into one side-by-side contact sheet (uses headless Chromium canvas).
import { chromium } from 'playwright-core';
import fs from 'fs';
const [out, ...files] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: process.env.HOME + '/.cache/ms-playwright/chromium-1252/chrome-linux-arm64/chrome' });
const p = await b.newPage();
const data = files.map((f) => fs.readFileSync(f).toString('base64'));
const png = await p.evaluate(async (d) => {
  const imgs = await Promise.all(d.map(async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); return i; }));
  const h = 700, ws = imgs.map((i) => Math.round(i.width * h / i.height));
  const c = document.createElement('canvas'); c.width = ws.reduce((a, b) => a + b, 0); c.height = h;
  const ctx = c.getContext('2d'); let x = 0;
  imgs.forEach((i, k) => { ctx.drawImage(i, x, 0, ws[k], h); x += ws[k]; });
  return c.toDataURL('image/png').split(',')[1];
}, data);
fs.writeFileSync(out, Buffer.from(png, 'base64'));
await b.close();
