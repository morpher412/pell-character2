// Assembles Pell: builds every part, colours, weights, merges per material, binds to the skeleton.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { finalize, mirrorMesh } from './geo.js';
import { buildSkeleton, applyWeights, chainWeights, single } from './rig.js';
import { buildHair, capEdge } from './hair.js';
import { buildHead, buildEye, buildLids, lidColor, HEAD_COLORS, paintFaceTexture, faceUV, earMask, earLocal, BUST_CAM, HC, HS, HAIR_CC } from './head.js';
import { noise3 } from './sdf.js';
import { bakeBust, projectColors } from './bake.js';
import { buildHand } from './hands.js';
import { buildClothes } from './clothes.js';
import { makeTextures, makeMaterials } from './textures.js';

const swapSide = (b) => (b.startsWith('Left') ? 'Right' + b.slice(4) : b.startsWith('Right') ? 'Left' + b.slice(5) : b);
export const mirrorWeights = (fn) => (p) => fn([-p[0], p[1], p[2]]).map(([b, w]) => [swapSide(b), w]);

export const PAINTED = ['Face', 'Eye', 'Eyelids', 'Hair'];
const lin = (hex, k) => { const c = new THREE.Color(hex); return [c.r * k, c.g * k, c.b * k]; };
// the render lights (src/main.js, runtime/example.html): key, fill, warm bounce, hemisphere; head-local in the rest pose
const LIGHTS = {
  lights: [{ dir: [-1.8, 3.4, 2.6], c: lin('#ffc894', 5.0) }, { dir: [2, 1.2, 3], c: lin('#e4cebb', 0.75) }, { dir: [-0.5, 3, -3], c: lin('#9a7a5e', 2.0) }],
  hemi: { sky: lin('#aca297', 1.1), ground: lin('#ad8972', 1.1) },
};
const RIM_LIGHT = { dir: [1.6, 1.6, -3.4], c: lin('#4fd1c5', 0.3) };
// the light in the bust paintings (head-local): from the upper left, further to his right side than the render's key
const PAINT_LIGHT = (() => { const d = [-0.75, 0.55, 0.37], m = Math.hypot(...d); return d.map((v) => v / m); })();
// the painted face's far (viewer's right) edge in the 1254px neutral bust: [y, x] pairs
const FAR_EDGE = [[100, 832], [200, 845], [250, 830], [280, 816], [320, 818], [350, 805], [380, 795], [400, 782], [440, 760], [470, 740]];
// the painted skin of the face in the 1254px neutral bust (x, y), round from his right temple over the forehead
// below the painted hairline, down the far edge and back up his right cheek in front of the sideburn and ear:
// outside it the painting shows hair (or the ear) where the model has skin, so the procedural paint is used there
const SKIN = [[606, 205], [625, 196], [645, 190], [670, 167], [700, 147], [715, 125], [750, 119], [790, 135], [825, 162], [837, 195], [830, 250], [816, 280],
  [818, 320], [805, 350], [795, 380], [782, 400], [760, 440], [740, 470], [740, 560], [560, 560], [584, 400], [580, 330], [577, 295], [582, 260], [592, 228]];
// the skin outline drawn into a mask (grown by `grow` px, softened by `blur` px)
function skinCanvas(W, H, grow, blur) {
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  if (blur) g.filter = `blur(${blur}px)`;
  g.fillStyle = g.strokeStyle = '#fff';
  g.lineJoin = 'round';
  g.beginPath();
  const k = W / 1254;
  SKIN.forEach(([x, y], i) => (i ? g.lineTo(x * k, y * k) : g.moveTo(x * k, y * k)));
  g.closePath(); g.fill();
  if (grow) { g.lineWidth = grow * 2 * k; g.stroke(); }
  return g.getImageData(0, 0, W, H).data;
}
function skinMask(W, H, grow, blur) {
  const d = skinCanvas(W, H, grow, blur), m = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) m[i] = Math.min(1, Math.max(0, (d[i * 4] / 255 - 0.5) * 2.2 + 0.5));
  return (u, v) => m[Math.min(H - 1, Math.max(0, Math.floor(v))) * W + Math.min(W - 1, Math.max(0, Math.floor(u)))];
}
// the painting with its skin carried on outward past the outline (a normalised blur of the skin just inside it, so
// smooth skin colour, no smears): where the model's forehead and temples reach further than the painted skin (the
// painting shows hair there) they continue in the painting's own tone instead of meeting the paler procedural
// paint at an edge
function skinFill(paint) {
  const W = paint.width, H = paint.height, k = W / 1254;
  const mk = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return c; };
  const src = mk();
  src.getContext('2d').putImageData(paint, 0, 0);
  const path = (g, shrink) => {
    const cx = SKIN.reduce((a, p) => a + p[0], 0) / SKIN.length, cy = SKIN.reduce((a, p) => a + p[1], 0) / SKIN.length;
    g.beginPath();
    SKIN.forEach(([x, y], i) => {
      const l = Math.hypot(x - cx, y - cy) || 1, X = (x - ((x - cx) / l) * shrink) * k, Y = (y - ((y - cy) / l) * shrink) * k;
      i ? g.lineTo(X, Y) : g.moveTo(X, Y);
    });
    g.closePath();
  };
  const inner = mk(), gi = inner.getContext('2d');
  path(gi, 12); gi.clip(); gi.drawImage(src, 0, 0);
  const out = mk(), go = out.getContext('2d');
  for (const r of [40, 22, 10]) { go.filter = `blur(${r * k}px)`; go.drawImage(inner, 0, 0); }
  // the painting itself over it, faded out softly just inside the outline
  const sharp = mk(), gs = sharp.getContext('2d');
  gs.filter = `blur(${5 * k}px)`; gs.fillStyle = '#fff'; path(gs, 6); gs.fill();
  gs.filter = 'none'; gs.globalCompositeOperation = 'source-in'; gs.drawImage(src, 0, 0);
  go.filter = 'none';
  go.drawImage(sharp, 0, 0);
  const img = go.getImageData(0, 0, W, H);
  for (let i = 3; i < img.data.length; i += 4) img.data[i] = img.data[i] > 8 ? 255 : 0;
  return img;
}
const farEdge = (v) => {
  if (v <= FAR_EDGE[0][0]) return FAR_EDGE[0][1];
  for (let i = 1; i < FAR_EDGE.length; i++) if (v <= FAR_EDGE[i][0]) { const [y0, x0] = FAR_EDGE[i - 1], [y1, x1] = FAR_EDGE[i]; return x0 + ((x1 - x0) * (v - y0)) / (y1 - y0); }
  return FAR_EDGE[FAR_EDGE.length - 1][1];
};
// Pell's hair, shaded as one soft mass: each strand's normal mostly the mane's outward direction (not its own tube),
// bent a little toward the key so the whole mane catches its light as in the paintings (no black undersides). Its
// colours are as painted: the render lights' colour and shading divided out per channel (as for the face), and the
// paintings' light, from the upper left and further to his right side, put in. mass = 0 keeps the own normals (cap).
function relightHair(g, mass = 0.65) {
  const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const P = g.attributes.position.array, N = g.attributes.normal.array, C = g.attributes.color.array;
  // (with the teal rim light too: the paintings' far side is dark hair with only a thin teal edge)
  const LD = [...LIGHTS.lights, RIM_LIGHT].map((l) => { const m = Math.hypot(...l.dir); return { d: l.dir.map((v) => v / m), c: l.c }; });
  const irr = (n, ch) => LD.reduce((e, l) => e + l.c[ch] * Math.max(0, n[0] * l.d[0] + n[1] * l.d[1] + n[2] * l.d[2]), LIGHTS.hemi.ground[ch] + (LIGHTS.hemi.sky[ch] - LIGHTS.hemi.ground[ch]) * (0.5 + 0.5 * n[1]));
  const tgt = (n) => 0.36 + 3.2 * Math.max(0, n[0] * PAINT_LIGHT[0] + n[1] * PAINT_LIGHT[1] + n[2] * PAINT_LIGHT[2]);
  const up = [0, 1, 0], Eup = [0, 1, 2].map((ch) => irr(up, ch)), Tup = tgt(up), GAIN = [4.85, 5.55, 6.4];
  const KB = LD[0].d.map((v) => v * 0.45 * (mass > 0 ? 1 : 0));
  for (let i = 0; i < P.length; i += 3) {
    const l = toLocal([P[i], P[i + 1], P[i + 2]]);
    const o = [l[0] - HAIR_CC[0], l[1] - Math.min(l[1], HAIR_CC[1] + 0.02), l[2] - HAIR_CC[2]];
    const ol = Math.hypot(...o) || 1;
    const m0 = [N[i] * (1 - mass) + (o[0] / ol) * mass, N[i + 1] * (1 - mass) + (o[1] / ol) * mass, N[i + 2] * (1 - mass) + (o[2] / ol) * mass];
    const ml = Math.hypot(...m0) || 1, n = [m0[0] + KB[0], m0[1] + KB[1], m0[2] + KB[2]], nl = Math.hypot(...n) || 1;
    N[i] = n[0] / nl; N[i + 1] = n[1] / nl; N[i + 2] = n[2] / nl;
    // (the paintings' light and shade from the unbent mane direction)
    const t = Math.min(2.0, tgt(m0.map((x) => x / ml)) / Tup);
    // (the boost is limited in brightness only: the light's hue, warm key or teal rim, is always divided out)
    const E = [0, 1, 2].map((ch) => irr([N[i], N[i + 1], N[i + 2]], ch)), lum = E[0] + E[1] + E[2], f = Math.max(1, (0.25 * (Eup[0] + Eup[1] + Eup[2])) / Math.max(lum, 1e-4));
    // (where the paintings' light falls, the hair turns golden, not pale)
    const gold = sm(0.9, 1.7, t), warm = [1, 1 - 0.1 * gold, 1 - 0.3 * gold].map((x) => x * (mass > 0 ? 0.88 : 1));
    // Cool reflected light catches the tips on the far side of the part.
    // Modulate by the strand colour so the gaps between waves stay dark.
    const far = sm(0.02, 0.092, l[0]) * sm(-0.055, 0.046, l[1]) * sm(-0.11, -0.02, l[2]);
    const bounce = [0.32, 0.68, 1.03];
    // Pick out the high turns of the waves. The two glints follow the
    // crest across the part without washing out the brown in the valleys.
    const crest = sm(0.089, 0.117, Math.hypot(l[0], (l[1] - 0.034) * 0.97, (l[2] + 0.016) * 0.81));
    const edge = crest * sm(-0.09, -0.005, l[2]) * sm(-0.046, 0.026, l[1]) * mass;
    // Keep dark chestnut under the light on top. Leave the silver
    // temple and the outermost sunlit tips outside the crown mask.
    const crown = sm(0.047, 0.094, l[1]) * sm(-0.114, -0.078, l[0]) * sm(0.07, 0.021, l[0]);
    const amber = sm(-0.008, -0.092, l[0]) * edge * (1 - 0.82 * crown);
    const tips = sm(-0.094, -0.125, l[0]) * sm(-0.082, -0.018, l[2]) * sm(-0.027, 0.04, l[1]) * mass;
    const blue = sm(0.04, 0.093, l[0]) * edge;
    const glint = sm(0.006, 0.095, C[i]) * (0.65 + 0.35 * Math.sin(170 * l[1] + 80 * l[2]));
    for (let ch = 0; ch < 3; ch++) {
      const pigment = 1 - crown * [0.48, 0.57, 0.54][ch];
      const light = t * warm[ch] * pigment + far * bounce[ch] * mass;
      const reflection = amber * [0.29, 0.13, 0.041][ch] + tips * [0.9, 0.36, 0.062][ch] + blue * [0.012, 0.058, 0.091][ch];
      C[i + ch] = GAIN[ch] * (C[i + ch] * light + glint * reflection) / Math.max(E[ch] * f, 1e-3);
    }
  }
}
const toLocal = (p) => [(p[0] - HC[0]) / HS, (p[1] - HC[1]) / HS, (p[2] - HC[2]) / HS];
// the hair cap's edge takes on the colour of the face under it (from the baked face texture), fading over half a
// centimetre with a little irregularity, so skin and hair meet softly instead of along the cap's outline
function softenHairline(g, faceCanvas, scalp) {
  const W = faceCanvas.width, H = faceCanvas.height, px = faceCanvas.getContext('2d').getImageData(0, 0, W, H).data;
  const s2l = (x) => { x /= 255; return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
  const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const P = g.attributes.position.array, C = g.attributes.color.array;
  const MAP = 0.78; // the strand map's mean in the cap's band (linear)
  for (let i = 0; i < P.length; i += 3) {
    const l = toLocal([P[i], P[i + 1], P[i + 2]]);
    if (scalp && (l[2] < 0.042 || l[1] > 0.091 || l[1] < 0.036)) continue;
    const n = noise3(l[0] * 160, l[1] * 160, l[2] * 40);
    let t = Math.min(1, Math.max(0, sm(-0.014, -0.004, capEdge(l)) + 0.05 * n));
    // Only the first few millimetres of a strand pick up skin colour.
    // Curls passing in front of the brow retain their own pigment.
    if (scalp && t > 0) t *= 0.9 * sm(0.008, -0.001, scalp([P[i], P[i + 1], P[i + 2]]));
    if (t <= 0 || l[2] < -0.036) continue;
    const [u, v] = faceUV(l[0], l[1], l[2]);
    const x = Math.min(W - 1, Math.max(0, Math.round(u * W))), y = Math.min(H - 1, Math.max(0, Math.round((1 - v) * H))), k = (x + y * W) * 4;
    for (let ch = 0; ch < 3; ch++) C[i + ch] += (s2l(px[k + ch]) / MAP - C[i + ch]) * t;
  }
  g.attributes.color.needsUpdate = true;
}
export function buildPell({ withClothes = true, paint = null } = {}) {
  const T = makeTextures();
  const M = makeMaterials(T);
  M.Face = M.Skin.clone();
  M.Face.name = 'Face';
  M.Face.roughness = 0.78;
  M.Face.map = paintFaceTexture(THREE);
  const rig = buildSkeleton();
  let headGeo = null, capGeo = null;
  let skinTone = [1, 1, 1]; // procedural skin matched to the projected painting (set by the bake)
  const buckets = {};
  const stats = {};
  // part: { name, raw, mat, color|colorFn, weights, mirror?, opts }
  const addPart = (part) => {
    const geo = finalize(part.raw, { color: part.color, colorFn: part.colorFn, ...(part.opts || {}) });
    if (part.post) part.post(geo);
    applyWeights(geo, part.weights, rig.index);
    (buckets[part.mat] ||= []).push(geo);
    const triCount = (g) => (g.index ? g.index.count : g.attributes.position.count) / 3;
    stats[part.name] = triCount(geo);
    if (part.mirror) {
      const o = { ...(part.opts || {}) };
      if (o.sdf) { const f = o.sdf; o.sdf = (q) => f([-q[0], q[1], q[2]]); }
      const cf = part.colorFn && ((q, n) => part.colorFn([-q[0], q[1], q[2]], n));
      const g2 = finalize(mirrorMesh(part.raw), { color: part.color, colorFn: cf, ...o });
      applyWeights(g2, mirrorWeights(part.weights), rig.index);
      buckets[part.mat].push(g2);
      stats[part.name] *= 2;
    }
  };

  // ---- head & neck ----
  const head = buildHead();
  addPart({ name: 'head', raw: head.raw, mat: 'Face', colorFn: head.color, weights: chainWeights(['Neck', 'Head'], { blend: 0.03 }),
    post: (geo) => {
      headGeo = geo;
      // soft normals: half the head's overall form, half its own surface. The painting carries the face's light and
      // shade; under the brows and the nose the own normals face down so far that the de-lit colour there would have
      // to be brighter than white (clipped: dark slabs under the brows)
      {
        const P = geo.attributes.position.array, N = geo.attributes.normal.array;
        for (let i = 0; i < P.length; i += 3) {
          const l = toLocal([P[i], P[i + 1], P[i + 2]]);
          const k = 0.53;
          const r = [l[0] / 0.075, Math.max(-0.032, l[1]) / 0.1, (l[2] + 0.02) / 0.09], rl = Math.hypot(...r) || 1;
          const n = [N[i] * (1 - k) + (r[0] / rl) * k, N[i + 1] * (1 - k) + (r[1] / rl) * k, N[i + 2] * (1 - k) + (r[2] / rl) * k], nl = Math.hypot(...n) || 1;
          N[i] = n[0] / nl; N[i + 1] = n[1] / nl; N[i + 2] = n[2] / nl;
        }
        geo.attributes.normal.needsUpdate = true;
      }
      // the approved neutral bust painting, projected from its own viewpoint, is the face's colour
      if (!paint) return;
      const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
      const skin = skinMask(paint.width, paint.height, 34, 12), core = skinMask(paint.width, paint.height, 0, 6);
      skinTone = bakeBust(geo, M.Face.map.image, skinFill(paint), BUST_CAM, {
        toLocal,
        ...LIGHTS,
        gain: [1.5, 1.72, 1.98],
        // the far side of the face as painted ends at his hair: keep the painted hair off the far cheek
        paintMask: (u, v) => sm(farEdge(v) + 30, farEdge(v) - 12, u) * skin(u, v),
        fillW: (u, v) => 1 - core(u, v),
        mask: (l) => sm(-0.122, -0.104, l[1]) * sm(-0.1, -0.08, l[1] + 0.25 * Math.min(0, l[2] - 0.05)) * (1 - earMask(l)),
        // Bake the far cheek and ear tones into the map so packed vertex
        // colours remain in range. The ear has its own local projection.
        tint: (l) => {
          const coverage = earMask(l);
          const side = sm(0.028, 0.067, l[0]) * sm(0.055, 0.017, l[1]) * sm(-0.11, -0.058, l[1]);
          // Carry the cheek tone down to the corner of the jaw, fading
          // out before the beard, ear and underside of the chin.
          const jaw = sm(0.022, 0.052, l[0]) * sm(-0.104, -0.078, l[1]) * sm(-0.014, -0.059, l[1])
            * sm(-0.012, 0.022, l[2]) * (1 - coverage);
          const lift = side * (1 + coverage * 0.86) + 0.66 * jaw;
          const tone = [1 + 0.56 * lift, 1 + 0.68 * lift, 1 + 0.75 * lift];
          if (!coverage) return tone;
          const [u, v] = earLocal(l);
          const x = Math.round((541 + 1380 * u - 230 * v) * paint.width / 1254);
          const y = Math.round((275 - 1220 * v) * paint.width / 1254);
          const value = paint.data[(y * paint.width + x) * 4] / 163;
          const k = 1 + coverage * (Math.max(0.32, Math.min(1.42, value * value)) - 1);
          return tone.map((c) => c * k);
        },
      }).ratio;
      M.Face.map.needsUpdate = true;
    },
    opts: { jitter: 0.04, facetSize: 0.012, sdf: head.sdf, uvFn: head.uvFn, indexed: true } });
  const hair = buildHair();
  addPart({ name: 'hairCap', raw: hair.cap, mat: 'Hair', weights: single('Head'), post: (g) => { relightHair(g, 0); if (paint) softenHairline(g, M.Face.map.image); capGeo = g; }, opts: { jitter: 0.05, facetSize: 0.01, indexed: true } });
  addPart({
    name: 'hair', raw: hair.locks, mat: 'Hair', weights: single('Head'),
    post: (g) => {
      relightHair(g, 0.85);
      // where the bust shows it, the painting's own hair colour (golden lit locks, the grey streak) over that
      if (!paint) return hair.simplify(g);
      const skin = skinMask(paint.width, paint.height, 10, 6);
      projectColors([g], [headGeo, capGeo, g], paint, BUST_CAM, { toLocal, pw: [hair.locks.projW], ...LIGHTS, delight: 1, floor: 0.12, gain: [1.5, 1.72, 1.98], strength: 0.53, rad: 2,
        // (the painted hair ends at his jaw: below it the bust shows the coat and hood; and never the painted skin,
        // which the locks' roots at the hairline would take on)
        paintMask: (u, v) => (1 - Math.min(1, Math.max(0, (v - 365) / 30))) * (1 - skin(u, v)) });
      softenHairline(g, M.Face.map.image, head.sdf);
      hair.simplify(g);
    },
    opts: { jitter: 0.05, hueJitter: 0, facetSize: 0.012, indexed: true },
  });
  for (const s of [1, -1]) {
    const eye = buildEye(s);
    addPart({ name: 'eye' + s, raw: eye.raw, mat: 'Eye', colorFn: eye.color, weights: single(s > 0 ? 'LeftEye' : 'RightEye'), opts: { jitter: 0.0, indexed: true } });
  }
  // ---- hands ----
  const hand = buildHand();
  addPart({ name: 'hands', raw: hand.raw, mat: 'Skin', colorFn: hand.color, weights: hand.weights, mirror: true, opts: { jitter: 0.1, facetSize: 0.012, uvFn: hand.uv, sdf: hand.sdf, indexed: true } });

  // ---- clothes & gear ----
  if (withClothes) for (const p of buildClothes()) addPart(p);

  addPart({ name: 'nails', raw: hand.nails, mat: 'Skin', colorFn: hand.nailColor, weights: hand.weights, mirror: true, opts: { jitter: 0.04, uvScale: 6, indexed: true } });

  // ---- merge per material ----
  const group = new THREE.Group();
  group.name = 'Pell';
  group.add(rig.root);
  const meshes = {};
  for (const [mat, list] of Object.entries(buckets)) {
    const geo = mergeGeometries(list, false);
    const mesh = new THREE.SkinnedMesh(geo, M[mat]);
    mesh.name = 'Pell_' + mat;
    mesh.castShadow = true;
    // the projected painting already carries the face's own shadows (nose, brow): no second, harder set
    mesh.receiveShadow = !PAINTED.includes(mat);
    mesh.frustumCulled = false;
    group.add(mesh);
    mesh.bind(rig.skeleton, new THREE.Matrix4());
    meshes[mat] = mesh;
  }

  // ---- eyelids with a blink/half-close morph ----
  const lidOpen = [], lidClosed = [];
  for (const s of [1, -1]) {
    const o = buildLids(s, false); // open (tucked under the skin)
    const c = buildLids(s, true); // closed
    const lc = lidColor(o.center, o.r);
    const col = (p) => lc(p).map((v, i) => v * skinTone[i]);
    for (const [k, src] of [['up', o], ['lo', o]]) {
      const g = finalize(src[k], { colorFn: col, jitter: 0.0, indexed: true });
      const g2 = finalize(c[k], { colorFn: col, jitter: 0.0, indexed: true });
      const w = single('Head');
      applyWeights(g, w, rig.index);
      lidOpen.push(g); lidClosed.push(g2);
    }
  }
  const lidGeo = mergeGeometries(lidOpen, false);
  const lidClosedGeo = mergeGeometries(lidClosed, false);
  lidGeo.morphAttributes.position = [lidClosedGeo.attributes.position];
  lidGeo.morphAttributes.normal = [lidClosedGeo.attributes.normal];
  const lidMat = M.Skin.clone();
  lidMat.name = 'Eyelids';
  lidMat.side = THREE.DoubleSide;
  lidMat.map = null;
  const lids = new THREE.SkinnedMesh(lidGeo, lidMat);
  lids.name = 'Pell_Eyelids';
  lids.morphTargetDictionary = { EyesClosed: 0 };
  lids.morphTargetInfluences = [0];
  lids.frustumCulled = false;
  lids.castShadow = true;
  group.add(lids);
  lids.bind(rig.skeleton, new THREE.Matrix4());
  meshes.Eyelids = lids;

  let tris = 0;
  group.traverse((o) => { if (o.isMesh) tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; });
  return { group, rig, meshes, materials: M, stats, tris };
}
