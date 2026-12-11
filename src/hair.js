// Pell's hair, as painted in the busts: a thick, loose, wavy mane. A thin dark cap on the scalp, and over it
// many separate locks (flattened, tapered tubes in waves) swept up and back from the hairline, falling over and
// behind the ears and down past the collar, with a few loose locks over the forehead and temples, grey at the
// temples and a grey streak sweeping back on his right (-x, the viewer's left in the bust). Head-local, metres.
import { headSDF, hairRegion, HAIR_CC as CC, HC, HS } from './head.js';
import { srgb, mix, sdfMesh, mapPoints } from './geo.js';
import { smoothstep, smax, lerp, clamp } from './sdf.js';

const COL = {
  dark: srgb('#1E1208'), mid: srgb('#3E2410'), warm: srgb('#6A3C16'), sun: srgb('#8E5A2C'),
  grey: srgb('#8A847A'), silver: srgb('#ADA79C'),
};
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scl = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// outermost surface distance from origin o along unit direction d (marching in from outside)
function surfDist(f, o, d, far = 0.24) {
  let t = far;
  for (let k = 0; k < 120 && t > 0; k++) {
    const v = f([o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t]);
    if (v < 0.0004) return t;
    t -= Math.max(v * 0.9, 0.0004);
  }
  return 0;
}
// table of surface distances on a 2-D parameter grid, dilated (so locks never cut into the ears) and smoothed
function table(n0, n1, a0, a1, b0, b1, fn) {
  const T = new Float32Array(n0 * n1);
  for (let j = 0; j < n1; j++) for (let i = 0; i < n0; i++) T[i + j * n0] = fn(lerp(a0, a1, i / (n0 - 1)), lerp(b0, b1, j / (n1 - 1)));
  const pass = (src, op) => {
    const out = new Float32Array(src.length);
    for (let j = 0; j < n1; j++)
      for (let i = 0; i < n0; i++) {
        let acc = op === 'max' ? 0 : 0, cnt = 0;
        for (let dj = -2; dj <= 2; dj++)
          for (let di = -2; di <= 2; di++) {
            const ii = clamp(i + di, 0, n0 - 1), jj = clamp(j + dj, 0, n1 - 1), v = src[ii + jj * n0];
            if (op === 'max') acc = Math.max(acc, v); else { acc += v; cnt++; }
          }
        out[i + j * n0] = op === 'max' ? acc : acc / cnt;
      }
    return out;
  };
  const S = pass(pass(T, 'max'), 'avg');
  return (a, b) => {
    const x = clamp(((a - a0) / (a1 - a0)) * (n0 - 1), 0, n0 - 1.001), y = clamp(((b - b0) / (b1 - b0)) * (n1 - 1), 0, n1 - 1.001);
    const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j;
    return (S[i + j * n0] * (1 - u) + S[i + 1 + j * n0] * u) * (1 - v) + (S[i + (j + 1) * n0] * (1 - u) + S[i + 1 + (j + 1) * n0] * u) * v;
  };
}

export function buildHair() {
  const head = headSDF();
  // two ways round the head: sagittal (psi lateral, gamma from the brow over the top to the nape) for the top,
  // cylindrical (alpha round the vertical axis from the front, height y) for the sides and back
  const dirTop = (psi, g) => [Math.sin(psi), Math.cos(psi) * Math.sin(g), Math.cos(psi) * Math.cos(g)];
  const Rtop = table(48, 80, -1.3, 1.3, 0.1, 4.4, (psi, g) => surfDist(head, CC, dirTop(psi, g)));
  const Rcyl = table(96, 48, -Math.PI * 1.25, Math.PI * 1.25, -0.2, 0.14, (a, y) => surfDist(head, [CC[0], y, CC[2]], [Math.sin(a), 0, Math.cos(a)]));
  const surfR = (q) => { const d = norm(sub(q, CC)); let g = Math.atan2(d[1], d[2]); if (g < -0.5) g += Math.PI * 2; return Rtop(Math.asin(clamp(d[0], -1, 1)), g); };
  const onTop = (psi, g, lift) => add(CC, scl(dirTop(psi, g), Rtop(psi, g) + lift));
  const onCyl = (a, y, lift) => { const r = Rcyl(a, y) + lift; return [CC[0] + Math.sin(a) * r, y, CC[2] + Math.cos(a) * r]; };

  let seed = 1234;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const R = (a, b) => lerp(a, b, rnd());

  const P = [], I = [], CO = [], UV = [], PW = [];
  // one lock: centreline pts (>= 3), width/thickness profile, colour along it
  const K = 15, M = 6, LAMBDA = 0.1;
  function lock(path, { w = 0.018, h = 0.007, wave = 0.005, freq = 2, twist = 1.0, col, tip = 1.15, root = 0.7, proj = 1 }) {
    const ph2 = rnd() * 6.28;
    const cen = [], tan = [], out = [];
    for (let k = 0; k <= K; k++) {
      const t = k / K;
      const p = path(t);
      cen.push(p);
    }
    for (let k = 0; k <= K; k++) {
      const a = cen[Math.max(0, k - 1)], b = cen[Math.min(K, k + 1)];
      tan.push(norm(sub(b, a)));
      out.push(norm(sub(cen[k], [CC[0], Math.min(cen[k][1], CC[1] + 0.02), CC[2]])));
    }
    // waves in the surface plane: neighbouring locks wave together (phase from where they grow, wavelength
    // fixed along the hair), so the mane forms S-waves rather than loose noodles
    const r0 = cen[0], ph = r0[0] * 35 + r0[1] * 50 + r0[2] * 25 + rnd() * 0.8;
    let arc = 0;
    const offs = [];
    for (let k = 0; k <= K; k++) {
      const t = k / K;
      if (k) arc += Math.hypot(...sub(cen[k], cen[k - 1]));
      const side = norm(cross(tan[k], out[k]));
      const env = smoothstep(0.0, 0.3, t);
      offs.push(add(scl(side, wave * env * Math.sin((arc / LAMBDA) * 6.28 * freq + ph)), scl(out[k], 0.35 * wave * env * Math.sin((arc / LAMBDA) * 6.28 * 0.7 + ph2))));
    }
    for (let k = 0; k <= K; k++) cen[k] = add(cen[k], offs[k]);
    const base = P.length / 3, uo = rnd() * 4, len = cen.reduce((s, p, k) => (k ? s + Math.hypot(...sub(p, cen[k - 1])) : 0), 0);
    let acc = 0;
    for (let k = 0; k <= K; k++) {
      const t = k / K;
      if (k) acc += Math.hypot(...sub(cen[k], cen[k - 1]));
      const nrm = norm(sub(out[k], scl(tan[k], dot(out[k], tan[k]))));
      const bin = norm(cross(tan[k], nrm));
      // tapered: full width a little after the root, to a point at the tip
      const prof = Math.min(1, 0.55 + t * 3) * (1 - 0.94 * Math.pow(smoothstep(0.35, 1, t), 1.15));
      const tw = twist * Math.sin(t * 3.1 + ph);
      for (let m = 0; m < M; m++) {
        const th = (m / M) * Math.PI * 2;
        const cx = Math.cos(th), sy = Math.sin(th);
        const ca = Math.cos(tw), sa = Math.sin(tw);
        const lx = (cx * ca - sy * sa * 0.4) * w * 0.5 * prof, ly = (cx * sa * 0.4 + sy * ca) * h * 0.5 * Math.min(1, prof * 1.3);
        P.push(...add(add(cen[k], scl(bin, lx)), scl(nrm, ly)));
        // darker deep in the mane (near the scalp) and at the root, sunlit toward the tips
        const q = add(add(cen[k], scl(bin, lx)), scl(nrm, ly));
        const depth = smoothstep(0.004, 0.03, Math.hypot(...sub(q, CC)) - surfR(q));
        const shade = lerp(root, tip, smoothstep(0.0, 0.9, t)) * (0.7 + 0.3 * (0.5 + 0.5 * sy)) * lerp(0.45, 1.15, depth);
        CO.push(col[0] * shade, col[1] * shade, col[2] * shade);
        UV.push(uo + (m / M) * 1.2, acc * 6);
        PW.push(proj);
      }
    }
    const tipV = P.length / 3;
    P.push(...add(cen[K], scl(tan[K], 0.002)));
    CO.push(col[0] * tip, col[1] * tip, col[2] * tip); UV.push(uo, len * 7); PW.push(proj);
    for (let k = 0; k < K; k++)
      for (let m = 0; m < M; m++) {
        const a = base + k * M + m, b = base + k * M + ((m + 1) % M), c = a + M, d = b + M;
        I.push(a, c, b, b, c, d);
      }
    for (let m = 0; m < M; m++) I.push(base + K * M + m, tipV, base + K * M + ((m + 1) % M));
  }
  const pick = (grey) => {
    const r = rnd();
    let c = r < 0.42 ? COL.dark : r < 0.94 ? COL.mid : COL.warm;
    if (grey > 0) c = mix(c, rnd() < 0.5 ? COL.grey : COL.silver, clamp(grey * R(0.6, 1.1), 0, 0.95));
    return c;
  };
  // where the front hairline is along a sagittal line (first point inside the hair region going back)
  const hairlineG = (psi) => { for (let g = 0.2; g < 2; g += 0.01) if (hairRegion(onTop(psi, g, 0), false) < 0) return g; return 1; };
  const hairlineA = (y, s) => { for (let a = 0.5; a < 2.6; a += 0.01) if (hairRegion(onCyl(s * a, y, 0), false) < 0) return a; return 1.6; };

  // 1. top: swept up and back from the hairline, fanning out to both sides; volume kept low, the mane is wide
  for (let layer = 0; layer < 2; layer++) {
    const n = layer ? 24 : 34;
    for (let i = 0; i < n; i++) {
      const psi0 = lerp(-0.92, 0.92, (i + (layer ? 0.5 : 0)) / (n - 1)) + R(-0.03, 0.03);
      const g0 = layer ? hairlineG(psi0) + R(0.35, 0.8) : hairlineG(psi0) - 0.04;
      const g1 = layer ? R(2.3, 2.8) : R(1.8, 2.4);
      const H = (layer ? R(0.012, 0.018) : R(0.008, 0.014)) * (0.75 + 0.7 * Math.abs(psi0)) * (psi0 < 0 ? 1.15 : 1);
      // swept up and back, and over toward his right (the viewer's left in the bust)
      const fan = R(0.45, 0.85), drift = psi0 > 0.35 ? R(0.0, 0.15) : -R(0.12, 0.35);
      const grey = smoothstep(0.55, 0.95, Math.abs(psi0)) * (psi0 < 0 ? 0.8 : 0.45) + (rnd() < 0.05 ? 0.4 : 0);
      lock((t) => {
        const g = lerp(g0, g1, t);
        const psi = psi0 * (1 + fan * t) + drift * t;
        const lift = 0.001 + H * smoothstep(0.0, 0.45, t) * (1 - 0.35 * t) + 0.012 * smoothstep(0.8, 1, t) ** 2;
        return onTop(psi, g, lift);
      }, { w: R(0.02, 0.03), h: R(0.012, 0.016), wave: R(0.007, 0.01), freq: R(0.9, 1.1), col: pick(grey) });
    }
  }
  // 2. sides: from the temples straight back above the ears (the ears stay clear), flaring out wide, then down
  // behind the ears to the nape; ends curl out. Fuller on his right (-x), as painted.
  for (const s of [1, -1])
    for (let layer = 0; layer < 3; layer++)
      for (let i = 0; i < 12; i++) {
        const y0 = lerp([0.105, 0.115, 0.125][layer], [0.03, 0.05, 0.07][layer], i / 11) + R(-0.005, 0.005);
        const a0 = hairlineA(y0, s) - [0.04, -0.1, -0.25][layer];
        const da = R(1.1, 1.5), dy = R(0.1, 0.15) + (0.1 - y0) * 0.25;
        // layered volume behind the ears: inner, middle and outer locks, so it never lifts off as a hoop
        const flare = [R(0.01, 0.018), R(0.018, 0.028), R(0.026, 0.038)][layer] * (s < 0 ? 1.2 : 0.65);
        const grey = (y0 > 0.085 ? 0.45 : 0.15) * (s < 0 ? 1.1 : 0.7);
        lock((t) => {
          const aa = a0 + da * (1 - Math.pow(1 - t, 1.6));
          const a = s * aa;
          const y = y0 - dy * Math.pow(t, 1.8) + 0.02 * smoothstep(0.8, 1, t) ** 2;
          // close to the head over the temple and the ear, flaring out behind the ear
          const lift = 0.005 + 0.004 * layer + flare * smoothstep(1.5, 2.4, aa) + 0.014 * smoothstep(0.75, 1, t) ** 2;
          return onCyl(a, y, lift);
        }, { w: R(0.022, 0.03) + 0.004 * layer, h: R(0.012, 0.016) + 0.002 * layer, wave: R(0.01, 0.015), freq: R(0.9, 1.1), col: pick(grey), tip: layer === 2 ? 1.4 : 1.15 });
      }
  // 3. back: from the crown down over the nape to the collar, waving, ends curling out
  for (let i = 0; i < 30; i++) {
    const a0 = Math.PI + lerp(-1.3, 1.3, i / 29) + R(-0.05, 0.05);
    const y0 = R(0.085, 0.125);
    const dy = R(0.15, 0.2);
    lock((t) => {
      const a = Math.PI + (a0 - Math.PI) * (1 + 0.15 * t);
      const y = y0 - dy * t + 0.02 * smoothstep(0.8, 1, t) ** 2;
      const side = smoothstep(0.5, 1.3, Math.abs(a0 - Math.PI));
      const lift = 0.006 + (0.01 + 0.014 * side) * smoothstep(0.0, 0.6, t) + 0.016 * smoothstep(0.75, 1, t) ** 2;
      return onCyl(a, y, lift);
    }, { w: R(0.024, 0.032), h: R(0.013, 0.017), wave: R(0.01, 0.015), freq: R(0.9, 1.1), col: pick(0.1) });
  }
  // 4. the grey streak on his right temple, sweeping back above the ear, on the outside of the mane
  for (let i = 0; i < 4; i++) {
    const y0 = 0.09 - i * 0.01;
    const a0 = hairlineA(y0, -1) - 0.03;
    lock((t) => { const aa = a0 + 1.35 * (1 - Math.pow(1 - t, 1.6)); return onCyl(-aa, y0 - 0.09 * Math.pow(t, 1.8), 0.02 + 0.03 * smoothstep(1.5, 2.4, aa) + 0.012 * smoothstep(0.8, 1, t) ** 2); },
      { w: R(0.022, 0.03), h: 0.012, wave: 0.009, freq: 1.0, col: mix(COL.silver, COL.grey, rnd() * 0.5), root: 0.85, tip: 1.1 });
  }
  // 5. loose locks: over the forehead, and down the temples (ending above the ears)
  for (const [psi0, g1, w] of [[-0.5, 0.36, 0.016], [-0.34, 0.4, 0.013], [-0.16, 0.46, 0.011], [0.14, 0.5, 0.01]]) {
    const g0 = 1.0;
    lock((t) => onTop(psi0 - 0.14 * t, lerp(g0, g1, t), 0.02 * (1 - t) + 0.005 + 0.003 * Math.sin(t * 7)),
      { w, h: 0.006, wave: 0.006, freq: 1.0, col: pick(0), tip: 1.0, proj: 0 });
  }
  // a fringe of short locks just behind the hairline, so it is never one hard edge
  for (let i = 0; i < 16; i++) {
    const psi0 = lerp(-0.85, 0.85, i / 15) + R(-0.04, 0.04);
    const g0 = hairlineG(psi0) - 0.02, dg = R(0.35, 0.6);
    lock((t) => onTop(psi0 * (1 + 0.3 * t) - 0.1 * t, g0 + dg * t, 0.002 + 0.01 * smoothstep(0, 0.6, t)),
      { w: R(0.012, 0.018), h: 0.008, wave: 0.004, freq: 1.0, col: pick(0.1), tip: 1.1 });
  }
  for (const s of [-1, 1]) {
    const a0 = hairlineA(0.085, s) + 0.06;
    lock((t) => onCyl(s * (a0 - 0.1 * t), 0.09 - 0.06 * t, 0.008 + 0.006 * Math.sin(Math.PI * t)), { w: 0.014, h: 0.006, wave: 0.004, freq: 1.0, col: pick(s < 0 ? 0.8 : 0.4) });
  }

  // cap: a thin dark layer on the scalp under the locks, its edge kept behind the hairline
  const cap = (p) => smax(head(p) - 0.0035, hairRegion(p, false) + 0.004, 0.003);
  const capRaw = sdfMesh(cap, [-0.1, -0.1, -0.13], [0.1, 0.14, 0.12], 0.003, { targetTris: 6000, maxError: 0.002 });
  const capCol = [], capUV = [];
  for (let i = 0; i < capRaw.positions.length; i += 3) {
    const p = [capRaw.positions[i], capRaw.positions[i + 1], capRaw.positions[i + 2]];
    capCol.push(...COL.dark);
    capUV.push(Math.atan2(p[0], p[1] + 0.2) * 7, Math.atan2(-p[2], p[1] + 0.2) * 2.2);
  }
  const toWorld = (q) => [q[0] * HS + HC[0], q[1] * HS + HC[1], q[2] * HS + HC[2]];
  const locks = mapPoints({ positions: P, indices: I }, toWorld);
  locks.colors = CO; locks.uvs = UV; locks.projW = PW;
  const capW = mapPoints({ positions: Array.from(capRaw.positions), indices: capRaw.indices }, toWorld);
  capW.colors = capCol; capW.uvs = capUV;
  return { locks, cap: capW };
}
