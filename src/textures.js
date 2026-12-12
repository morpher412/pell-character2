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
  // Weathered hands
  T.skin = canvasTex(512, (ctx, s) => {
    const r = rng(11); fill(ctx, s, 0.9);
    strokes(ctx, s, r, { count: 1600, len: 24, width: 8, light: 1.0, dark: 0.64, alpha: 0.23 });
    strokes(ctx, s, r, { count: 4400, len: 11, width: 3, light: 1.0, dark: 0.55, alpha: 0.23 });
  });
  // waxed canvas: broad knife strokes + faint weave
  T.canvas = canvasTex(1024, (ctx, s) => {
    const r = rng(23); fill(ctx, s, 0.84);
    patches(ctx, s, r, { count: 1100, size: 63, light: 1.06, dark: 0.46, alpha: 0.42 });
    strokes(ctx, s, r, { count: 860, len: 96, width: 18, light: 1.0, dark: 0.49, alpha: 0.37, angle: 1.38, angleJitter: 0.7 });
    strokes(ctx, s, r, { count: 1600, len: 30, width: 6, light: 1.0, dark: 0.6, alpha: 0.2 });
    ctx.globalAlpha = 0.07;
    for (let i = 0; i < s; i += 4) { ctx.fillStyle = '#000'; ctx.fillRect(i, 0, 1, s); ctx.fillRect(0, i, s, 1); }
    ctx.globalAlpha = 1;
  });
  // crumpled waxed canvas as a normal map: irregular flat planes (Voronoi cells, taller than wide so they hang),
  // each tilted its own way, with straight hard edges between them, like the palette-knife planes in the paintings
  T.canvasN = canvasTex(1024, (ctx, s) => {
    const r = rng(29), n = 8, cell = s / n;
    const pts = [], tilt = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      pts.push([(i + 0.15 + r() * 0.7) * cell, (j + 0.15 + r() * 0.7) * cell]);
      const a = r() * Math.PI * 2, m = 0.12 + r() * 0.38;
      tilt.push([Math.cos(a) * m, Math.sin(a) * m]);
    }
    const img = ctx.createImageData(s, s), d = img.data;
    for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
      const ci = Math.floor(x / cell), cj = Math.floor(y / cell);
      let b1 = Infinity, b2 = Infinity, k1 = 0;
      for (let dj = -2; dj <= 2; dj++) for (let di = -1; di <= 1; di++) {
        const ii = (ci + di + n) % n, jj = (cj + dj + n) % n, k = jj * n + ii;
        const px = pts[k][0] + (ci + di - ii) * cell, py = pts[k][1] + (cj + dj - jj) * cell;
        const dd = (px - x) ** 2 + ((py - y) * 0.6) ** 2;
        if (dd < b1) { b2 = b1; b1 = dd; k1 = k; } else if (dd < b2) b2 = dd;
      }
      // a slight crease along each edge
      const e = Math.sqrt(b2) - Math.sqrt(b1), cr = e < 4 ? (1 - e / 4) * 0.25 : 0;
      let [tx, ty] = tilt[k1];
      tx += (r() - 0.5) * 0.04 + cr * 0.5; ty += (r() - 0.5) * 0.04;
      const l = Math.hypot(tx, ty, 1), o = (y * s + x) * 4;
      d[o] = Math.round((tx / l * 0.5 + 0.5) * 255); d[o + 1] = Math.round((ty / l * 0.5 + 0.5) * 255); d[o + 2] = Math.round((1 / l * 0.5 + 0.5) * 255); d[o + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }, { srgb: false });
  // loose hand knit (scarf, knit layer): columns of V-stitches, open gaps between them, uneven yarn
  T.knit = canvasTex(512, (ctx, s) => {
    const r = rng(37); fill(ctx, s, 0.3);
    const cols = 16, rows = 22, cw = s / cols, rh = s / rows;
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const x = (i + 0.5) * cw + (r() - 0.5) * cw * 0.12, y = (j + 0.5) * rh + (r() - 0.5) * rh * 0.12;
        for (const side of [-1, 1]) {
          const g = 0.7 + r() * 0.3 - (r() < 0.06 ? 0.3 : 0);
          const c = Math.round(255 * Math.min(1, g));
          ctx.fillStyle = `rgb(${c},${c},${c})`;
          wrapDraw(ctx, s, x, y, cw, (px, py) => {
            ctx.beginPath();
            ctx.ellipse(px + side * cw * 0.2, py, cw * 0.2, rh * 0.62, -side * 0.55, 0, Math.PI * 2);
            ctx.fill();
          });
        }
      }
    strokes(ctx, s, r, { count: 500, len: 14, width: 1.5, light: 1.0, dark: 0.4, alpha: 0.25 });
  });
  // plaid shirt (actual colours)
  T.plaid = canvasTex(512, (ctx, s) => {
    const r = rng(41);
    ctx.fillStyle = '#7A6E5E'; ctx.fillRect(0, 0, s, s);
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
    patches(ctx, s, r, { count: 490, size: 34, light: 1.05, dark: 0.48, alpha: 0.48 });
    strokes(ctx, s, r, { count: 700, len: 22, width: 12, light: 1.0, dark: 0.6, alpha: 0.2 });
    strokes(ctx, s, r, { count: 520, len: 21, width: 2, light: 1.0, dark: 1.0, alpha: 0.55 }); // light scratches
  });
  // hair: a strip of fine strands for the hair ribbons, u across (opaque in the middle, parting into single strands
  // toward both edges: alpha-tested, so a lock's edge breaks up into hairs), v along the hair. Near-white: the
  // colour is in the vertex colours.
  T.hair = canvasTex(512, (ctx, s) => {
    const r = rng(79);
    ctx.clearRect(0, 0, s, s);
    ctx.fillStyle = 'rgb(232,232,232)';
    ctx.fillRect(s * 0.28, 0, s * 0.44, s);
    for (let i = 0; i < 1400; i++) {
      const x = r() * s, e = Math.abs(x / s - 0.5) * 2;
      const keep = Math.pow(1 - Math.min(1, Math.max(0, (e - 0.4) / 0.6)), 0.8);
      if (r() > keep) continue;
      const g = Math.round(255 * (0.88 + 0.12 * e * r()));
      ctx.fillStyle = `rgb(${g},${g},${g})`;
      ctx.fillRect(x, 0, 0.8 + r() * 2.2, s);
    }
    // Uneven bands survive mip filtering where individual strands disappear.
    ctx.globalCompositeOperation = 'source-atop';
    for (let i = 0; i < 42; i++) {
      const x = r() * s;
      ctx.fillStyle = 'rgba(50,36,30,' + (0.14 + r() * 0.34) + ')';
      ctx.fillRect(x, 0, 3 + 16 * r(), s);
    }
    strokes(ctx, s, r, { count: 90, len: 150, width: 10, light: 1, dark: 0.32, alpha: 0.48, angle: Math.PI / 2, angleJitter: 0.05 });
    // single darker and lighter hairs
    strokes(ctx, s, r, { count: 2600, len: 220, width: 1.4, light: 1.0, dark: 0.55, alpha: 0.4, angle: Math.PI / 2, angleJitter: 0.02 });
    strokes(ctx, s, r, { count: 1200, len: 180, width: 1.0, light: 1.0, dark: 0.95, alpha: 0.35, angle: Math.PI / 2, angleJitter: 0.02 });
    // Thin the outer fibres in small groups. At a distance the mipmaps
    // retain a soft edge, while the core and the cap stay opaque.
    ctx.globalCompositeOperation = 'destination-in';
    const fringe = ctx.createLinearGradient(0, 0, s, 0);
    for (const [t, a] of [[0, 0.06], [0.08, 0.48], [0.18, 0.94], [0.24, 1]]) {
      fringe.addColorStop(t, 'rgba(255,255,255,' + a + ')');
      fringe.addColorStop(1 - t, 'rgba(255,255,255,' + a + ')');
    }
    ctx.fillStyle = fringe;
    ctx.fillRect(0, 0, s, s);
    ctx.globalCompositeOperation = 'source-over';
    for (let i = 0; i < 23; i++) {
      const u = r() * 0.14, x = s * (i % 2 ? u : 1 - u);
      ctx.fillStyle = 'rgba(228,220,209,0.8)';
      ctx.fillRect(x, 0, 1 + r() * 4, s);
    }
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
  // (ribbons, their edges cut out of the strand map; each ribbon has its own back faces, see src/hair.js)
  M.Hair = new THREE.MeshPhysicalMaterial({ name: 'Hair', map: T.hair, vertexColors: true, roughness: 0.9, metalness: 0, specularIntensity: 0.12, alphaTest: 0.5, alphaToCoverage: true });
  std('Eye', null, { roughness: 0.52 });
  std('Coat', T.canvas, { roughness: 0.88, side: THREE.DoubleSide, normalMap: T.canvasN, normalScale: new THREE.Vector2(0.44, 0.44) });
  std('Knit', T.knit, { roughness: 0.95, side: THREE.DoubleSide });
  std('Shirt', T.plaid, { roughness: 0.9, side: THREE.DoubleSide });
  std('Trousers', T.cloth, { roughness: 0.9, side: THREE.DoubleSide, normalMap: T.canvasN, normalScale: new THREE.Vector2(0.3, 0.3) });
  std('Leather', T.leather, { roughness: 0.7 });
  std('Brass', T.metal, { roughness: 0.42, metalness: 0.75 });
  return M;
}
