// Clothing & gear. Facing +Z; Pell's left = +X. Parts return { name, raw, mat, colorFn|color, weights, mirror?, opts }.
import * as THREE from 'three';
import { grid, sdfMesh, srgb, mix, orient } from './geo.js';
import { roundCone, roundBox, ellipsoid, union, smin, smax, smoothstep, clamp, lerp, fbm, noise3 } from './sdf.js';
import { J, ARM_DIR, chainWeights, blendWeights } from './rig.js';

const C = {
  coat: srgb('#303D35'), coatHi: srgb('#525640'), coatLo: srgb('#1E2925'), grime: srgb('#232720'), wear: srgb('#3A342D'),
  scarf: srgb('#76513A'), scarfDark: srgb('#523625'), knit: srgb('#4A3A2E'),
  trousers: srgb('#3D342D'), trousersHi: srgb('#5C5044'), boot: srgb('#2E2620'), scuff: srgb('#5E5448'), sole: srgb('#1E1814'),
  lace: srgb('#5E4632'), satchel: srgb('#4E3E30'), strap: srgb('#5A3F28'), brass: srgb('#B08A3A'), button: srgb('#241A14'),
};

// ---------------- generic helpers ----------------
const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
// rings sorted by y; Catmull-Rom interpolation of every numeric field (smooth through each ring)
const lerpRing = (rings, y) => {
  if (y <= rings[0].y) return rings[0];
  const n = rings.length;
  if (y >= rings[n - 1].y) return rings[n - 1];
  let i = 0;
  while (y > rings[i + 1].y) i++;
  const p0 = rings[Math.max(0, i - 1)], p1 = rings[i], p2 = rings[i + 1], p3 = rings[Math.min(n - 1, i + 2)];
  const t = (y - p1.y) / (p2.y - p1.y);
  const o = {};
  for (const k of Object.keys(p1)) {
    // non-uniform spacing: scale tangents by segment length
    const m1 = ((p2[k] - p0[k]) / (p2.y - p0.y || 1)) * (p2.y - p1.y);
    const m2 = ((p3[k] - p1[k]) / (p3.y - p1.y || 1)) * (p2.y - p1.y);
    const t2 = t * t, t3 = t2 * t;
    o[k] = (2 * t3 - 3 * t2 + 1) * p1[k] + (t3 - 2 * t2 + t) * m1 + (-2 * t3 + 3 * t2) * p2[k] + (t3 - t2) * m2;
  }
  o.y = y;
  return o;
};
// superellipse point; theta from +Z (front) toward +X
const se = (a, b, th, e = 2.4) => {
  const s = Math.sin(th), c = Math.cos(th);
  return [a * Math.sign(s) * Math.abs(s) ** (2 / e), b * Math.sign(c) * Math.abs(c) ** (2 / e)];
};

// oriented grid; orientation is resolved BEFORE adding thickness so the shell grows inward
function ogrid(nu, nv, fn, opts, inside) {
  const g = grid(nu, nv, fn, { ...opts, thickness: 0 });
  const flipped = orient(g, inside);
  if (!opts.thickness) return g;
  return grid(nu, nv, flipped ? (u, v) => fn(1 - u, v) : fn, opts);
}
const axisInside = (p) => [0, p[1], 0.0];

function curveFrame(points) {
  const curve = new THREE.CatmullRomCurve3(points.map(v3), false, 'centripetal');
  return (t) => {
    const p = curve.getPointAt(t), T = curve.getTangentAt(t);
    const ref = Math.abs(T.z) > 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
    const N = ref.sub(T.clone().multiplyScalar(ref.dot(T))).normalize(); // "front"
    const S = new THREE.Vector3().crossVectors(N, T).normalize(); // "side"
    return { p, T, N, S };
  };
}
// tube along a smooth curve. radius(v, th) -> [rSide, rFront]
function tube(points, nu, nv, radius, opts = {}) {
  const fr = curveFrame(points);
  const frames = [];
  for (let j = 0; j <= nv; j++) frames.push(fr(j / nv));
  const at = (v, th, extra = 0) => {
    const f = frames[Math.round(v * nv)];
    const [rs, rf] = radius(v, th);
    const a = Math.cos(th) * (rf + extra), b = Math.sin(th) * (rs + extra);
    return [f.p.x + f.N.x * a + f.S.x * b, f.p.y + f.N.y * a + f.S.y * b, f.p.z + f.N.z * a + f.S.z * b];
  };
  const inside = (p) => {
    let best = frames[0].p, bd = Infinity;
    for (const f of frames) { const d = f.p.distanceToSquared(v3(p)); if (d < bd) { bd = d; best = f.p; } }
    return [best.x, best.y, best.z];
  };
  return { raw: ogrid(nu, nv, (u, v) => at(v, u * Math.PI * 2), { closedU: true, ...opts }, inside), at, frames, inside };
}

// ---------------- weights ----------------
const torsoChain = chainWeights(['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck'], { end: 'Head', blend: 0.06 });
const neckChain = chainWeights(['Spine2', 'Neck'], { end: 'Head', blend: 0.04 });
const armChain = chainWeights(['LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand'], { blend: 0.05 });
const legChain = chainWeights(['LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase'], { blend: 0.05, end: 'LeftToe_End' });
const toRight = (fn) => (p) => fn([-p[0], p[1], p[2]]).map(([b, w]) => [b.replace('Left', 'Right'), w]);
const armR = toRight(armChain);
const shoulderBlend = (p) => smoothstep(0.155, 0.225, Math.abs(p[0])) * smoothstep(1.28, 1.4, p[1]) * 0.85;
// rigid attachment: every vertex takes the weights found at one point (for small hard pieces)
const rigidAt = (c, fn) => { const w = fn([c[0], c[1], c[2]]); return () => w; };
const torsoW = (p) => blendWeights(torsoChain, p[0] > 0 ? armChain : armR, shoulderBlend)(p);
const legR = toRight(legChain);
const legW = (p) => (p[0] > 0 ? legChain(p) : legR(p));
// coat skirt: hips + partial thigh follow (less at the back)
const skirtW = (p) => {
  const t = smoothstep(0.95, 0.55, p[1]) * (p[2] > 0 ? 0.6 : 0.3);
  const side = smoothstep(-0.05, 0.05, p[0]);
  return [...torsoW(p).map(([b, w]) => [b, w * (1 - t)]), ['LeftUpLeg', t * side], ['RightUpLeg', t * (1 - side)]];
};

// ---------------- trousers ----------------
function trousers() {
  const parts = [];
  const hip = J.LeftUpLeg, knee = J.LeftLeg, ankle = J.LeftFoot;
  const pts = [[hip[0] - 0.005, 1.0, hip[2] + 0.005], [hip[0], hip[1] - 0.15, hip[2] + 0.01], [knee[0], knee[1], knee[2] + 0.005], [ankle[0], 0.28, ankle[2] + 0.02], [ankle[0], 0.165, ankle[2] + 0.025]];
  const prof = (v) => (v < 0.45 ? lerp(0.098, 0.082, v / 0.45) : v < 0.6 ? lerp(0.082, 0.074, (v - 0.45) / 0.15) : lerp(0.074, 0.07, (v - 0.6) / 0.4));
  // worn, baggy cloth: drag folds down the thigh, creases behind and over the knee, stacked folds above the boot
  const bunch = (v, th) => {
    const kn = Math.exp(-(((v - 0.53) / 0.07) ** 2));
    const stack = smoothstep(0.69, 0.93, v);
    const drag = smoothstep(0.05, 0.25, v) * smoothstep(0.55, 0.4, v);
    const ridge = (x) => { const s = Math.sin(x); return s > 0 ? s ** 0.7 : -((-s) ** 1.5) * 0.7; };
    return 0.016 * kn * ridge(th * 3 + v * 60) + 0.013 * stack * ridge(v * 82 + 2.4 * Math.sin(th * 2 + v * 17)) + 0.007 * drag * ridge(th * 2 + v * 9 + 0.6)
      + 0.005 * fbm(th * 2, v * 12, 0.5, 2);
  };
  const leg = tube(pts, 28, 64, (v, th) => { const r = prof(v) + bunch(v, th); return [r * 1.02, r * 0.96]; });
  const colorFn = (p, n) => {
    const v = clamp((1.0 - p[1]) / 0.88, 0, 1);
    // (fold crests rubbed lighter, troughs darker)
    const f = bunch(v, Math.atan2(p[0] - (p[0] > 0 ? hip[0] : -hip[0]), p[2])) / 0.01;
    let c = mix(C.trousers, f > 0 ? C.trousersHi : srgb('#2E221B'), clamp(Math.abs(f) * 0.35, 0, 0.45));
    c = mix(c, C.trousersHi, clamp(n[1], 0, 1) * 0.35);
    return mix(c, srgb('#5A4A3E'), smoothstep(0.75, 1.0, v) * 0.35); // dust low on the legs
  };
  const legBlend = (p) => blendWeights(torsoChain, legW, (q) => smoothstep(1.0, 0.86, q[1]))(p);
  parts.push({ name: 'trouserLeg', raw: leg.raw, mat: 'Trousers', colorFn, weights: legBlend, mirror: true, opts: { jitter: 0.16, uvScale: 3.5, crumple: [0.007, 20, [1, 0.45, 1]] } });
  // cargo pocket + flap on the outer thigh: offset patches of the leg surface
  const patch = (t0, t1, th0, th1, out, name) => {
    const g = ogrid(6, 6, (u, v) => leg.at(lerp(t0, t1, v), lerp(th0, th1, u), out), { thickness: 0.006 }, leg.inside);
    parts.push({ name, raw: g, mat: 'Trousers', color: mix(C.trousers, C.trousersHi, 0.25), weights: legW, mirror: true, opts: { jitter: 0.12, uvScale: 3.5 } });
  };
  patch(0.34, 0.5, 1.05, 2.05, 0.007, 'cargoPocket');
  patch(0.32, 0.37, 1.0, 2.1, 0.015, 'cargoFlap');
  const rings = [{ y: 0.84, a: 0.17, b: 0.115 }, { y: 0.93, a: 0.178, b: 0.125 }, { y: 1.05, a: 0.158, b: 0.112 }];
  const seat = ogrid(36, 8, (u, v) => {
    const y = lerp(0.84, 1.05, v);
    const r = lerpRing(rings, y);
    const [x, z] = se(r.a, r.b, u * Math.PI * 2, 2.3);
    return [x, y, z + 0.004];
  }, { closedU: true, capV0: true }, axisInside);
  parts.push({ name: 'seat', raw: seat, mat: 'Trousers', color: C.trousers, weights: (p) => blendWeights(torsoChain, legW, (q) => smoothstep(0.97, 0.86, q[1]) * 0.6)(p), opts: { jitter: 0.1, uvScale: 3.5 } });
  return parts;
}

// ---------------- boots ----------------
function boots() {
  const cx = 0.106;
  // (lace-up hiking boots, the shaft above the ankle)
  const shaft = roundCone([cx, 0.05, -0.045], [cx, 0.2, -0.028], 0.054, 0.05);
  const heel = ellipsoid([cx, 0.07, -0.05], [0.05, 0.05, 0.055]);
  const vamp = roundCone([cx, 0.075, -0.01], [cx + 0.004, 0.06, 0.13], 0.048, 0.042);
  const toe = ellipsoid([cx + 0.005, 0.058, 0.155], [0.049, 0.036, 0.06]);
  const tongue = roundCone([cx, 0.1, 0.035], [cx, 0.205, 0.0], 0.03, 0.026);
  const upperRaw = union(0.028, shaft, heel, vamp, toe, tongue);
  const SOLE_TOP = 0.036;
  const footprint = roundCone([cx, 0.018, -0.06], [cx + 0.006, 0.018, 0.165], 0.052, 0.058);
  const soleSlab = (p) => {
    let d = smax(footprint(p), Math.abs(p[1] - 0.019) - 0.019, 0.006);
    if (p[1] < 0.02) d += 0.004 * (Math.sin(p[2] * 260) * 0.5 + 0.5); // lugs
    return d;
  };
  const upper = (p) => smax(upperRaw(p), -(p[1] - SOLE_TOP + 0.004), 0.004);
  const lacePts = [];
  for (let i = 0; i < 7; i++) {
    const y = 0.105 + i * 0.014, z = 0.06 - Math.min(i, 4) * 0.014 + Math.max(0, i - 4) * 0.002;
    lacePts.push(roundCone([cx - 0.022, y, z - 0.004], [cx + 0.022, y + 0.01, z - 0.012], 0.0028, 0.0028));
    lacePts.push(roundCone([cx + 0.022, y, z - 0.004], [cx - 0.022, y + 0.01, z - 0.012], 0.0028, 0.0028));
  }
  const wrap = (p) => Math.hypot(Math.hypot(p[0] - cx, (p[2] + 0.026) * 1.04) - 0.053, p[1] - 0.196) - 0.0038;
  const laces = union(0.0, ...lacePts, wrap);
  const f = (p) => Math.min(smin(upper(p), soleSlab(p), 0.004), laces(p));
  const raw = sdfMesh(f, [cx - 0.075, -0.005, -0.13], [cx + 0.08, 0.24, 0.24], 0.0045, { targetTris: 4000, maxError: 0.003 });
  const colorFn = (p) => {
    if (laces(p) < 0.0015) return C.lace;
    if (p[1] < SOLE_TOP - 0.002) return mix(C.sole, srgb('#3A2E24'), smoothstep(0.03, 0.036, p[1]) * 0.6);
    let c = mix(C.boot, srgb('#2A1E17'), smoothstep(0, 0.5, fbm(p[0] * 60, p[1] * 60, p[2] * 60, 3)) * 0.6);
    // creased leather over the ankle, dust on the toe cap and welt
    c = mix(c, srgb('#1E1510'), smoothstep(0.4, 0.95, Math.sin(p[1] * 520 + 2 * Math.sin(p[0] * 90))) * smoothstep(0.09, 0.11, p[1]) * smoothstep(0.17, 0.14, p[1]) * 0.5);
    c = mix(c, srgb('#6E6050'), smoothstep(0.02, 0.06, p[2] - 0.08) * smoothstep(0.09, 0.04, p[1]) * 0.35);
    const sc = smoothstep(0.12, 0.2, p[2]) * smoothstep(0.03, 0.08, p[1]) + smoothstep(-0.06, -0.1, p[2]) * 0.6; // scuffed toes/heels
    return mix(c, C.scuff, clamp(sc * (0.5 + 0.5 * noise3(p[0] * 150, p[1] * 150, p[2] * 150)), 0, 0.85));
  };
  const weights = (p) => {
    if (p[2] > 0.05 && p[1] < 0.09) { const t = smoothstep(0.05, 0.11, p[2]); return [['LeftToeBase', t], ['LeftFoot', 1 - t]]; }
    const t = smoothstep(0.13, 0.2, p[1]) * 0.6;
    return [['LeftFoot', 1 - t], ['LeftLeg', t]];
  };
  return [{ name: 'boot', raw, mat: 'Leather', colorFn, weights, mirror: true, opts: { sdf: f, facet: 0.35, jitter: 0.12, uvScale: 6, crumple: [0.0018, 80, [1, 0.4, 1]] } }];
}

// ---------------- shirt & knit layer ----------------
function shirtAndKnit() {
  const parts = [];
  const shirtRings = [{ y: 0.86, a: 0.178, b: 0.13 }, { y: 0.98, a: 0.168, b: 0.122 }, { y: 1.12, a: 0.155, b: 0.112 }, { y: 1.3, a: 0.165, b: 0.118 }, { y: 1.42, a: 0.15, b: 0.1 }];
  const shirt = ogrid(40, 22, (u, v) => {
    const th = u * Math.PI * 2;
    let y = lerp(0.86, 1.42, v);
    if (v === 0) y += 0.03 * Math.abs(Math.sin(th)) ** 3 - 0.01 * Math.cos(th); // loose uneven tails
    const r = lerpRing(shirtRings, y);
    const [x, z] = se(r.a, r.b, th, 2.2);
    const w = 0.005 * Math.sin(th * 7 + y * 20) * smoothstep(1.0, 0.86, y);
    const tuck = smoothstep(1.0, 0.89, y) * smoothstep(0.6, 1, Math.cos(th));
    return [x * (1 + w * 4), y + 0.017 * tuck * Math.sin(th * 4), z + 0.004 + w + tuck * (0.031 + 0.005 * Math.cos(th * 13))];
  }, { closedU: true }, axisInside);
  parts.push({ name: 'shirt', raw: shirt, mat: 'Shirt', color: [0.42, 0.4, 0.39], weights: (p) => blendWeights(torsoChain, legW, (q) => smoothstep(0.96, 0.84, q[1]) * 0.3)(p), opts: { jitter: 0.08, uvScale: 5 } });
  // a longer, worn linen undershirt below it: its hem ragged and uneven, in layers over the trousers' waist
  const under = ogrid(44, 6, (u, v) => {
    const th = u * Math.PI * 2;
    let y = lerp(0.793, 0.899, v);
    if (v === 0) y += 0.022 * Math.abs(Math.sin(th * 2.5 + 0.7)) + 0.012 * fbm(th * 3, 1.3, 0.2, 2) + 0.01 * (Math.sin(th * 11) > 0.6 ? 1 : 0) + 0.012 * smoothstep(0.5, 1, Math.cos(th));
    const r = lerpRing(shirtRings, Math.max(0.86, y));
    const [x, z] = se(r.a * 1.035, r.b * 1.04, th, 2.2);
    const drape = smoothstep(0.45, 1, Math.cos(th));
    return [x, y + drape * 0.017 * Math.sin(th * 5 + 1), z + 0.004 + drape * (0.011 - 0.017 * v + 0.003 * Math.sin(th * 11 + y * 30))];
  }, { closedU: true, thickness: 0.003 }, axisInside);
  parts.push({ name: 'undershirt', raw: under, mat: 'Trousers', colorFn: (p, n) => mix(srgb('#544A40'), srgb('#776A5A'), clamp(n[1], 0, 1) * 0.5 + 0.25 * smoothstep(0.88, 0.84, p[1])), weights: (p) => blendWeights(torsoChain, legW, (q) => smoothstep(0.96, 0.84, q[1]) * 0.3)(p), opts: { jitter: 0.12, uvScale: 5 } });
  const collar = ogrid(28, 3, (u, v) => {
    const th = (u * 2 - 1) * Math.PI * 0.92 + Math.PI; // open at the front
    const r = 0.068 + v * 0.008;
    return [Math.sin(th) * r * 1.05, lerp(1.44, 1.515, v) - 0.051 * v * smoothstep(0.4, 1, Math.cos(th)), -0.02 + Math.cos(th) * r];
  }, { thickness: 0.004 }, () => [0, 1.48, -0.02]);
  parts.push({ name: 'shirtCollar', raw: collar, mat: 'Shirt', color: [0.95, 0.95, 0.95], weights: neckChain, opts: { jitter: 0.05, uvScale: 5 } });

  const knitRings = [{ y: 0.95, a: 0.18, b: 0.132 }, { y: 1.1, a: 0.166, b: 0.124 }, { y: 1.3, a: 0.175, b: 0.128 }, { y: 1.42, a: 0.165, b: 0.112 }, { y: 1.47, a: 0.1, b: 0.085 }, { y: 1.5, a: 0.075, b: 0.07 }];
  const knit = ogrid(48, 26, (u, v) => {
    const th = u * Math.PI * 2;
    // (a hand-knit waistcoat: its hem lumpy and uneven, sagging at the front)
    const y = lerp(0.95, 1.5, v) + (v === 0 ? 0.012 * Math.sin(th * 3) + 0.01 * fbm(th * 4, 0.7, 2.1, 2) - 0.015 * smoothstep(0.3, 1, Math.cos(th)) : 0);
    const r = lerpRing(knitRings, y);
    const [x, z] = se(r.a, r.b, th, 2.3);
    const l = 0.006 * fbm(th * 3, y * 18, 2.0, 2) + 0.002 * Math.sin(th * 46); // lumpy, hand-made
    const k = 1 + l / Math.max(0.05, Math.hypot(x, z));
    return [x * k, y - 0.066 * smoothstep(1.41, 1.5, y) * smoothstep(0.5, 1, Math.cos(th)), (z + 0.002) * k];
  }, { closedU: true, thickness: 0.006 }, axisInside);
  parts.push({ name: 'knit', raw: knit, mat: 'Knit', colorFn: (p, n) => mix(C.knit, srgb('#3A2C22'), smoothstep(0.3, -0.5, n[1]) * 0.4), weights: torsoW, opts: { jitter: 0.1, uvScale: 9 } });

  const w0 = J.LeftHand;
  const cuffPts = [[w0[0] - ARM_DIR[0] * 0.075, w0[1] - ARM_DIR[1] * 0.075, w0[2]], [w0[0] - ARM_DIR[0] * 0.006, w0[1] - ARM_DIR[1] * 0.006, w0[2]]];
  const cuff = tube(cuffPts, 18, 3, () => [0.034, 0.03]);
  parts.push({ name: 'shirtCuff', raw: cuff.raw, mat: 'Shirt', color: [0.9, 0.9, 0.9], weights: armChain, mirror: true, opts: { jitter: 0.05, uvScale: 5 } });
  return parts;
}

// ---------------- coat ----------------
export const COAT_RINGS = [
  // a heavy coat hanging loose from the shoulders: no waist, it falls straight and flares to the hem
  { y: 0.43, a: 0.29, b: 0.225, cz: -0.005, th0: 0.62 },
  { y: 0.62, a: 0.266, b: 0.208, cz: -0.002, th0: 0.57 },
  { y: 0.8, a: 0.246, b: 0.193, cz: 0.0, th0: 0.235 },
  { y: 0.97, a: 0.232, b: 0.18, cz: 0.0, th0: 0.34 },
  { y: 1.12, a: 0.224, b: 0.172, cz: 0.0, th0: 0.48 },
  { y: 1.28, a: 0.222, b: 0.166, cz: 0.0, th0: 0.48 },
  { y: 1.4, a: 0.226, b: 0.156, cz: -0.005, th0: 0.52 },
  { y: 1.47, a: 0.178, b: 0.127, cz: -0.01, th0: 0.72 },
  { y: 1.53, a: 0.095, b: 0.092, cz: -0.02, th0: 1.25 },
];
const COAT_Y0 = 0.43, COAT_Y1 = 1.53;
// long folds hanging from the chest and shoulder blades, deeper toward the hem, meandering a little; a sharp-crested
// profile (broad troughs, narrow ridges) so the heavy canvas reads as folded cloth, never as a body under it
const folds = (th, y) => {
  const A = 0.006 + smoothstep(1.3, 0.45, y) * 0.014;
  const ridge = (x) => { const s = Math.sin(x); return s > 0 ? s ** 0.7 : -((-s) ** 1.6) * 0.7; };
  const m = 0.5 * fbm(th * 1.5, y * 2.2, 3.3, 2);
  return A * (0.55 * ridge(th * 6 + 1.0 + m + y * 0.8) + 0.35 * ridge(th * 11 + 2.3 + y * 3 + m) + 0.25 * fbm(th * 3, y * 6, 1.7, 2)) + 0.004 * fbm(th * 5, y * 14, 4.1, 2);
};
export function coatPoint(th, y, extra = 0) {
  const r = lerpRing(COAT_RINGS, y);
  const [x, z] = se(r.a, r.b, th, 2.4);
  const k = 1 + (folds(th, y) + extra) / (Math.hypot(x, z) || 1);
  return [x * k, y, r.cz + z * k];
}
const coatTh0 = (y) => lerpRing(COAT_RINGS, y).th0;
// The rolled edge runs inboard of the coat opening. The free corner
// stands clear of the sleeve even with the arm folded into a pocket.
const lapelCut = [
  { y: 1.16, inner: 0.113, outer: 0.126, z: 0.166 },
  { y: 1.27, inner: 0.087, outer: 0.151, z: 0.181 },
  { y: 1.39, inner: 0.071, outer: 0.202, z: 0.178 },
  { y: 1.425, inner: 0.072, outer: 0.217, z: 0.169 },
  { y: 1.46, inner: 0.078, outer: 0.161, z: 0.136 },
  { y: 1.53, inner: 0.095, outer: 0.12, z: 0.056 },
];
function lapelPoint(side, u, y) {
  const { inner, outer, z } = lerpRing(lapelCut, y);
  const lift = smoothstep(1.16, 1.3, y);
  return [side * lerp(inner, outer, u), y, z + lift * (0.011 * Math.sin(Math.PI * u) - 0.022 * u)];
}

// worn waxed canvas: dark muted olive, ridges rubbed lighter, brown wear in broad patches, grime at the hem
const coatColor = (p, n) => {
  if (n[0] * p[0] + n[2] * p[2] < 0) return mix(C.coatLo, srgb('#33301F'), 0.3); // lining side
  const f = folds(Math.atan2(p[0], p[2]), p[1]) / 0.014;
  let c = mix(C.coat, f > 0 ? C.coatHi : C.coatLo, clamp(Math.abs(f) * 0.45, 0, 0.55));
  c = mix(c, C.coatHi, smoothstep(0.34, 0.91, n[1]) * 0.32);
  const w = smoothstep(0.0, 0.6, fbm(p[0] * 4 + 3.1, p[1] * 3, p[2] * 4, 3)) * 0.22 + smoothstep(0.75, 0.43, p[1]) * 0.2;
  c = mix(c, C.wear, clamp(w, 0, 0.4));
  return mix(c, C.grime, smoothstep(0.62, 0.43, p[1]) * 0.5);
};
const COAT_OPTS = { jitter: 0.12, uvScale: 2.4, facetSize: 0.05, crumple: [0.007, 15, [1, 0.3, 1]] };
const COAT_TRIM = { jitter: 0.12, uvScale: 2.4 };
function coat() {
  const parts = [];
  const body = ogrid(80, 52, (u, v) => {
    let y = lerp(COAT_Y0, COAT_Y1, v);
    const th0 = coatTh0(y);
    const th = lerp(th0, Math.PI * 2 - th0, u);
    if (v === 0) y += -0.02 * smoothstep(0.5, 0.0, Math.abs(Math.cos(th / 2))) + 0.008 * Math.sin(th * 4); // hem, lower at back
    return coatPoint(th, y);
  }, { thickness: 0.011 }, axisInside);
  parts.push({ name: 'coatBody', raw: body, mat: 'Coat', colorFn: coatColor, weights: (p) => (p[1] < 1.0 ? skirtW(p) : torsoW(p)), opts: COAT_OPTS });

  // lapels folded back along both front edges, break point to collar
  for (const side of [1, -1]) {
    const lap = ogrid(10, 28, (u, v) => lapelPoint(side, u, lerp(1.16, 1.53, v)), { thickness: 0.009 }, axisInside);
    parts.push({ name: 'lapel' + side, raw: lap, mat: 'Coat', colorFn: (p, n) => mix(coatColor(p, n), C.coatHi, 0.12), weights: torsoChain, opts: COAT_TRIM });
  }
  // The collar folds over the lapel, leaving a notch above the sun.
  for (const side of [-1, 1]) {
    const collarTip = ogrid(10, 12, (u, v) => {
      const edge = mix([0.087, 1.435, 0.182], [0.19, 1.446, 0.15], u);
      const neck = mix([0.085, 1.52, 0.069], [0.127, 1.556, 0.008], u);
      const [x, y, z] = mix(edge, neck, v);
      return [side * x, y, z + 0.023 * Math.sin(v * Math.PI) + 0.006 * Math.sin(u * Math.PI)];
    }, { thickness: 0.007 }, axisInside);
    parts.push({ name: 'collarTip' + side, raw: collarTip, mat: 'Coat', colorFn: coatColor, weights: torsoChain, opts: COAT_TRIM });
  }
  // turned-up collar around the back of the neck
  const collar = ogrid(40, 4, (u, v) => {
    const th = lerp(-2.25, 2.25, u) + Math.PI;
    const front = smoothstep(0.3, 0.8, Math.cos(th));
    const r = lerp(0.1, 0.136, v) + 0.005 * Math.sin(u * 20);
    // standing up round the neck to just under the beard, its front ends still showing beside the scarf
    return [Math.sin(th) * r * 1.1, lerp(1.49, 1.585, v) - 0.025 * v * front, -0.024 + Math.cos(th) * r];
  }, { thickness: 0.008 }, () => [0, 1.54, -0.02]);
  parts.push({ name: 'coatCollar', raw: collar, mat: 'Coat', colorFn: coatColor, weights: neckChain, opts: COAT_TRIM });

  // hood bunched round the back of the neck and over the shoulders, behind the collar (as painted, it shows behind
  // his shoulders from the front; at the back the hair falls onto it)
  const hoodPts = [];
  for (let i = 0; i <= 10; i++) {
    const a = lerp(-1.5, 1.5, i / 10);
    hoodPts.push([Math.sin(a) * 0.175, 1.497 + 0.02 * Math.sin(a) ** 2, -0.05 - Math.cos(a) * 0.135]);
  }
  const hood = tube(hoodPts, 26, 26, (v, th) => {
    const r = 0.074 * Math.sin(Math.PI * lerp(0.1, 0.9, v)) + 0.014;
    const lump = 0.012 * Math.sin(th * 3 + v * 17) + 0.009 * fbm(th, v * 8, 3.3, 2);
    return [r + lump, (r + lump) * 0.8];
  });
  parts.push({ name: 'hood', raw: hood.raw, mat: 'Coat', colorFn: coatColor, weights: chainWeights(['Spine2', 'Neck'], { end: 'Head', blend: 0.05 }), opts: COAT_TRIM });

  // sleeves (left; mirrored)
  const a0 = [0.115, 1.43, -0.012];
  const sEnd = [J.LeftHand[0] - ARM_DIR[0] * 0.04, J.LeftHand[1] - ARM_DIR[1] * 0.04, J.LeftHand[2]];
  const elbow = J.LeftForeArm;
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const sleevePts = [a0, [J.LeftArm[0], J.LeftArm[1] - 0.01, J.LeftArm[2]], mid(J.LeftArm, elbow), elbow, mid(elbow, sEnd), sEnd];
  const sleeveR = (v, th) => {
    const r = v < 0.15 ? lerp(0.085, 0.078, v / 0.15) : v < 0.55 ? lerp(0.078, 0.07, (v - 0.15) / 0.4) : lerp(0.07, 0.068, (v - 0.55) / 0.45);
    const wr = 0.006 * Math.exp(-(((v - 0.55) / 0.08) ** 2)) * Math.sin(th * 3 + 1) + 0.004 * Math.sin(th * 2 + v * 30) * smoothstep(0.6, 0.9, v) + 0.003 * fbm(th * 2, v * 10, 7, 2);
    const fold = (at, skew, phase) => {
      const t = (v - at - skew * Math.sin(th + phase)) / 0.029;
      return 0.019 * Math.exp(-t * t) - 0.009 * Math.exp(-((t + 1.2) ** 2));
    };
    const radius = r + wr + fold(0.42, 0.07, 1) + fold(0.56, -0.04, 0.4) + fold(0.69, 0.06, 0.1) + fold(0.81, -0.032, 0);
    return [radius, radius * 0.95];
  };
  const sleeve = tube(sleevePts, 26, 66, sleeveR);
  const sleeveColor = (p, n) => {
    const c = mix(C.coat, C.coatHi, smoothstep(0.28, 0.94, n[1]) * 0.38);
    return mix(c, C.wear, clamp(smoothstep(0.0, 0.6, fbm(p[0] * 4 + 3.1, p[1] * 3, p[2] * 4, 3)) * 0.3, 0, 0.4));
  };
  parts.push({ name: 'sleeve', raw: sleeve.raw, mat: 'Coat', colorFn: sleeveColor, weights: armChain, mirror: true, opts: { ...COAT_OPTS, crumple: [0.008, 18, [1, 1, 1]] } });
  const cuffPts = [[sEnd[0] - ARM_DIR[0] * 0.075, sEnd[1] - ARM_DIR[1] * 0.075, sEnd[2]], [sEnd[0] + ARM_DIR[0] * 0.004, sEnd[1] + ARM_DIR[1] * 0.004, sEnd[2]]];
  const cuff = tube(cuffPts, 26, 4, (v, th) => [0.079 + 0.003 * Math.sin(th * 3), 0.075], { thickness: 0.008 });
  parts.push({ name: 'coatCuff', raw: cuff.raw, mat: 'Coat', colorFn: (p, n) => mix(sleeveColor(p, n), C.coatHi, 0.15), weights: armChain, mirror: true, opts: COAT_TRIM });

  // flap patch pockets at both hips
  for (const side of [1, -1]) {
    const thC = 0.89, thW = 0.62;
    const sth = (th) => (side < 0 ? Math.PI * 2 - th : th);
    const pocket = ogrid(8, 8, (u, v) => coatPoint(sth(thC + (u - 0.5) * thW), lerp(0.648, 0.875, v), 0.009 + 0.018 * Math.sin(u * Math.PI)), { thickness: 0.006 }, axisInside);
    const flap = ogrid(8, 3, (u, v) => coatPoint(sth(thC + (u - 0.5) * (thW + 0.04)), lerp(0.814, 0.901, v) + 0.018 * u, 0.021 + 0.018 * Math.sin(u * Math.PI) - 0.011 * v), { thickness: 0.006 }, axisInside);
    const pc = (p, n) => mix(coatColor(p, n), C.grime, 0.35);
    parts.push({ name: 'pocket' + side, raw: pocket, mat: 'Coat', colorFn: pc, weights: skirtW, opts: { jitter: 0.2, uvScale: 2.4 } });
    parts.push({ name: 'pocketFlap' + side, raw: flap, mat: 'Coat', colorFn: pc, weights: skirtW, opts: { jitter: 0.2, uvScale: 2.4 } });
  }

  // small dark buttons on his right panel (-X), worn unbuttoned
  for (const y of [1.14, 1.03, 0.92, 0.81]) {
    const th = Math.PI * 2 - coatTh0(y) - 0.07;
    const c = coatPoint(th, y, 0.012);
    const nrm = v3(c).sub(v3(coatPoint(th, y, 0.0))).normalize();
    parts.push({ name: 'button', raw: disc(c, [nrm.x, nrm.y, nrm.z], 0.0085, 0.004), mat: 'Leather', color: C.button, weights: rigidAt(c, y < 1.0 ? skirtW : torsoW), opts: { jitter: 0.05, uvScale: 8 } });
  }
  return parts;
}

function disc(c, n, r, h) {
  const N = v3(n).normalize();
  const t1 = new THREE.Vector3(0, 1, 0).cross(N).normalize();
  const t2 = new THREE.Vector3().crossVectors(N, t1);
  const g = grid(12, 3, (u, v) => {
    const a = u * Math.PI * 2;
    const rr = v < 0.67 ? r : r * 0.6 * (1 - (v - 0.67) * 3) + 0.0001;
    const q = v3(c).addScaledVector(t1, Math.cos(a) * rr).addScaledVector(t2, Math.sin(a) * rr).addScaledVector(N, v < 0.34 ? 0 : h);
    return [q.x, q.y, q.z];
  }, { closedU: true, capV0: true });
  orient(g, () => [c[0] - n[0] * 0.01, c[1] - n[1] * 0.01, c[2] - n[2] * 0.01]);
  return g;
}

// ---------------- scarf ----------------
// a long rust-brown knitted scarf wound loosely three times round the base of his neck (the throat still shows above
// it), its two ends hanging in layers down his chest on his left under the strap, a lighter open-weave one over a
// darker one, both fringed, to the belly
const SC = { rust: srgb('#5E4C3A'), rustDark: srgb('#352820'), tan: srgb('#7E6C52'), tanDark: srgb('#54463A'), fringe: srgb('#8E7A5E') };
function scarf() {
  const parts = [];
  const scarfW = (p) => (p[1] > 1.4 ? neckChain(p) : torsoChain(p));
  // the wraps: tilted rolls (front lower), each lumpy and creased where the knit bunches
  const roll = (c, tilt, Rx, Rz, r0, ph, sag, lean = 0) => (p) => {
    let q = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
    // (each roll leaned a little to one side, so they cross at the front instead of stacking like rings)
    if (lean) { const cl = Math.cos(lean), sl = Math.sin(lean); q = [q[0] * cl - q[1] * sl, q[0] * sl + q[1] * cl, q[2]]; }
    const cy = Math.cos(tilt), sy = Math.sin(tilt);
    let y = q[1] * cy - q[2] * sy;
    const z = q[1] * sy + q[2] * cy;
    const ang = Math.atan2(q[0] / Rx, z / Rz), front = smoothstep(0.2, 1, Math.cos(ang));
    const drop = front * (1 - 0.77 * Math.min(1, Math.hypot(q[0] / Rx, 0.08)));
    y += sag * drop; // the front of each loop hangs lower and looser, in a V down the chest
    const zz = z - 0.39 * sag * front; // (and out over it)
    const rr = r0 * (1 + 0.35 * front) * (1 + 0.22 * Math.sin(ang * 3 + ph) + 0.1 * Math.sin(ang * 7 + ph * 2));
    const ell = Math.hypot(q[0] / Rx, zz / Rz);
    return Math.hypot((ell - 1) * Math.min(Rx, Rz), y * (1.25 - 0.25 * front)) - rr;
  };
  // (three distinct rolls: their fronts hang to different depths, so the layers cross at the front)
  const r1 = roll([0, 1.471, -0.01], -0.12, 0.109, 0.138, 0.019, 1.0, 0.09, 0.12);
  const r2 = roll([0, 1.495, -0.012], -0.085, 0.099, 0.127, 0.018, 2.6, 0.078, -0.1);
  const r3 = roll([0, 1.511, -0.016], -0.04, 0.082, 0.116, 0.016, 4.1, 0.06, 0.05);
  // where the ends come out of the wraps: a loose, flattened gathered bunch at the front on his left
  const bunch = ellipsoid([0.04, 1.425, 0.122], [0.032, 0.026, 0.016]);
  const wrapF = (p) => smin(smin(smin(r1(p), r2(p), 0.004), r3(p), 0.004), bunch(p), 0.01) - 0.0025 * fbm(p[0] * 70, p[1] * 70, p[2] * 70, 2);
  const wrapRaw = sdfMesh(wrapF, [-0.16, 1.28, -0.18], [0.16, 1.56, 0.23], 0.0038, { targetTris: 9000, maxError: 0.002 });
  const crease = (p) => smoothstep(0.006, 0.0, Math.min(Math.abs(r1(p) - r2(p)), Math.abs(r2(p) - r3(p)))); // dark between the rolls
  parts.push({ name: 'scarf', raw: wrapRaw, mat: 'Knit', colorFn: (p, n) => {
    let c = mix(SC.rust, SC.rustDark, smoothstep(-0.3, 0.7, noise3(p[0] * 60, p[1] * 60, p[2] * 60)) * 0.45);
    c = mix(c, SC.rustDark, crease(p) * 0.85);
    return mix(c, SC.tan, clamp(n[1], 0, 1) * 0.2);
  }, weights: scarfW, opts: { sdf: wrapF, facet: 0.4, jitter: 0.12, uvScale: 14, knife: [0.03, 0.18, 1] } });

  // the hanging ends: soft strips with lengthwise folds, gathered narrow where they leave the wraps
  const ends = [
    { pts: [[0.05, 1.445, 0.112], [0.068, 1.38, 0.14], [0.078, 1.27, 0.15], [0.083, 1.15, 0.151], [0.086, 1.03, 0.148]], W: 0.072, col: [SC.rust, SC.rustDark], ph: 0.4, fr: 9 },
    { pts: [[0.01, 1.44, 0.116], [0.024, 1.37, 0.148], [0.036, 1.27, 0.158], [0.043, 1.16, 0.16], [0.047, 1.075, 0.158]], W: 0.058, col: [SC.tan, SC.tanDark], ph: 2.1, fr: 7 },
  ];
  const tassels = [];
  for (const e of ends) {
    const fr = curveFrame(e.pts);
    const at = (u, v) => {
      const f = fr(v);
      const w = e.W * (0.45 + 0.55 * smoothstep(0.0, 0.3, v));
      const fold = (0.007 * Math.sin(u * Math.PI * 2.3 + v * 4 + e.ph) + 0.003 * Math.sin(u * Math.PI * 5.2 + e.ph * 3)) * (0.5 + 0.5 * smoothstep(0, 0.3, v));
      const s = (u - 0.5) * w;
      return [f.p.x + f.S.x * s + f.N.x * fold, f.p.y + f.S.y * s + f.N.y * fold, f.p.z + f.S.z * s + f.N.z * fold];
    };
    const raw = ogrid(10, 34, at, { thickness: 0.005 }, (p) => [p[0], p[1], p[2] - 0.05]);
    const [c0, c1] = e.col;
    parts.push({ name: 'scarfEnd', raw, mat: 'Knit', colorFn: (p, n) => mix(mix(c0, c1, smoothstep(-0.2, 0.8, noise3(p[0] * 50, p[1] * 35, p[2] * 50)) * 0.5), c1, clamp(-n[1], 0, 1) * 0.3), weights: torsoChain, opts: { jitter: 0.12, uvScale: 14, knife: [0.03, 0.15, 1.8] } });
    // fringe along the bottom edge
    for (let i = 0; i < e.fr; i++) {
      const u = (i + 0.5) / e.fr, a = at(u, 0.995), L = 0.05 + 0.015 * Math.sin(i * 2.7 + e.ph);
      tassels.push(roundCone(a, [a[0] + 0.006 * Math.sin(i * 1.9 + e.ph), a[1] - L, a[2] - 0.004], 0.0028, 0.0012));
    }
  }
  const fringeF = union(0.0, ...tassels);
  const fringeRaw = sdfMesh(fringeF, [-0.02, 0.94, 0.11], [0.14, 1.09, 0.19], 0.0016, { targetTris: 3000, maxError: 0.002 });
  parts.push({ name: 'scarfFringe', raw: fringeRaw, mat: 'Knit', colorFn: () => SC.fringe, weights: torsoChain, opts: { sdf: fringeF, facet: 0.3, jitter: 0.15, uvScale: 14 } });
  return parts;
}

// ---------------- satchel, strap, brooch ----------------
function strapFrame(fr, u) {
  const f = fr(u);
  const roll = smoothstep(-0.17, -0.29, f.p.x);
  const out = new THREE.Vector3(f.p.x, 0, f.p.z * (1 - 0.78 * roll)).normalize();
  out.sub(f.T.clone().multiplyScalar(out.dot(f.T))).normalize();
  const side = new THREE.Vector3().crossVectors(f.T, out).normalize();
  return { ...f, out, side };
}
function sweepBand(path, W, T, n = 48) {
  const fr = curveFrame(path);
  const prof = [[-W / 2, 0], [W / 2, 0], [W / 2, T], [-W / 2, T]];
  const g = grid(4, n, (u, v) => {
    const f = strapFrame(fr, v);
    const [sx, so] = prof[Math.round(u * 4) % 4];
    const q = f.p.clone().addScaledVector(f.side, sx).addScaledVector(f.out, so);
    return [q.x, q.y, q.z];
  }, { closedU: true });
  const centres = Array.from({ length: n + 1 }, (_, i) => fr(i / n).p);
  orient(g, (p) => { let best = centres[0], bd = Infinity; for (const c of centres) { const d = c.distanceToSquared(v3(p)); if (d < bd) { bd = d; best = c; } } return [best.x, best.y, best.z]; });
  return g;
}

function gear() {
  const parts = [];
  const bagW = () => [['Hips', 0.75], ['RightUpLeg', 0.25]];
  // satchel on his right hip (-X), facing out-forward
  // a big worn leather bag hanging at his right side on the long strap, against the coat, a little behind his hip
  const yaw = -1.5, bc = [-0.322, 0.8, -0.055];
  const R = [[Math.cos(yaw), 0, -Math.sin(yaw)], [Math.sin(yaw), 0, Math.cos(yaw)]];
  const toL = (p) => { const q = [p[0] - bc[0], p[1] - bc[1], p[2] - bc[2]]; return [R[0][0] * q[0] + R[0][2] * q[2], q[1], R[1][0] * q[0] + R[1][2] * q[2]]; };
  // (soft and slouched: fuller at the bottom, the body sagging, the flap hanging over it, two strap tabs)
  const slouch = (q) => [q[0] * (1 + 0.12 * smoothstep(0.1, -0.12, q[1])), q[1] + 0.012 * (q[0] / 0.15) ** 2, q[2] * (1 - 0.25 * smoothstep(-0.05, 0.12, q[1]))];
  const bagBody = (q) => roundBox([0, 0, 0], [0.145, 0.11, 0.045], 0.032)(slouch(q));
  const flap = (q) => smax(roundBox([0, 0.035, 0.047 - 0.012 * smoothstep(0.12, -0.05, q[1])], [0.15, 0.085, 0.006], 0.007)(q), -(q[1] + 0.05 - 0.018 * Math.cos(q[0] * 10)), 0.006);
  const tabs = (q) => Math.min(roundBox([0.07, -0.025, 0.055], [0.011, 0.045, 0.003], 0.002)(q), roundBox([-0.07, -0.025, 0.055], [0.011, 0.045, 0.003], 0.002)(q));
  const bagF = (p) => { const q = toL(p); return Math.min(bagBody(q) - 0.004 * fbm(q[0] * 30, q[1] * 30, q[2] * 30, 2), flap(q) - 0.002 * fbm(q[0] * 40, q[1] * 40, 3, 2), tabs(q)); };
  const buckleF = (p) => {
    const q = toL(p);
    let d = Infinity;
    for (const x of [0.07, -0.07]) d = Math.min(d, smax(roundBox([x, -0.05, 0.058], [0.016, 0.012, 0.003], 0.002)(q), -roundBox([x, -0.05, 0.058], [0.01, 0.006, 0.01], 0.001)(q), 0));
    return d;
  };
  const bagRaw = sdfMesh(bagF, [bc[0] - 0.2, bc[1] - 0.16, bc[2] - 0.2], [bc[0] + 0.2, bc[1] + 0.16, bc[2] + 0.2], 0.0045, { targetTris: 4500, maxError: 0.002 });
  parts.push({ name: 'satchel', raw: bagRaw, mat: 'Leather', colorFn: (p, n) => {
    const q = toL(p);
    // worn: dark, oiled leather, rubbed lighter at the edges and corners, scuffed
    let c = mix(C.satchel, srgb('#33261C'), smoothstep(-0.1, 0.6, fbm(q[0] * 25, q[1] * 25, q[2] * 25, 3)) * 0.7);
    if (flap(q) < 0.002) c = mix(c, srgb('#664A32'), 0.2 + 0.3 * smoothstep(0.1, 0.15, Math.abs(q[0])));
    c = mix(c, srgb('#6E5238'), smoothstep(0.12, 0.15, Math.abs(q[0])) * 0.4 + smoothstep(-0.09, -0.12, q[1]) * 0.3);
    return mix(c, srgb('#6E5238'), clamp(n[1], 0, 1) * 0.2);
  }, weights: bagW, opts: { sdf: bagF, facet: 0.4, jitter: 0.1, uvScale: 5 } });
  const bkRaw = sdfMesh(buckleF, [bc[0] - 0.08, bc[1] - 0.08, bc[2] - 0.08], [bc[0] + 0.08, bc[1] + 0.04, bc[2] + 0.08], 0.0016, { targetTris: 400, maxError: 0.01 });
  parts.push({ name: 'satchelBuckle', raw: bkRaw, mat: 'Brass', color: C.brass, weights: bagW, opts: { sdf: buckleF, facet: 0.3, jitter: 0.05, uvScale: 10 } });

  // strap: from his left shoulder diagonally across the chest to the bag, and around the back
  const front = [[0.13, 1.5, -0.005], [0.121, 1.49, 0.145], [0.118, 1.45, 0.19], [0.07, 1.36, 0.2], [-0.01, 1.22, 0.182], [-0.1, 1.08, 0.172], [-0.2, 0.99, 0.14], [-0.29, 0.93, 0.07], [-0.33, 0.9, 0.06]];
  const back = [[0.13, 1.5, -0.005], [0.12, 1.43, -0.13], [0.04, 1.28, -0.172], [-0.08, 1.12, -0.17], [-0.21, 1.0, -0.16], [-0.29, 0.961, -0.15], [-0.33, 0.9, -0.15]];
  const strapW = (p) => (p[1] < 1.0 ? [['Hips', 0.8], ['Spine', 0.2]] : torsoW(p));
  for (const path of [front, back]) parts.push({ name: 'strap', raw: sweepBand(path, 0.036, 0.0065), mat: 'Leather', colorFn: (p, n) => mix(C.strap, srgb('#97734d'), 0.26 * clamp(n[1] + noise3(p[0] * 45, p[1] * 38, p[2] * 24), 0, 1)), weights: strapW, opts: { jitter: 0.1, uvScale: 6 } });
  {
    // brass slider buckle on the chest
    const f = strapFrame(curveFrame(front), 0.33);
    const c = f.p.clone().addScaledVector(f.out, 0.006);
    const rows = [f.side, f.T, f.out].map((v) => [v.x, v.y, v.z]);
    const frame = roundBox([c.x, c.y, c.z], [0.025, 0.017, 0.0035], 0.002, rows);
    const hole = roundBox([c.x, c.y, c.z], [0.019, 0.01, 0.01], 0.001, rows);
    const bar = roundBox([c.x, c.y, c.z], [0.022, 0.0025, 0.004], 0.0015, rows);
    const bf = (p) => Math.min(smax(frame(p), -hole(p), 0), bar(p));
    const raw = sdfMesh(bf, [c.x - 0.04, c.y - 0.04, c.z - 0.04], [c.x + 0.04, c.y + 0.04, c.z + 0.04], 0.0014, { targetTris: 500, maxError: 0.01 });
    parts.push({ name: 'strapBuckle', raw, mat: 'Brass', color: C.brass, weights: rigidAt([c.x, c.y, c.z], torsoW), opts: { sdf: bf, facet: 0.3, jitter: 0.05, uvScale: 10 } });
  }
  {
    // brass sun brooch, high on his right lapel (-X)
    const at = (u, y) => v3(lapelPoint(-1, u, y));
    const c = at(0.42, 1.39);
    const n = at(0.42, 1.391).sub(c).cross(at(0.43, 1.39).sub(c)).normalize();
    c.addScaledVector(n, 0.006);
    const t1 = new THREE.Vector3(0, 1, 0).sub(n.clone().multiplyScalar(n.y)).normalize();
    const t2 = new THREE.Vector3().crossVectors(t1, n);
    const toB = (p) => { const q = v3(p).sub(c); return [q.dot(t2), q.dot(t1), q.dot(n)]; };
    const rays = [];
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      rays.push(roundCone([Math.cos(a) * 0.012, Math.sin(a) * 0.012, 0], [Math.cos(a) * 0.031, Math.sin(a) * 0.031, 0.0], 0.004, 0.0008));
    }
    const rayF = union(0.0, ...rays);
    const ringF = (q) => Math.hypot(Math.hypot(q[0], q[1]) - 0.0145, q[2] * 1.1) - 0.0042;
    const bf = (p) => { const q = toB(p); return Math.min(smax(rayF(q), Math.abs(q[2]) - 0.0018, 0.001), ringF(q)); };
    const raw = sdfMesh(bf, [c.x - 0.035, c.y - 0.035, c.z - 0.035], [c.x + 0.035, c.y + 0.035, c.z + 0.035], 0.0011, { targetTris: 1400, maxError: 0.01 });
    parts.push({ name: 'brooch', raw, mat: 'Brass', colorFn: (p) => { const q = toB(p); return mix(C.brass, srgb('#6A5020'), smoothstep(0.004, 0.0, Math.abs(Math.hypot(q[0], q[1]) - 0.0075)) * 0.5); }, weights: rigidAt([c.x, c.y, c.z], torsoW), opts: { sdf: bf, facet: 0.35, jitter: 0.05, uvScale: 12 } });
  }
  return parts;
}

export function buildClothes() {
  return [...trousers(), ...boots(), ...shirtAndKnit(), ...coat(), ...scarf(), ...gear()];
}
