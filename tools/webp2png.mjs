import { chromium } from 'playwright-core';
import fs from 'fs'; import path from 'path';
const [inDir, outDir] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: process.env.HOME+'/.cache/ms-playwright/chromium-1252/chrome-linux-arm64/chrome' });
const p = await b.newPage();
for (const f of fs.readdirSync(inDir).filter(f=>f.endsWith('.webp'))) {
  const data = fs.readFileSync(path.join(inDir,f)).toString('base64');
  const png = await p.evaluate(async d => { const img = new Image(); img.src='data:image/webp;base64,'+d; await img.decode();
    const c=document.createElement('canvas'); c.width=img.width; c.height=img.height; c.getContext('2d').drawImage(img,0,0);
    return [c.toDataURL('image/png').split(',')[1], img.width, img.height]; }, data);
  fs.writeFileSync(path.join(outDir, f.replace('.webp','.png')), Buffer.from(png[0],'base64')); console.log(f, png[1]+'x'+png[2]);
}
await b.close();
