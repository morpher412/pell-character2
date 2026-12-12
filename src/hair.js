import { MeshoptSimplifier } from 'meshoptimizer/simplifier';
import { CatmullRomCurve3, Vector3 } from 'three';
// Pell's hair, as painted: a thick, loose, airy mane of wavy strand clumps. A thin dark cap on the scalp, and over
// it several hundred clumps combed from their roots (up and back off the forehead, back from the temples, down at
// the back) and bent by gravity along the head, standing off it in layers: over and behind the ears and down to
// the collar, fuller on his right (-x, the viewer's left in the bust). Each clump splits into finer tapered
// strands toward its ends; fine flyaway strands catch the light on top. Grey at the temples, a clear grey streak
// sweeping back on his right temple, grey through the sides. Head-local, metres.
import { headSDF, hairRegion, HAIR_CC as CC, HC, HS } from './head.js';
import { srgb, mix, sdfMesh, mapPoints, compactAttribute } from './geo.js';
import { smoothstep, smax, lerp, clamp, noise3 } from './sdf.js';

// colours as painted (lit, as they look in the busts); the bake divides the render lights out (src/pell.js)
const COL = {
  deep: srgb('#1E1610'), cap: srgb('#2A1E16'), dark: srgb('#2C2018'), mid: srgb('#4A3324'), warm: srgb('#7A4A22'),
  gold: srgb('#C8803A'), blond: srgb('#B8905C'), grey: srgb('#5A524A'), silver: srgb('#6C645A'),
};
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scl = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const tang = (v, n) => sub(v, scl(n, dot(v, n)));
// where the painting's hair is sunlit gold: the upper left (his right side and the top on that side), head-local
const SUN = norm([-1, 0.4, 0.25]);

// outermost surface distance from origin o along unit direction d (marching in from outside)
function surfDist(f, o, d, far = 0.26) {
  let t = far;
  for (let k = 0; k < 160 && t > 0; k++) {
    const v = f([o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t]);
    if (v < 0.0004) return t;
    t -= Math.max(v * 0.9, 0.0004);
  }
  return 0;
}
// the head's outer surface distance from CC per direction (azimuth round y from the front, wrapping; elevation),
// dilated (so the hair never cuts into the ears) and smoothed
function sphTable(NA, NE, e0, e1, fn) {
  const T = new Float32Array(NA * NE);
  const dir = (az, el) => [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
  for (let j = 0; j < NE; j++) for (let i = 0; i < NA; i++) T[i + j * NA] = fn(dir(-Math.PI + (i / NA) * Math.PI * 2, lerp(e0, e1, j / (NE - 1))));
  const pass = (src, op) => {
    const out = new Float32Array(src.length);
    for (let j = 0; j < NE; j++)
      for (let i = 0; i < NA; i++) {
        let acc = 0, cnt = 0;
        for (let dj = -2; dj <= 2; dj++)
          for (let di = -2; di <= 2; di++) {
            const v = src[((i + di + NA) % NA) + clamp(j + dj, 0, NE - 1) * NA];
            if (op === 'max') acc = Math.max(acc, v); else { acc += v; cnt++; }
          }
        out[i + j * NA] = op === 'max' ? acc : acc / cnt;
      }
    return out;
  };
  const S = pass(pass(T, 'max'), 'avg');
  return (d) => {
    const az = Math.atan2(d[0], d[2]), el = Math.asin(clamp(d[1], -1, 1));
    const x = ((az + Math.PI) / (Math.PI * 2)) * NA, y = clamp(((el - e0) / (e1 - e0)) * (NE - 1), 0, NE - 1.001);
    const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, i0 = ((i % NA) + NA) % NA, i1 = (i0 + 1) % NA;
    return (S[i0 + j * NA] * (1 - u) + S[i1 + j * NA] * u) * (1 - v) + (S[i0 + (j + 1) * NA] * (1 - u) + S[i1 + (j + 1) * NA] * u) * v;
  };
}

// the cap's edge (head-local; < 0 under the cap): a little in front of the hairline (its edge fades into the skin, see
// src/pell.js), kept off the ears and sideburns
const capOff = (p) => Math.max(0.05 - Math.abs(p[0]), p[1] - 0.012 - 0.006 * Math.sin(p[2] * 180 + 1) - 0.003 * Math.sin(p[2] * 430), -0.05 - p[2]);
export const capEdge = (p) => Math.max(hairRegion(p, false) - 0.004, -capOff(p));

export function buildHair() {
  const head = headSDF({ simpleEar: true });
  const surfR = sphTable(128, 72, -1.25, 1.5, (d) => surfDist(head, CC, d));
  const azOf = (d) => Math.atan2(d[0], d[2]), elOf = (d) => Math.asin(clamp(d[1], -1, 1));
  const EAR = [1.62, -0.57]; // the ears' direction from CC: |azimuth|, elevation

  let seed = 4321;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const R = (a, b) => lerp(a, b, rnd());

  // a strand's centreline: from the root direction d0, combed along v0 over the (lifted) head, bent down by
  // gravity, until length L or the collar (yEnd); resampled to n+1 even points
  function trace(d0, v0, { L, yEnd, grav, lift, drift = 0, stiff = 0.1, ear = true }, n = 40) {
    let d = d0, t = norm(tang(v0, d0)), s = 0;
    const pts = [];
    const ds = 0.003;
    for (let k = 0; k < 400; k++) {
      const p = add(CC, scl(d, surfR(d) + lift(s / L, d, s)));
      pts.push(p);
      if (s >= L || p[1] < yEnd) break;
      const r = Math.hypot(...sub(p, CC));
      const dn = norm(add(d, scl(t, ds / r)));
      let tn = norm(tang(t, dn));
      const gw = grav * smoothstep(0.01, stiff, s) * ds;
      // the ear: strands are turned up and back around it, so it shows below the hair as painted
      const eq = Math.hypot((Math.abs(azOf(dn)) - EAR[0]) / 0.36, (elOf(dn) - EAR[1]) / 0.42), ew = smoothstep(1.7, 0.9, eq);
      tn = norm(add(tn, add(scl(tang([0, -1, 0], dn), gw), scl(tang([1, 0, 0], dn), drift * ds))));
      // (steered, not pushed: near the ear the strand's direction is blended toward back-and-down behind it, so it
      // passes the ear once instead of being turned up again and again by it and gravity into loops)
      if (ear && ew > 0) tn = norm(add(scl(tn, 1 - 0.5 * ew), scl(norm(tang([0, -0.3, -1], dn)), 0.5 * ew)));
      d = dn; t = tn; s += ds;
    }
    if (pts.length < 3) return null;
    const acc = [0];
    for (let k = 1; k < pts.length; k++) acc.push(acc[k - 1] + Math.hypot(...sub(pts[k], pts[k - 1])));
    const tot = acc[acc.length - 1], out = [];
    for (let k = 0, j = 0; k <= n; k++) {
      const want = (tot * k) / n;
      while (j < pts.length - 2 && acc[j + 1] < want) j++;
      const f = clamp((want - acc[j]) / (acc[j + 1] - acc[j] || 1), 0, 1);
      out.push(add(pts[j], scl(sub(pts[j + 1], pts[j]), f)));
    }
    return { pts: out, len: tot };
  }
  const at = (pts, t) => {
    const x = clamp(t, 0, 1) * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(x)), f = x - i;
    return add(pts[i], scl(sub(pts[i + 1], pts[i]), f));
  };
  const outward = (p) => norm(sub(p, [CC[0], Math.min(p[1], CC[1] + 0.02), CC[2]]));

  const ribbons = [];
  const P = [], I = [], CO = [], UV = [], PJ = []; // PJ: how much of the bust painting's colour each vertex may take
  // one tapered strand along path(t) (t 0..1): a ribbon of width w lying in the surface, its middle raised by h (a soft
  // lock, not a tube; seen from both sides), offsets in the frame (side, out) as functions of t, colour col with its
  // shading. Its UVs run across the strand map (span: how much of its width; the map parts into single hairs toward
  // its edges) and along the hair.
  function strand(pts, { w, h, K = 18, col, root = 0.55, tip = 1.15, gold = 0, grow = 0, off = () => [0, 0], from = 0, to = 1, taper = 0.3, span = 1, proj = 1 }) {
    const base = P.length / 3, uo = rnd() * 4;
    const cen = [], frame = [];
    for (let k = 0; k <= K; k++) {
      const t = lerp(from, to, k / K);
      const p = at(pts, t), tn = norm(sub(at(pts, t + 0.02), at(pts, t - 0.02)));
      const nr = norm(tang(outward(p), tn)), bn = norm(cross(tn, nr));
      const [os, oo] = off(t);
      cen.push(add(add(p, scl(bn, os)), scl(nr, oo)));
      frame.push([tn, nr, bn]);
    }
    let acc = 0;
    for (let k = 0; k <= K; k++) {
      const u = k / K, t = lerp(from, to, u);
      if (k) acc += Math.hypot(...sub(cen[k], cen[k - 1]));
      const [, nr, bn] = frame[k];
      // full width a little after the root, tapering to a fine point
      // Let wider locks dissolve into a hairline over the final third.
      // Taper the ridge too, so no raised blade survives at a narrow tip.
      const rootWidth = Math.min(1, (from > 0 ? 0 : 0.04) + u * (from > 0 ? 4 : 6));
      const endWidth = 1 - 0.992 * Math.pow(smoothstep(taper, 1, u), 1.22);
      const prof = rootWidth * endWidth * (1 + grow * smoothstep(0.2, 0.7, t));
      for (let m = 0; m < 3; m++) {
        const cx = m - 1, sy = m === 1 ? 1 : 0;
        const q = add(add(cen[k], scl(bn, cx * w * 0.5 * prof)), scl(nr, sy * h * 0.5 * Math.min(1, prof * 1.4) * smoothstep(0, 0.32, endWidth)));
        P.push(...q);
        // deep in the mane (near the scalp) dark, gold toward the outer tips on the sunlit side
        const r = Math.hypot(...sub(q, CC)), dq = norm(sub(q, CC));
        const depth = smoothstep(0.003, 0.03, r - surfR(dq));
        const lit = smoothstep(0.45, 0.85, dot(dq, SUN)) * depth * smoothstep(0.35, 0.9, t) * gold;
        const bd = pts.band ? pts.band[Math.round(clamp(t, 0, 1) * (pts.band.length - 1))] : 0;
        const shade = lerp(root, tip, smoothstep(0.0, 0.8, t)) * lerp(0.68, 1.3, 0.5 + 0.5 * bd) * lerp(root > 0.7 ? 0.9 : 0.75, 1.05, depth);
        const ridge = 1 - 0.52 * Math.abs(cx) * smoothstep(0.002, 0.012, w);
        const c = scl(mix(col, COL.gold, lit), ridge);
        CO.push(c[0] * shade, c[1] * shade, c[2] * shade);
        UV.push(0.5 + cx * 0.5 * span, uo + acc * 4);
      }
    }
    // (front facing out along nr; the back a copy of its own vertices, wound the other way: its normals are turned out
    // with the mane's below, so a ribbon seen from behind is lit like its front, not dark)
    const nv = (K + 1) * 3, back = base + nv;
    ribbons.push([base, back]);
    P.push(...P.slice(base * 3, back * 3)); CO.push(...CO.slice(base * 3, back * 3)); UV.push(...UV.slice(base * 2, back * 2));
    for (let k = 0; k < nv * 2; k++) PJ.push(proj);
    for (let k = 0; k < K; k++)
      for (let m = 0; m < 2; m++) {
        const a = k * 3 + m, b = a + 1, cc = a + 3, dd = b + 3;
        I.push(base + a, base + b, base + cc, base + b, base + dd, base + cc);
        I.push(back + a, back + cc, back + b, back + b, back + cc, back + dd);
      }
  }
  // waves: neighbouring clumps wave together (phase from where they grow, a fixed wavelength along the hair),
  // across the surface and off it, so the mane forms loose S-waves
  const waved = (pts, root, amp, lam) => {
    // (the crests off the head catch the light: a highlight band across neighbouring clumps, as painted)
    const ph = root[0] * 40 + root[1] * 55 + root[2] * 30 + R(-0.5, 0.5), ph2 = ph + 1.3 + R(-0.4, 0.4);
    let arc = 0;
    const band = [];
    const out = pts.map((p, k) => {
      if (k) arc += Math.hypot(...sub(p, pts[k - 1]));
      const tn = norm(sub(pts[Math.min(pts.length - 1, k + 1)], pts[Math.max(0, k - 1)]));
      const nr = norm(tang(outward(p), tn)), bn = norm(cross(tn, nr));
      const env = smoothstep(0.0, 0.035, arc), crest = Math.sin((arc / lam) * 6.28 * 0.8 + ph2);
      band.push(env * crest);
      return add(add(p, scl(bn, amp * env * Math.sin((arc / lam) * 6.28 + ph))), scl(nr, 1.5 * amp * env * (0.5 + 0.5 * crest)));
    });
    out.band = band;
    return out;
  };
  // a clump: one path, split into finer strands that part toward their ends at different lengths
  function clump(pts, { w, h, n = 2, col, spread = 0.55, gold = 0, tip = 1.15, root = 0.55, grow = 0, grey = 0 }) {
    for (let i = 0; i < n; i++) {
      const o = n === 1 ? 0 : i / (n - 1) - 0.5, ow = R(-0.15, 0.15), oo = R(-0.3, 0.3);
      // (ribbons wider than the old tubes, their cut-out edges part into hairs; of uneven width)
      const to = i === 0 ? 1 : R(0.72, 0.95), from = i === 0 ? 0 : R(0.12, 0.3), ww = (n === 1 ? w : w * R(0.45, 0.9)) * 1.48;
      strand(pts, {
        w: ww, h: Math.min(h, ww * 0.3), col: i === 0 ? col : rnd() < grey ? greyed(col, R(0.6, 0.9)) : mix(col, COL.warm, R(-0.1, 0.25)), from, to, K: Math.max(6, Math.round(19 * (to - from))), gold, tip, root, grow,
        off: (t) => [w * (o * 0.5 + ow) * 0.6 + w * (o * spread + ow) * smoothstep(0.3, 1, t), h * oo * smoothstep(0.2, 1, t)],
      });
    }
  }


  // ---- roots: spread evenly over the scalp (not on the ears), a little denser along the front hairline ----
  const onEar = (p) => Math.abs(p[0]) > 0.055 && p[1] < 0.014 && p[1] > -0.055 && p[2] > -0.045 && p[2] < 0.008;
  const roots = [];
  for (let k = 0; k < 60000 && roots.length < 420; k++) {
    const z = R(-1, 1), a = R(-Math.PI, Math.PI), d = [Math.sqrt(1 - z * z) * Math.sin(a), z, Math.sqrt(1 - z * z) * Math.cos(a)];
    if (d[1] < -0.85) continue;
    const p = add(CC, scl(d, surfR(d)));
    const reg = hairRegion(p, true);
    if (reg > -0.003 || onEar(p) || p[1] < -0.1) continue;
    const gap = reg > -0.012 ? 0.0085 : 0.0108;
    if (roots.some((q) => Math.hypot(...sub(q.p, p)) < gap)) continue;
    roots.push({ d, p, edge: reg > -0.012 });
  }

  // ---- the clumps ----
  const flare = (d) => {
    const az = Math.abs(azOf(d)), el = elOf(d);
    // the mane stands off the head behind and below the ears, more on his right (-x)
    return (d[0] < 0 ? smoothstep(1.75, 2.3, az) : smoothstep(1.2, 1.9, az)) * smoothstep(0.45, -0.1, el) * (d[0] < 0 ? 1.0 : 0.85) * (0.75 + 0.25 * smoothstep(2.9, 2.2, az));
  };
  // colour in broad patches (neighbouring clumps alike, so they read as one mane): dark and mid brown, warmer on
  // his sunlit right side
  const baseCol = (p, d) => {
    const n = noise3(p[0] * 28 + 3.1, p[1] * 28, p[2] * 28 - 1.7);
    let c = mix(COL.dark, COL.mid, smoothstep(-0.45, 0.45, n));
    c = mix(c, COL.warm, 0.5 * smoothstep(-0.15, -0.6, d[0]) * smoothstep(-0.5, 0.3, noise3(p[0] * 40 - 5, p[1] * 40, p[2] * 40)));
    return scl(c, R(0.84, 1.12));
  };
  const greyed = (c, g) => (g > 0 ? mix(c, rnd() < 0.5 ? COL.grey : COL.silver, clamp(g, 0, 0.92)) : c);
  for (const { d, p, edge } of roots) {
    const back = smoothstep(0.05, -0.75, d[2]), side = smoothstep(0.5, 0.92, Math.abs(d[0])), top = smoothstep(0.35, 0.85, d[1]);
    const front = smoothstep(0.3, 0.8, d[2]), ax = Math.abs(p[0]);
    // Keep full-length clumps out of the short sideburns.
    if (ax > 0.05 && p[1] < 0.03 && p[2] > 0.0) continue;
    // the temples, above and in front of the ears: swept straight back over the tops of the ears, close to the
    // head; on his right this is the grey streak
    const temple = p[0] < -0.045 && p[1] > -0.005 && p[1] < 0.1 && p[2] > -0.05;
    const streak = temple && p[1] > 0.03 && p[1] < 0.088 && p[2] > -0.035;
    // his left temple, the far side in the bust: swept over and behind the ear with a little lift
    const farT = p[0] > 0.04 && p[1] > -0.005 && p[1] < 0.095 && p[2] > -0.05;
    // the front hairline on his left: swept out and back over the top corner of the forehead and the temple
    const sweepL = edge && p[0] > -0.004 && p[0] <= 0.05 && p[2] > 0.0 && p[1] > 0.04;
    // the parting, a little to his left: the top is combed out to both sides, so the mane is wide, not a crest
    const sgn = p[0] < 0.012 ? -1 : 1;
    let v0, H, grav, stiff, L;
    if (farT) {
      v0 = [0.08, lerp(0.52, 0.19, smoothstep(0.02, 0.08, p[1])), -1]; H = R(0.008, 0.015); grav = R(10, 16); stiff = 0.09; L = R(0.085, 0.135);
    } else if (sweepL) {
      v0 = norm([R(0.6, 0.9), R(0.2, 0.45), -0.5]); H = R(0.008, 0.014); grav = R(6, 10); stiff = 0.08; L = R(0.1, 0.15);
    } else if (temple) {
      v0 = [0, lerp(0.6, 0.3, smoothstep(0.02, 0.08, p[1])), -1]; H = R(0.006, 0.01); grav = R(12, 18); stiff = 0.1; L = R(0.14, 0.2);
    } else {
      // combed up and back off the forehead (and over toward his right), back from the temples, down at the back
      v0 = norm([d[0] * lerp(0.55, 0.15, back) + (0.45 * sgn * top - 0.3 * front) * (1 - back), lerp(0.6, -1.3, back) - 0.25 * side * (1 - back) - 0.35 * front, lerp(-1, -0.2, back)]);
      // (body: the mane stands well off the head on top and at the front, swept up and back)
      H = R(0.6, 1.1) * lerp(lerp(0.015, 0.016, back), 0.016, front) * (d[0] < -0.3 ? 1.12 : 1) * (d[0] < 0 ? 1 + 0.6 * smoothstep(0.3, 0.75, -d[0]) * smoothstep(-0.2, 0.35, d[1]) * (1 - back) : 1) * (1 + 0.15 * top * (1 - back)) * (1 + 0.35 * Math.max(side, back));
      grav = lerp(9, 16, Math.max(side, back)) * R(0.8, 1.2); stiff = lerp(0.12, 0.04, Math.max(side, back));
      L = edge ? R(0.11, 0.17) : R(0.13, 0.22) * lerp(1, 0.85, back);
    }
    // behind and below the ears the mane stands off the head, in S-waves, the ends curling out
    const fl = R(0.014, 0.033), curl = R(0.006, 0.016) + R(0.007, 0.018) * Math.max(side, back);
    const arc = !temple && !sweepL && rnd() < 0.5 ? R(0.008, 0.016) * Math.max(top, front * 0.7) * (1 - back) : 0;
    const yEnd = R(-0.087, -0.062) - 0.022 * back;
    const path = trace(d, v0, {
      L, yEnd, grav, stiff, drift: sweepL ? 0 : 0.8 * sgn * top,
      lift: (u, dd, s) => 0.0015 + H * (1 - Math.exp(-s / 0.022)) + fl * flare(dd) + curl * smoothstep(0.7, 1, u) ** 2 + arc * Math.sin(Math.PI * Math.min(1, u * 1.6)),
    });
    if (!path) continue;
    // Start the edge clumps just under the skin, then ease them onto
    // the dilated comb surface so the roots cannot float over the brow.
    if (edge && p[2] > 0) {
      const inset = surfR(d) - surfDist(head, CC, d) + 0.002;
      path.pts = path.pts.map((q, j) => add(q, scl(d, -inset * smoothstep(0.026, 0, path.len * j / (path.pts.length - 1)))));
    }
    const hang = Math.max(side, back) * (temple ? 0.4 : 1);
    const pts = waved(path.pts, p, R(0.007, 0.012) * (0.6 + 0.4 * smoothstep(0.03, 0.1, path.len)) * (1 + 0.35 * hang), lerp(R(0.08, 0.12), R(0.08, 0.11), hang));
    // grey: the streak, and salt and pepper through the sides (more on his right) and a little on top
    // (the streak a soft lock: grey mixed through brown, its edges fading into the dark mane around it)
    const col = streak ? scl(greyed(baseCol(p, d), R(0.3, 0.62)), R(0.68, 0.98)) : baseCol(p, d);
    // salt and pepper: single grey strands through the sides (more on his right), a few on top
    const grey = streak ? 0.3 : side * (p[0] < 0 ? 0.2 : 0.14) + 0.03 + (temple ? 0.2 : 0);
    clump(pts, {
      w: (edge ? R(0.008, 0.012) : R(0.011, 0.016)) * (1 + 0.3 * front) * (farT ? 1.05 : 1), h: R(0.006, 0.009) * (streak ? 0.6 : 1), n: streak || farT || rnd() < 0.35 ? 3 : 2, col, grey,
      gold: streak ? 0 : rnd() < (d[0] < -0.2 ? 0.55 : 0.25) ? R(0.5, 0.9) : 0, tip: streak ? 1.05 : 1.15, root: edge ? 0.75 : 0.55,
      grow: 0.3 * flare(norm(sub(pts[pts.length - 1], CC))),
    });
  }
  // the forelock: dark locks from the front hairline on his right falling forward over the top of his forehead and
  // sweeping out and back to the temple, as painted (the forehead's top on that side is under hair)
  for (const { d, p, edge } of roots) {
    if (!edge || p[0] > 0.004 || p[0] < -0.05 || p[2] < 0.02 || p[1] < 0.05) continue;
    // (only a few loose strands falling, standing off the skin, lighter toward their tips)
    if (rnd() < 0.7) continue;
    for (let k = 0; k < 1; k++) {
      const v0 = norm([-1, R(-1.2, -0.6), R(0.1, 0.4)]);
      const H = R(0.007, 0.012), L = R(0.035, 0.065) * lerp(1, 0.7, smoothstep(-0.005, -0.04, p[0]));
      const path = trace(d, v0, { L, yEnd: 0.0, grav: R(2, 5), stiff: 0.05, drift: -R(6, 12), ear: false,
        lift: (u, dd, s) => 0.002 + H * (1 - Math.exp(-s / 0.015)) + 0.006 * Math.sin(Math.PI * Math.min(1, u * 1.3)) });
      if (!path) continue;
      const pts = waved(path.pts, p, R(0.003, 0.006), R(0.05, 0.08));
      strand(pts, { w: R(0.0025, 0.0045), h: 0.0012, K: 14, span: 0.6, col: mix(COL.dark, COL.mid, R(0.2, 0.9)), gold: R(0.6, 1), root: 0.7, tip: 1.35, taper: 0.15 });
    }
  }
  // fine flyaway strands on top and over his right temple, catching the light
  for (let i = 0; i < 36; i++) {
    const r0 = roots[Math.floor(rnd() * roots.length)];
    const { d } = r0;
    if (d[2] < -0.2 || d[0] > 0.3 * rnd() || (d[1] < 0.3 && !(d[0] < -0.4 && d[1] > -0.2))) { i--; continue; }
    const v0 = norm([d[0] * 0.8 + R(-0.4, 0.4), R(0.0, 0.8), -1]);
    const H = R(0.012, 0.025);
    const path = trace(d, v0, { L: R(0.06, 0.13), yEnd: -0.08, grav: R(2, 8), drift: R(-1, 1), lift: (u, dd, s) => 0.004 + H * (1 - Math.exp(-s / 0.02)) + 0.012 * u * u });
    if (path) strand(waved(path.pts, d, R(0.002, 0.004), R(0.06, 0.09)), { w: R(0.00035, 0.00072), h: 0.0004, K: 16, span: 0.15, gold: 0.45, col: mix(COL.mid, COL.blond, R(0.15, 0.5)), root: 0.8, tip: 1.05, taper: 0.1 });
  }

  // the hairline: fine short hairs lying close on the skin across the cap's edge, combed the way the locks go, so hair
  // and skin meet in strokes as painted, not along the edge of a shell
  {
    const pts0 = [];
    for (let k = 0; k < 200000 && pts0.length < 650; k++) {
      const z = R(-1, 1), a = R(-Math.PI, Math.PI), d = [Math.sqrt(1 - z * z) * Math.sin(a), z, Math.sqrt(1 - z * z) * Math.cos(a)];
      if (d[1] < -0.7 || d[2] < -0.6) continue;
      const p = add(CC, scl(d, surfR(d)));
      const b = capEdge(p);
      if (b > -0.0065 || b < -0.016 || onEar(p) || p[2] < -0.035 || p[1] < -0.005 || (Math.abs(p[0]) < 0.04 && p[1] > 0.05)) continue;
      if (pts0.some((q) => Math.hypot(...sub(q.p, p)) < 0.0024)) continue;
      pts0.push({ d, p, b });
    }
    for (const { d, p, b } of pts0) {
      const top = smoothstep(0.35, 0.85, d[1]), front = smoothstep(0.3, 0.8, d[2]);
      const v0 = norm([(p[0] < 0.012 ? -1 : 1) * (0.25 * top + 0.35 * front) + R(-0.3, 0.3), lerp(0.15, 0.6, front) - (p[1] < 0.02 ? 0.5 : 0), -1]);
      const path = trace(d, v0, { L: R(0.012, 0.028) * (b > -0.008 ? 0.7 : 1), yEnd: -0.2, grav: 0, stiff: 0.1, ear: false, lift: (u) => 0.0004 + 0.0007 * u });
      if (!path) continue;
      const g = p[0] < -0.045 && p[1] > 0.02 ? R(0.4, 0.8) : p[1] < 0.03 ? R(0.1, 0.4) : rnd() < 0.15 ? R(0.3, 0.6) : 0;
      strand(waved(path.pts, p, R(0.0005, 0.0015), R(0.03, 0.05)), { w: R(0.0008, 0.0014), h: 0.0004, K: 6, span: 0.15, col: greyed(mix(COL.dark, COL.mid, R(0.1, 0.5)), g), root: 1.0, tip: 1.1, taper: 0.0, proj: 0 });
    }
  }

  // Compress stray loops into the underlying mass before laying the
  // parting over it. Keep the lower curls loose behind the ears.
  for (let i = 0; i < P.length; i += 3) {
    const d = sub(P.slice(i, i + 3), CC), n = norm(d);
    const top = smoothstep(0.012, 0.09, P[i + 1]);
    const excess = Math.max(0, Math.hypot(...d) - surfR(n) - 0.012);
    for (let j = 0; j < 3; j++) P[i + j] -= n[j] * top * 0.66 * excess;
  }

  // Sweeps that define the portrait, in head-local millimetres. A broad
  // underlock carries a few narrower brush strokes around the same bend.
  function sweep(points, width, base, light) {
    const curve = new CatmullRomCurve3(points.map((p) => new Vector3(...p).multiplyScalar(0.001)));
    const pts = curve.getSpacedPoints(48).map((p) => p.toArray());
    const w = width * 0.001;
    strand(pts, { w, h: 0.003, col: base, K: 32, taper: 0.26, proj: 0.5 });
    for (let i = -5; i <= 5; i++) {
      const offset = (i + R(-0.5, 0.5)) * w / 11, phase = R(0, 6);
      const c = mix(base, light, R(0.04, 0.51));
      strand(pts, { w: R(0.0004, 0.00165), h: 0.0004, K: 30, col: c, root: 0.42, tip: 0.83, proj: 0.25,
        from: R(0, 0.2), to: R(0.72, 1), taper: R(0.15, 0.7),
        off: (t) => [offset * (1 - 0.55 * t) + 0.003 * Math.sin(phase + t * 8), 0.0013 + 0.0022 * Math.sin(t * 8 + phase)] });
    }
  }
  sweep([[14,79,70], [1,101,88], [-19,87,93], [-31,59,90], [-45,45,83], [-58,46,77], [-72,56,66]], 10, COL.mid, COL.blond);
  sweep([[-51,30,49], [-64,26,46], [-80,31,39], [-91,42,14], [-96,36,-19], [-94,19,-58]], 12, mix(COL.dark, COL.grey, 0.48), srgb('#cbb7a0'));
  // Neighbouring hairs interpolate between two comb lines, sharing the
  // same crest but breaking into individual strokes at the edge.
  function wave(lower, upper, warm) {
    const path = (a) => new CatmullRomCurve3(a.map((p) => new Vector3(...p).multiplyScalar(0.001))).getSpacedPoints(48);
    const lo = path(lower), hi = path(upper);
    for (let j = 0; j < 22; j++) {
      const v = (j + R(-0.25, 0.25)) / 21;
      const pts = lo.map((p, k) => p.clone().lerp(hi[k], v).toArray());
      const crest = Math.sin(v * Math.PI);
      const lift = 0.009 * crest + R(-0.002, 0.002);
      const brown = mix(COL.deep, COL.mid, R(0.25, 0.85));
      const silver = warm === COL.silver ? Math.sin(Math.PI * v) ** 2 * R(0.04, 0.24) : 0;
      const tint = mix(brown, srgb('#928675'), silver);
      const phase = j * 3.7;
      const offset = (t) => [
        0.007 * Math.sin(13 * t + v * 6) + 0.0019 * Math.sin(15 * t + phase),
        (lift + 0.008 * Math.cos(17 * t + v * 12)) * Math.sin(t * Math.PI),
      ];
      strand(pts, { w: R(0.005, 0.009), h: 0.0012, K: 26, col: tint, off: offset, to: R(0.81, 1), taper: 0.56, proj: 0.23 });
      const shine = mix(tint, warm, R(0.03, 0.34) * crest);
      strand(pts, { w: R(0.0005, 0.0015), h: 0.0004, K: 22, col: shine, from: R(0, 0.24), to: R(0.67, 1), proj: 0.1,
        off: (t) => [offset(t)[0] + 0.001 * Math.cos(t * 16 + j), offset(t)[1] + 0.0015 + 0.002 * Math.sin(19 * t + phase)] });
    }
  }
  wave([[14,77,72],[1,93,91],[-24,102,97],[-56,78,83],[-82,75,55],[-104,94,14],[-110,58,-33]],
       [[24,92,50],[12,121,69],[-18,147,65],[-47,126,55],[-75,125,37],[-100,110,-9],[-92,62,-66]], COL.blond);
  wave([[-23,75,77],[-43,68,81],[-65,57,62],[-89,53,43],[-107,77,19],[-110,57,-28]],
       [[-11,98,74],[-35,94,88],[-64,83,76],[-88,74,45],[-101,78,-2],[-91,53,-50]], COL.gold);
  wave([[21,71,73],[43,89,78],[69,75,65],[83,52,52],[99,37,12],[89,5,-39]],
       [[14,91,54],[39,119,63],[69,106,43],[88,81,18],[96,59,-36],[87,35,-76]], COL.warm);

  wave([[-56,32,42],[-73,23,41],[-89,23,16],[-97,37,-10],[-97,29,-37],[-99,9,-71]],
       [[-45,51,62],[-66,44,61],[-87,43,43],[-98,56,3],[-104,47,-38],[-99,35,-72]], COL.silver);
  sweep([[-54,35,54],[-71,28,49],[-87,29,30],[-99,41,-1],[-105,40,-27],[-98,20,-53]], 9, COL.dark, srgb('#c1ae92'));
  sweep([[-64,13,23],[-75,8,17],[-84,10,-8],[-95,21,-22],[-103,13,-52]], 9, COL.dark, COL.silver);

  sweep([[-67,23,26],[-78,16,18],[-87,19,1],[-101,31,-25],[-108,32,-56],[-106,6,-83]], 16, COL.mid, COL.silver);
  sweep([[-79,18,3],[-86,10,-10],[-87,1,-30],[-97,-8,-61],[-94,-20,-83]], 14, COL.dark, COL.blond);
  // Fill the gap behind each ear with a loose turn toward the nape.
  for (const side of [-1, 1]) {
    const turn = (path) => path.map(([x, y, z]) => [side * x, y, z]);
    wave(turn([[78,10,-15],[90,0,-43],[100,-17,-58],[96,-43,-81],[77,-78,-94]]),
         turn([[80,47,-22],[100,32,-41],[110,14,-63],[104,-11,-94],[82,-58,-116]]), COL.warm);
  }
  // Vary the silver through the temple fan. Its fibres split below the
  // forelock, some turning out over the ear and some down into the sideburn.
  sweep([[-44,54,62],[-59,42,63],[-75,37,58],[-97,49,39],[-109,60,12],[-116,49,-24]], 8, COL.mid, COL.grey);
  sweep([[-58,33,38],[-70,24,42],[-87,21,31],[-105,33,12],[-109,43,-16]], 5, COL.dark, COL.silver);
  sweep([[-37,66,71],[-56,51,73],[-80,53,65],[-93,61,40],[-107,56,13]], 6, COL.dark, COL.blond);
  // Loose outer curls turn across the comb lines and lift off the crest.
  sweep([[5,95,78],[-5,127,91],[-34,134,89],[-62,105,78],[-85,100,64],[-108,115,30]], 15, COL.mid, COL.blond);
  sweep([[-16,127,73],[-42,136,68],[-74,126,50],[-104,100,23],[-120,106,13]], 12, COL.dark, COL.gold);
  sweep([[-23,84,92],[-43,69,93],[-74,78,77],[-96,73,54],[-113,88,38]], 12, COL.mid, COL.gold);
  sweep([[27,88,61],[49,105,82],[75,83,73],[90,60,58],[85,38,62]], 14, COL.mid, COL.blond);
  sweep([[-65,52,45],[-90,61,52],[-109,51,38],[-121,36,13],[-116,26,25]], 9, COL.mid, COL.gold);
  sweep([[-62,26,31],[-70,18,32],[-83,17,16],[-99,28,-6],[-106,23,-31]], 6, COL.dark, COL.silver);
  sweep([[-79,17,-12],[-85,4,-39],[-93,-14,-55],[-90,-40,-59],[-93,-52,-86]], 21, COL.dark, COL.warm);
  sweep([[-84,12,-24],[-90,-2,-49],[-102,-21,-56],[-105,-27,-82],[-103,-15,-93]], 14, COL.mid, COL.blond);
  sweep([[62,45,34],[75,24,31],[83,16,15],[85,8,-12],[92,-1,-40]], 12, COL.dark, COL.grey);
  // The halo breaks away from the painted crest in short, irregular wisps.
  const halo = new CatmullRomCurve3([
    [14,91,61],[5,124,78],[-24,141,62],[-51,122,61],[-77,110,42],[-101,90,-4],[-98,68,-38],
  ].map((p) => new Vector3(...p).multiplyScalar(0.001))).getSpacedPoints(48).map((p) => p.toArray());
  for (let j = 0; j < 32; j++) {
    const t = R(-1, 1), h = R(0, 0.008);
    strand(halo, { w: R(0.0003, 0.0011), h: 0.0002, K: 25, gold: 0.5, col: mix(COL.mid, COL.blond, R(0.1, 0.67)),
      off: (u) => [t * 0.012 + 0.004 * Math.sin(u * 12 + j), h * Math.sin(u * 11 + j) - 0.003], from: R(0, 0.32), to: R(0.6, 1), proj: 0.18 });
  }
  // Fine hairs emerge at the actual skin surface ahead of the thicker
  // locks. The main comb uses an expanded head to clear the ears.
  for (let i = 0; i < 260; i++) {
    const az = R(-1.18, 1.18), side = az < 0.1 ? -1 : 1;
    const dir = [Math.sin(az), 0, Math.cos(az)];
    const y = 0.075 - 0.049 * smoothstep(0.19, 1.27, Math.abs(az)) + R(-0.004, 0.004);
    const p = add([0, y, CC[2]], scl(dir, surfDist(head, [0, y, CC[2]], dir)));
    const d = norm(sub(p, CC)), lift = Math.hypot(...sub(p, CC)) - surfR(d);
    const path = trace(d, [0.5 * side, R(0.38, 1), -0.85], { L: R(0.018, 0.04), yEnd: -0.05, grav: 0,
      lift: (u) => lerp(lift, 0.01, smoothstep(0, 0.85, u)) }, 8);
    if (!path) continue;
    strand(path.pts, { w: R(0.00014, 0.0005), h: 0.0001, K: 7, col: mix(COL.mid, COL.warm, rnd()),
      root: 2.3, span: 0.28, taper: 0.52, proj: 0 });
  }
  // The part rolls forward into a split curl. A few ends double back
  // over the larger waves, breaking the parallel ridges on the crown.
  sweep([[18,74,62],[11,95,82],[-4,104,90],[-23,89,100],[-39,61,95],[-58,48,84],[-77,58,61]], 7, COL.dark, COL.warm);
  sweep([[20,80,71],[12,99,81],[-7,109,92],[-27,93,96],[-48,71,94],[-72,69,80],[-90,83,65]], 11, COL.mid, COL.blond);
  sweep([[16,79,68],[15,102,77],[-2,123,83],[-30,110,98],[-58,91,85],[-79,96,76],[-87,109,69]], 10, COL.mid, COL.gold);
  sweep([[-8,104,90],[-29,88,100],[-43,61,98],[-57,56,90],[-67,61,89]], 3, COL.dark, COL.warm);
  sweep([[2,107,68],[-19,124,80],[-49,113,88],[-79,113,65],[-91,128,53],[-84,134,55]], 8, COL.mid, COL.gold);
  sweep([[-38,80,79],[-69,67,81],[-97,80,64],[-110,96,49],[-108,106,39]], 6, COL.mid, COL.blond);
  sweep([[19,69,64],[31,93,82],[53,94,86],[73,73,76],[81,43,65],[94,32,51],[105,39,44]], 10, COL.mid, COL.blond);
  sweep([[43,87,81],[64,68,86],[74,44,77],[71,30,71],[75,22,68]], 4, COL.mid, COL.warm);

  // Narrow sideburns follow the cheek surface, in front of the ear.
  // Long outer wisps merge with the swept hair above the temples.
  for (const side of [-1, 1]) {
    for (let j = 0; j < 46; j++) {
      const v = j / 45, phase = R(0, 6), length = R(0.027, 0.054) - 0.009 * v ** 3;
      const pts = [];
      for (let k = 0; k <= 12; k++) {
        const t = k / 12;
        const y = 0.034 - length * t;
        const z = 0.014 + 0.022 * v + 0.009 * Math.cos(t * 4.6) + 0.004 * Math.sin(phase + 6 * t);
        const x = surfDist(head, [0, y, z], [side, 0, 0]);
        const rise = 0.001 + (0.013 + 0.003 * Math.cos(phase)) * (1 - t) ** 2;
        pts.push([side * (x + rise), y, z]);
      }
      const brown = mix(COL.dark, COL.mid, rnd());
      strand(pts, { w: R(0.00034, 0.0021), h: 0.0002, K: 12, taper: R(0.08, 0.31), proj: 0.22,
        col: mix(brown, COL.silver, side < 0 ? R(0.01, 0.41) : R(0.04, 0.28)), tip: 1.08 });
    }
  }
  // Arch over the forehead from the skin up to the part, then bend
  // outward into the two main waves. Stagger the roots along the brow.
  for (let j = 0; j < 118; j++) {
    const x = R(-0.034, 0.058), side = x < 0.017 ? -1 : 1;
    const edge = smoothstep(0.011, 0.058, Math.abs(x));
    const y = 0.075 - 0.017 * edge - 0.002 * Math.exp(-(((x - 0.017) / 0.01) ** 2)) + R(-0.003, 0.004);
    const z = surfDist(head, [x, y, 0], [0, 0, 1]);
    const lift = R(0.014, 0.029) - 0.006 * edge;
    const curl = R(0.018, 0.035) * side;
    const pts = new CatmullRomCurve3([
      new Vector3(x, y, z - 0.001),
      new Vector3(x + 0.13 * curl, y + 0.51 * lift, z + 0.002),
      new Vector3(x + 0.52 * curl, y + lift, z + 0.006),
      new Vector3(x + curl, y + 0.92 * lift, z + 0.005),
      new Vector3(x + 1.5 * curl, y + 0.4 * lift, z - 0.012),
    ]).getSpacedPoints(14).map((p) => p.toArray());
    strand(pts, { w: R(0.00025, 0.00128), h: 0.0002, K: 14, root: 0.68, tip: 0.72, taper: 0.46,
      col: mix(COL.dark, COL.warm, R(0.03, 0.36)), proj: 0.12 });
  }
  // Loose hair folds behind the ear, in front of the heavier nape.
  for (const side of [-1, 1]) {
    const mirror = (path) => path.map(([x,y,z]) => [side * x, y, z]);
    sweep(mirror([[80,29,-3],[89,18,-20],[91,-4,-29],[86,-27,-31],[82,-44,-37],[87,-64,-50],[95,-61,-65]]), 20, COL.deep, COL.mid);
    sweep(mirror([[77,26,2],[88,15,-24],[94,-5,-35],[89,-31,-38],[96,-54,-32],[91,-75,-41],[80,-89,-54]]), 16, COL.dark, COL.warm);
    sweep(mirror([[90,22,-33],[99,-2,-43],[102,-29,-44],[97,-53,-54],[106,-64,-67],[113,-54,-74]]), 13, COL.dark, COL.gold);
    sweep(mirror([[86,2,-32],[90,-21,-25],[85,-47,-23],[78,-60,-26],[75,-78,-43]]), 10, COL.deep, COL.warm);
  }
  // Let the lower edge of the silver sweep split and turn down at
  // the sideburn. Each fibre takes a slightly different route to the ear.
  for (let j = 0; j < 50; j++) {
    const v = j / 49, bend = R(-0.004, 0.004);
    const path = new CatmullRomCurve3([
      [-52,53,60],[-66,40,58],[-78,26,51],[-86,17,38],[-90,13,21],
      [-92,9,4],[-94,4,-16],
    ].map(([x,y,z], k) => {
      const t = k / 6;
      return new Vector3(x * 0.001 + 0.011 * v * t + bend * Math.sin(5 * t),
        y * 0.001 + (0.012 - 0.023 * v) * Math.sin(2.2 * t) + bend,
        z * 0.001 + 0.019 * v * t + bend);
    })).getSpacedPoints(18).map((p) => p.toArray());
    const tint = mix(COL.dark, COL.grey, R(0.01, 0.56));
    strand(path, { w: R(0.00035, 0.0025), h: 0.0003, K: 17, col: tint, root: 0.62, tip: 0.82,
      from: R(0, 0.24), to: R(0.64, 1), proj: 0.22, taper: 0.28 });
  }
  // The sun catches broken tips on the outer turns, above the grey.
  sweep([[-67,69,61],[-87,59,58],[-101,56,46],[-120,67,37],[-126,81,30]], 6, COL.mid, COL.gold);
  sweep([[-72,44,47],[-91,36,41],[-107,37,29],[-124,49,11],[-131,48,-1]], 8, COL.dark, COL.gold);
  sweep([[-85,34,21],[-103,28,14],[-121,32,2],[-132,44,8]], 5, COL.mid, COL.blond);
  sweep([[-79,87,45],[-99,83,54],[-111,89,52],[-117,101,39],[-112,110,27]], 6, COL.mid, COL.gold);
  sweep([[-98,30,-25],[-112,14,-43],[-113,-6,-45],[-101,-25,-46],[-100,-43,-53],[-116,-53,-58],[-131,-45,-64]], 16, COL.dark, COL.warm);
  sweep([[-92,12,-22],[-105,-10,-34],[-98,-38,-37],[-99,-56,-39],[-116,-63,-47],[-130,-58,-64]], 9, COL.mid, COL.blond);
  sweep([[-83,8,-21],[-89,-17,-28],[-92,-41,-32],[-83,-66,-43],[-90,-81,-55],[-104,-81,-63]], 18, COL.deep, COL.warm);
  // The shorter, shadowed side breaks outward in smaller waves.
  sweep([[46,85,70],[69,87,76],[91,71,62],[102,49,45],[109,45,28],[112,52,13]], 8, COL.mid, COL.grey);
  sweep([[69,76,58],[85,52,61],[96,36,56],[112,23,39],[116,4,24],[109,-5,18]], 12, COL.dark, COL.blond);
  sweep([[81,55,46],[92,33,50],[107,17,41],[111,-3,24],[102,-14,15]], 6, COL.mid, COL.grey);
  sweep([[87,34,14],[97,22,11],[107,9,6],[110,-12,2],[107,-29,-13],[116,-42,-28]], 12, COL.dark, COL.warm);
  // Tuck the bottom of the waves toward the nape. Keep the side silhouette
  // off the jaw even where a long wave curls forward again.
  for (let i = 0; i < P.length; i += 3) {
    const low = smoothstep(0.015, -0.085, P[i + 1]);
    const side = smoothstep(0.046, 0.096, Math.abs(P[i]));
    P[i] *= 1 - 0.18 * side * low;
    P[i + 1] += 0.017 * side * low;
    P[i + 2] -= 0.032 * side * low;
  }

  // occlusion: hair lying further out close by shades what is under it, so the gaps and the inside of the mane are
  // dark as painted and only the outer locks catch the light
  {
    const cell = 0.014, key = (x, y, z) => `${x},${y},${z}`, grid = new Map(), nv = P.length / 3;
    const rad = new Float32Array(nv);
    for (let v = 0; v < nv; v++) {
      const q = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
      rad[v] = Math.hypot(...sub(q, CC));
      const k = key(Math.floor(q[0] / cell), Math.floor(q[1] / cell), Math.floor(q[2] / cell));
      let list = grid.get(k);
      if (!list) grid.set(k, (list = []));
      list.push(v);
    }
    for (let v = 0; v < nv; v++) {
      const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2], cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
      let occ = 0;
      for (let i = -1; i <= 1; i++)
        for (let j = -1; j <= 1; j++)
          for (let k = -1; k <= 1; k++) {
            const list = grid.get(key(cx + i, cy + j, cz + k));
            if (!list) continue;
            for (const u of list) {
              if (rad[u] < rad[v] + 0.002) continue;
              const dd = Math.hypot(P[u * 3] - x, P[u * 3 + 1] - y, P[u * 3 + 2] - z);
              if (dd < cell) occ += 1 - dd / cell;
            }
          }
      const k = lerp(1, 0.68, smoothstep(0, 16, occ)); // (every ribbon vertex is there twice, front and back)
      CO[v * 3] *= k; CO[v * 3 + 1] *= k; CO[v * 3 + 2] *= k;
    }
  }
  // grey only in the streak at his right temple and a little low on the sides: the streak's locks and the grey strands
  // that reach the crown and the back go back to the mane's brown there (same lightness)
  {
    const lum = (c) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2], LM = lum(COL.mid);
    for (let v = 0; v < P.length / 3; v++) {
      const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
      const temple = smoothstep(-0.032, -0.062, x) * smoothstep(-0.071, -0.008, z);
      const height = 0.029 + 0.021 * smoothstep(0.035, 0.075, z) + 0.012 * Math.sin(75 * z + x * 42);
      const keep = Math.max(temple * smoothstep(0.043, 0.005, Math.abs(y - height)),
        0.48 * smoothstep(0.055, 0.07, Math.abs(x)) * smoothstep(0.04, 0.015, y));
      const c = [CO[v * 3], CO[v * 3 + 1], CO[v * 3 + 2]], mx = Math.max(...c), sat = mx > 0 ? (mx - Math.min(...c)) / mx : 0;
      // (saturation of the linear colours: the mane's browns are above 0.6, the greys below 0.45)
      const t = (1 - keep) * smoothstep(0.62, 0.45, sat);
      const b = mix(c, scl(COL.mid, lum(c) / LM), t);
      const silver = scl(COL.silver, 0.18 + 0.7 * lum(c) / LM);
      const variation = 0.52 + 0.42 * Math.sin(UV[v * 2 + 1] * 13);
      const amount = keep * temple * variation * smoothstep(0.095, 0.063, y);
      for (let a = 0; a < 3; a++) CO[v * 3 + a] = lerp(b[a], silver[a], amount);
    }
  }

  // cap: a thin dark layer on the scalp under the locks, its edge kept behind the hairline
  // (thinning to nothing at its edge, so skin and hair meet without a step; kept off the ears and the sideburns,
  // where the skin shows between the short hairs as painted)
  const cap = (p) => {
    const r = capEdge(p);
    const nape = 0.014 * smoothstep(-0.041, -0.084, p[2]) * smoothstep(0.084, 0.025, p[1]) * smoothstep(-0.1, -0.048, p[1]);
    return smax(smax(head(p) - lerp(0.0003, 0.0035 + nape, smoothstep(0.006, 0.022, -r)), r, 0.003), -capOff(p), 0.004);
  };
  const capRaw = sdfMesh(cap, [-0.112, -0.106, -0.148], [0.112, 0.14, 0.12], 0.002, { targetTris: 7200, maxError: 0.003 });
  const capCol = [], capUV = [];
  for (let i = 0; i < capRaw.positions.length; i += 3) {
    const p = [capRaw.positions[i], capRaw.positions[i + 1], capRaw.positions[i + 2]];
    // (thin hair over skin toward its edge, so the cap never ends in a hard dark line on the skin)
    const b = capEdge(p);
    // (and as flat-lying hair, not a dark helmet: mid to dark brown in broad patches)
    // (mid brown like the ribbons over it, grey under the streak: the gaps between locks are not black)
    let hc = mix(COL.dark, COL.mid, 0.35 + 0.55 * smoothstep(-0.4, 0.5, noise3(p[0] * 30 + 3.1, p[1] * 30, p[2] * 30 - 1.7)));
    if (p[0] < -0.045 && p[1] > 0.03 && p[1] < 0.088 && p[2] > -0.035) hc = mix(hc, COL.grey, 0.3);
    capCol.push(...mix(srgb('#4A3426'), hc, smoothstep(0.0, 0.01, -b)));
    // (in the strand map's opaque middle: the cap has no cut-out edge)
    capUV.push(0.5 + 0.1 * clamp(Math.atan2(p[0], p[1] + 0.2) / 1.2, -1, 1), Math.atan2(-p[2], p[1] + 0.2) * 2.2);
    // (its last few millimetres sink under the skin, where it has the skin's colour (src/pell.js): no rim of its own)
    const sink = 0.002 * smoothstep(-0.007, -0.002, b), dn = norm(sub(p, CC));
    for (let a = 0; a < 3; a++) capRaw.positions[i + a] -= dn[a] * sink;
  }
  const toWorld = (q) => [q[0] * HS + HC[0], q[1] * HS + HC[1], q[2] * HS + HC[2]];
  const locks = mapPoints({ positions: P, indices: I }, toWorld);
  locks.colors = CO; locks.uvs = UV; locks.projW = PJ;
  const capW = mapPoints({ positions: Array.from(capRaw.positions), indices: capRaw.indices }, toWorld);
  capW.colors = capCol; capW.uvs = capUV;
  return { locks, cap: capW, simplify: (g) => simplifyHair(g, ribbons) };
}

// Reduce the painted ribbons in pairs. Each quad in strand() has six front
// indices followed by six back indices. Reuse the same collapses on both
// sides to avoid cracks while retaining each side's colours and normals.
function simplifyHair(g, ribbons) {
  const { position, uv, color } = g.attributes, indices = g.index.array;
  const front = new Uint32Array(indices.length / 2), back = new Uint32Array(position.count);
  const lock = new Uint8Array(position.count), paint = new Float32Array(position.count * 5);
  const metric = new Float32Array(position.array.length);
  for (let i = 0; i < indices.length; i += 12) front.set(indices.subarray(i, i + 6), i / 2);
  for (const [root, end] of ribbons) {
    // Increase the error cost of straightening a highlighted curl. Only
    // the simplifier sees these scaled coordinates, never the renderer.
    const peak = Math.max(...color.array.subarray(root * 3, end * 3));
    const scale = 1 + 2.7 * smoothstep(0.12, 0.62, peak);
    // Pin a point and the width just inside each end. Otherwise the
    // simplifier clips tapered tips and drops the fine hairline entirely.
    lock[root + 1] = lock[root + 3] = lock[root + 5] = 1;
    lock[end - 2] = lock[end - 4] = lock[end - 6] = 1;
    for (let v = root; v < end; v++) {
      back[v] = v + end - root;
      for (let k = 0; k < 3; k++) metric[v * 3 + k] = (position.array[v * 3 + k] - HC[k]) * scale;
      paint.set(uv.array.subarray(v * 2, v * 2 + 2), v * 5);
      paint.set(color.array.subarray(v * 3, v * 3 + 3), v * 5 + 2);
    }
  }
  // Sparse excludes the coincident back vertices from seam detection.
  const [reduced] = MeshoptSimplifier.simplifyWithAttributes(front, metric, 3,
    paint, 5, [0.005, 0.002, 0.006, 0.006, 0.006], lock, 44000 * 3, 0.01, ['Sparse']);
  const both = new Uint32Array(reduced.length * 2);
  both.set(reduced);
  for (let i = 0; i < reduced.length; i++) both[both.length - 1 - i] = back[reduced[i]];
  const [remap, count] = MeshoptSimplifier.compactMesh(both);
  for (const [name, attr] of Object.entries(g.attributes)) {
    const data = compactAttribute(attr.array, attr.itemSize, remap, count);
    g.setAttribute(name, new attr.constructor(data, attr.itemSize));
  }
  g.setIndex(Array.from(both));
}
