// Procedural hand-painted textures (tileable). Values are mostly greyscale multipliers around ~0.85
// so per-vertex colour carries the hue; the plaid carries its own colours.
import * as THREE from 'three';

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = Math.imul(s ^ (s >>> 15), 2246822519 + (s | 1)) >>> 0), (s ^= s >>> 13), (s >>> 0) / 4294967295);
}

// draw with wrap-around so the tile is seamless
function wrapDraw(ctx, size, x, y, r, draw) {
  for (const dx of [-size, 0, size])
    for (const dy of [-size, 0, size]) {
      if (x + dx < -r || x + dx > size + r || y + dy < -r || y + dy > size + r) continue;
      draw(x + dx, y + dy);
    }
}

function strokes(ctx, size, rand, { count, len, width, light, dark, angle = null, angleJitter = Math.PI, alpha = 0.35 }) {
  ctx.lineCap = 'round';
  for (let i = 0; i < count; i++) {
    const x = rand() * size, y = rand() * size;
    const a = (angle ?? rand() * Math.PI) + (rand() - 0.5) * angleJitter;
    const l = len * (0.5 + rand());
    const w = width * (0.5 + rand());
    const v = rand();
    const g = v < 0.5 ? dark + (light - dark) * v * 0.6 : light - (light - dark) * (1 - v) * 0.6;
    const c = Math.round(255 * Math.min(1, g));
    ctx.strokeStyle = `rgba(${c},${c},${c},${alpha * (0.5 + rand() * 0.5)})`;
    ctx.lineWidth = w;
    const bend = (rand() - 0.5) * l * 0.4;
    wrapDraw(ctx, size, x, y, l, (px, py) => {
      ctx.beginPath();
      ctx.moveTo(px - Math.cos(a) * l / 2, py - Math.sin(a) * l / 2);
      ctx.quadraticCurveTo(px - Math.sin(a) * bend, py + Math.cos(a) * bend, px + Math.cos(a) * l / 2, py + Math.sin(a) * l / 2);
      ctx.stroke();
    });
  }
}

function canvasTex(size, paint, { srgb = true } = {}) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  paint(ctx, size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 4;
  return t;
}
// palette-knife patches: angular polygons of lighter/darker paint with hard edges
function patches(ctx, size, rand, { count, size: ps, light, dark, alpha = 0.3 }) {
  for (let i = 0; i < count; i++) {
    const x = rand() * size, y = rand() * size, r = ps * (0.4 + rand());
    const g = dark + (light - dark) * rand();
    const c = Math.round(255 * Math.min(1, g));
    ctx.fillStyle = `rgba(${c},${c},${c},${alpha * (0.5 + rand() * 0.5)})`;
    const n = 3 + Math.floor(rand() * 3), a0 = rand() * Math.PI * 2, stretch = 0.35 + rand() * 0.5;
    const pts = [];
    for (let k = 0; k < n; k++) {
      const a = a0 + (k / n) * Math.PI * 2 + (rand() - 0.5) * 0.8;
      pts.push([Math.cos(a) * r, Math.sin(a) * r * stretch]);
    }
    const rot = rand() * Math.PI;
    wrapDraw(ctx, size, x, y, r, (px, py) => {
      ctx.beginPath();
      pts.forEach(([u, v], k) => { const X = px + u * Math.cos(rot) - v * Math.sin(rot), Y = py + u * Math.sin(rot) + v * Math.cos(rot); k ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); });
      ctx.closePath(); ctx.fill();
    });
  }
}
const fill = (ctx, size, g) => { const c = Math.round(255 * g); ctx.fillStyle = `rgb(${c},${c},${c})`; ctx.fillRect(0, 0, size, size); };

export function makeTextures() {
  const T = {};
  // skin: soft dabs
  T.skin = canvasTex(512, (ctx, s) => {
    const r = rng(11); fill(ctx, s, 0.9);
    strokes(ctx, s, r, { count: 900, len: 26, width: 9, light: 1.0, dark: 0.72, alpha: 0.18 });
    strokes(ctx, s, r, { count: 500, len: 10, width: 3, light: 1.0, dark: 0.65, alpha: 0.2 });
  });
  // waxed canvas: broad knife strokes + faint weave
  T.canvas = canvasTex(1024, (ctx, s) => {
    const r = rng(23); fill(ctx, s, 0.84);
    patches(ctx, s, r, { count: 900, size: 70, light: 1.08, dark: 0.6, alpha: 0.35 });
    strokes(ctx, s, r, { count: 700, len: 90, width: 26, light: 1.0, dark: 0.62, alpha: 0.22 });
    strokes(ctx, s, r, { count: 1600, len: 30, width: 6, light: 1.0, dark: 0.6, alpha: 0.2 });
    ctx.globalAlpha = 0.07;
    for (let i = 0; i < s; i += 4) { ctx.fillStyle = '#000'; ctx.fillRect(i, 0, 1, s); ctx.fillRect(0, i, s, 1); }
    ctx.globalAlpha = 1;
  });
  // loose hand-woven knit (scarf, knit layer): chunky threads with dark gaps between them
  T.knit = canvasTex(512, (ctx, s) => {
    const r = rng(37); fill(ctx, s, 0.35);
    const n = 22, st = s / n;
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const x = i * st, y = j * st, over = (i + j) % 2;
        for (const dir of [0, 1]) {
          const g = 0.78 + r() * 0.24 - (dir === over ? 0 : 0.12);
          const c = Math.round(255 * Math.min(1, g));
          ctx.fillStyle = `rgb(${c},${c},${c})`;
          const jx = (r() - 0.5) * st * 0.18, jy = (r() - 0.5) * st * 0.18;
          if (dir === 0) ctx.fillRect(x + jx, y + st * 0.2 + jy, st * 1.0, st * 0.6);
          else ctx.fillRect(x + st * 0.2 + jx, y + jy, st * 0.6, st * 1.0);
        }
      }
    strokes(ctx, s, r, { count: 400, len: 16, width: 2, light: 1.0, dark: 0.45, alpha: 0.25 });
  });
  // plaid shirt (actual colours)
  T.plaid = canvasTex(512, (ctx, s) => {
    const r = rng(41);
    ctx.fillStyle = '#8C7F6A'; ctx.fillRect(0, 0, s, s);
    const n = 4, step = s / n;
    ctx.globalAlpha = 0.55; ctx.fillStyle = '#5A4A3A';
    for (let i = 0; i < n; i++) { ctx.fillRect(i * step, 0, step * 0.38, s); ctx.fillRect(0, i * step, s, step * 0.38); }
    ctx.globalAlpha = 0.5; ctx.fillStyle = '#3E3229';
    for (let i = 0; i < n; i++) { ctx.fillRect(i * step + step * 0.62, 0, step * 0.06, s); ctx.fillRect(0, i * step + step * 0.62, s, step * 0.06); }
    ctx.globalAlpha = 1;
    strokes(ctx, s, r, { count: 500, len: 30, width: 6, light: 1.0, dark: 0.4, alpha: 0.12 });
  });
  // cotton/drill for trousers
  T.cloth = canvasTex(512, (ctx, s) => {
    const r = rng(53); fill(ctx, s, 0.84);
    patches(ctx, s, r, { count: 450, size: 40, light: 1.06, dark: 0.62, alpha: 0.3 });
    strokes(ctx, s, r, { count: 900, len: 40, width: 10, light: 1.0, dark: 0.6, alpha: 0.2, angle: Math.PI / 2, angleJitter: 0.8 });
    ctx.globalAlpha = 0.06;
    for (let i = 0; i < s * 2; i += 5) { ctx.strokeStyle = '#000'; ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i - s, s); ctx.stroke(); }
    ctx.globalAlpha = 1;
  });
  // leather: mottled, scuffs
  T.leather = canvasTex(512, (ctx, s) => {
    const r = rng(67); fill(ctx, s, 0.85);
    patches(ctx, s, r, { count: 300, size: 30, light: 1.05, dark: 0.65, alpha: 0.25 });
    strokes(ctx, s, r, { count: 700, len: 22, width: 12, light: 1.0, dark: 0.6, alpha: 0.2 });
    strokes(ctx, s, r, { count: 260, len: 14, width: 2, light: 1.0, dark: 1.0, alpha: 0.25 }); // light scratches
  });
  // hair: long streaks
  T.hair = canvasTex(512, (ctx, s) => {
    const r = rng(79); fill(ctx, s, 1.0);
    // fine strands running along v (the UVs follow each lock): a near-white detail map (the colour is in the
    // vertex colours), single darker hairs, not wood grain
    strokes(ctx, s, r, { count: 3600, len: 200, width: 1.6, light: 1.0, dark: 0.5, alpha: 0.4, angle: Math.PI / 2, angleJitter: 0.06 });
    strokes(ctx, s, r, { count: 1600, len: 160, width: 1.1, light: 1.0, dark: 0.9, alpha: 0.35, angle: Math.PI / 2, angleJitter: 0.08 });
  });
  // metal: brushed
  T.metal = canvasTex(256, (ctx, s) => {
    const r = rng(83); fill(ctx, s, 0.85);
    strokes(ctx, s, r, { count: 300, len: 20, width: 6, light: 1.0, dark: 0.5, alpha: 0.3 });
  });
  return T;
}

export function makeMaterials(T) {
  const M = {};
  const std = (name, map, o = {}) => {
    const m = new THREE.MeshStandardMaterial({ name, map, vertexColors: true, roughness: 0.85, metalness: 0, ...o });
    M[name] = m;
  };
  std('Skin', T.skin, { roughness: 0.7 });
  std('Hair', T.hair, { roughness: 0.88 });
  // dry hair: almost no specular sheen (a plastic sheen over every lock would lift its darks and look wet)
  M.Hair = new THREE.MeshPhysicalMaterial({ name: 'Hair', map: T.hair, vertexColors: true, roughness: 0.9, metalness: 0, specularIntensity: 0.12 });
  std('Eye', null, { roughness: 0.22 });
  std('Coat', T.canvas, { roughness: 0.62, side: THREE.DoubleSide });
  std('Knit', T.knit, { roughness: 0.95, side: THREE.DoubleSide });
  std('Shirt', T.plaid, { roughness: 0.9, side: THREE.DoubleSide });
  std('Trousers', T.cloth, { roughness: 0.9, side: THREE.DoubleSide });
  std('Leather', T.leather, { roughness: 0.7 });
  std('Brass', T.metal, { roughness: 0.42, metalness: 0.75 });
  return M;
}
