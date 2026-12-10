// Pell's head, neck, hair, eyes, eyelids. Modelled in head-local space (origin HC), metres.
import { sphere, ellipsoid, roundCone, roundBox, union, subtract, smin, smax, smoothstep, clamp, fbm, noise3, lerp } from './sdf.js';
import { srgb, mix, sdfMesh, mapPoints, grid, orient } from './geo.js';

export const HC = [0, 1.666, 0.004]; // head centre in world
export const HS = 0.95; // overall head scale
export const FACE_SPAN = 0.24; // metres covered by the painted face texture

const C = {
  skin: srgb('#B07A55'), skinRed: srgb('#B46A50'), skinDark: srgb('#7E5238'), skinLight: srgb('#C08A62'),
  lip: srgb('#93604C'), mouth: srgb('#3A2218'), brow: srgb('#3A2A1E'),
  beardDark: srgb('#45301F'), beardGrey: srgb('#9A9488'), scar: srgb('#CC9A84'), scarRim: srgb('#9A6048'),
  hair: srgb('#4E3828'), hairDark: srgb('#33241A'), hairGrey: srgb('#9A9488'),
  eyeWhite: srgb('#A99886'), iris: srgb('#3A2618'), pupil: srgb('#120A06'),
};
export const HEAD_COLORS = C;

// mouth line (wry half-smile; Pell's left corner = +x higher)
export const mouthY = (x) => -0.0625 + (x > 0 ? 0.011 : 0.004) * Math.min(1, (x / 0.024) ** 2) + (x > 0 ? 0.001 : 0) * (x / 0.024);
export const EYE = { x: 0.0325, y: 0.0125, z: 0.0705, r: 0.0118 };

function seg2(x, y, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy), 0, 1);
  return Math.hypot(x - ax - dx * t, y - ay - dy * t);
}

// beard density 0..1 (local coords)
export function beardMask(p) {
  const [x, y, z] = p;
  const ax = Math.abs(x);
  if (z < -0.035) return 0;
  const n = fbm(x * 260, y * 260, z * 260, 2);
  // cheek boundary
  const top = lerp(-0.05, -0.002, smoothstep(0.028, 0.068, ax));
  let m = smoothstep(top + 0.004, top - 0.006, y + n * 0.004);
  // keep upper neck/throat lightly stubbled
  m *= smoothstep(-0.165, -0.125, y);
  // moustache
  const ym = mouthY(x);
  const mous = (ax < 0.031 ? 1 : smoothstep(0.036, 0.031, ax)) * smoothstep(ym + 0.0025, ym + 0.006, y) * smoothstep(-0.036, -0.041, y) * (z > 0.06 ? 1 : 0);
  // lips are bare
  const lip = smoothstep(0.026, 0.02, ax) * smoothstep(ym + 0.005, ym + 0.002, y) * smoothstep(ym - 0.012, ym - 0.008, y);
  m = Math.max(m, mous) * (1 - lip);
  // soul patch gap is filled (goatee-ish heavier on chin)
  return clamp(m, 0, 1);
}

export function headSDF() {
  const rotX = (a) => [[1, 0, 0], [0, Math.cos(a), Math.sin(a)], [0, -Math.sin(a), Math.cos(a)]];
  const cranium = ellipsoid([0, 0.03, -0.016], [0.071, 0.097, 0.097]);
  const occiput = ellipsoid([0, 0.0, -0.04], [0.064, 0.075, 0.07]);
  // long, angular face block (slightly tilted back at the top)
  const face = roundBox([0, -0.022, 0.04], [0.05, 0.072, 0.042], 0.03, rotX(-0.12));
  const temples = roundBox([0, 0.045, 0.026], [0.056, 0.04, 0.05], 0.035);
  const jawLine = (s) => roundCone([s * 0.054, -0.062, -0.012], [s * 0.017, -0.107, 0.069], 0.013, 0.011);
  const chin = roundBox([0, -0.107, 0.072], [0.017, 0.013, 0.012], 0.0095);
  const cheek = (s) => ellipsoid([s * 0.048, 0.0, 0.055], [0.02, 0.011, 0.021]);
  const brow = (s) => ellipsoid([s * 0.029, 0.036, 0.08], [0.028, 0.0095, 0.013]);
  const noseBridge = roundCone([0, 0.03, 0.093], [0, -0.019, 0.1165], 0.0062, 0.0092);
  const noseTip = sphere([0, -0.0235, 0.1125], 0.0108);
  const ala = (s) => ellipsoid([s * 0.0122, -0.0295, 0.1005], [0.0078, 0.007, 0.0082]);
  const muzzle = ellipsoid([0, -0.058, 0.066], [0.03, 0.028, 0.027]);
  const smileCheek = ellipsoid([0.034, -0.045, 0.077], [0.014, 0.012, 0.012]);
  const smileCheekR = ellipsoid([-0.032, -0.05, 0.076], [0.01, 0.01, 0.009]);
  const upperLip = ellipsoid([0, -0.0565, 0.089], [0.02, 0.0048, 0.0062]);
  const lowerLip = ellipsoid([0, -0.0685, 0.0855], [0.016, 0.0045, 0.006]);
  const ear = (s) => ellipsoid([s * 0.074, 0.0, -0.014], [0.011, 0.029, 0.018]);
  const neck = roundCone([0, -0.045, -0.03], [0, -0.215, -0.022], 0.05, 0.057);
  const adam = ellipsoid([0, -0.128, 0.027], [0.011, 0.015, 0.011]);

  const base = union(0.03, cranium, occiput, temples, face);
  const jaw = union(0.012, jawLine(1), jawLine(-1), chin);
  const details = union(0.014, cheek(1), cheek(-1), brow(1), brow(-1), muzzle, smileCheek, smileCheekR);
  const nose = union(0.006, noseBridge, noseTip, ala(1), ala(-1));
  const lips = union(0.004, upperLip, lowerLip);
  const eyeSocket = (s) => ellipsoid([s * EYE.x, EYE.y + 0.002, 0.095], [0.019, 0.0125, 0.0095]);
  const tilt = (s) => { const a = 0.12 * s; return [[Math.cos(a), Math.sin(a), 0], [-Math.sin(a), Math.cos(a), 0], [0, 0, 1]]; };
  const almond = (s) => {
    const R = tilt(s), c = [s * EYE.x, EYE.y, 0.086];
    return (p) => {
      const q = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
      const l = [R[0][0] * q[0] + R[0][1] * q[1], R[1][0] * q[0] + R[1][1] * q[1], q[2]];
      return ellipsoid([0, 0, 0], [0.0135, 0.0082, 0.012])(l);
    };
  };
  const cheekHollow = (s) => ellipsoid([s * 0.048, -0.04, 0.066], [0.012, 0.015, 0.01]);
  const lipCleft = roundCone([0, -0.0625, 0.1], [0, -0.0625, 0.08], 0.001, 0.001);
  return (p) => {
    let d = smin(base(p), jaw(p), 0.025);
    d = smin(d, details(p), 0.012);
    d = smin(d, nose(p), 0.008);
    d = smin(d, lips(p), 0.004);
    d = smin(d, ear(1)(p), 0.008);
    d = smin(d, ear(-1)(p), 0.008);
    d = smin(d, neck(p), 0.03);
    d = smin(d, adam(p), 0.012);
    // lip parting line
    {
      const ax = Math.abs(p[0]);
      const dl = Math.hypot(Math.max(ax - 0.022, 0), p[1] - mouthY(p[0]));
      d = smax(d, -Math.max(dl - 0.0007, 0.08 - p[2]), 0.0012);
    }
    for (const s of [1, -1]) {
      d = smax(d, -eyeSocket(s)(p), 0.008);
      d = smax(d, -almond(s)(p), 0.0025);
      d = smax(d, -cheekHollow(s)(p), 0.016);
    }
    // stubble-plus beard volume (smooth mask so the field stays well-behaved)
    const bm = beardVolume(p);
    if (bm > 0) d -= 0.0026 * bm;
    return d;
  };
}

// smooth, broad version of the beard mask for geometry
function beardVolume(p) {
  const [x, y, z] = p;
  const ax = Math.abs(x);
  if (z < -0.04) return 0;
  const top = lerp(-0.05, -0.004, smoothstep(0.026, 0.07, ax));
  let m = smoothstep(top + 0.012, top - 0.012, y) * smoothstep(-0.16, -0.12, y);
  const ym = mouthY(x);
  const mous = smoothstep(0.038, 0.026, ax) * smoothstep(ym + 0.001, ym + 0.006, y) * smoothstep(-0.034, -0.042, y) * smoothstep(0.05, 0.075, z);
  const lip = smoothstep(0.028, 0.016, ax) * smoothstep(ym + 0.004, ym + 0.0, y) * smoothstep(ym - 0.016, ym - 0.008, y);
  return clamp(Math.max(m, mous * 1.3) * (1 - lip), 0, 1.3);
}

export function headColor(p) {
  const [x, y, z] = p;
  const ax = Math.abs(x);
  let c = C.skin;
  const n = fbm(x * 90, y * 90, z * 90, 3);
  c = mix(c, n > 0 ? C.skinLight : C.skinDark, Math.abs(n) * 0.35);
  // ruddier nose, cheeks, ears
  const red = Math.max(
    smoothstep(0.03, 0.0, Math.hypot(x, y + 0.015, (z - 0.11) * 0.7)),
    smoothstep(0.025, 0.0, Math.hypot(ax - 0.045, y + 0.015)) * (z > 0.04 ? 1 : 0),
    smoothstep(0.02, 0.0, Math.abs(ax - 0.076)) * smoothstep(0.035, 0.02, Math.abs(y)),
  );
  c = mix(c, C.skinRed, red * 0.5);
  if (z > 0.03) {
    // eye sockets / under brow shadow
    const eo = Math.hypot((ax - EYE.x) / 0.024, (y - EYE.y - 0.002) / 0.017);
    c = mix(c, C.skinDark, smoothstep(1.2, 0.5, eo) * 0.4);
    // brows: heavy, slightly arched
    const bx = (ax - 0.008) / 0.05;
    if (bx > -0.1 && bx < 1.08) {
      const by = 0.031 + 0.006 * Math.sin(Math.PI * clamp(bx * 0.85 + 0.05, 0, 1)) - 0.002 * bx;
      const th = 0.0052 * (1 - 0.45 * bx);
      const dd = Math.abs(y - by);
      const bn = noise3(x * 900, y * 900, 3);
      c = mix(c, mix(C.brow, C.beardGrey, bn > 0.55 ? 0.6 : 0), smoothstep(th, th * 0.4, dd) * 0.95);
    }
    // lips & mouth line
    const ym = mouthY(x);
    if (ax < 0.026) {
      const lip = smoothstep(0.026, 0.018, ax) * smoothstep(ym + 0.006, ym + 0.003, y) * smoothstep(ym - 0.013, ym - 0.008, y);
      c = mix(c, C.lip, lip * 0.45);
    }
  }
  // beard (salt & pepper; moustache darker, chin greyer)
  const bm = beardMask(p);
  if (bm > 0) {
    const stip = noise3(x * 700, y * 700, z * 700);
    let grey = 0.35 + 0.45 * smoothstep(-0.07, -0.11, y) + 0.25 * stip;
    const ym = mouthY(x);
    if (y > ym && y < -0.036 && ax < 0.034) grey = 0.12 + 0.15 * stip; // moustache
    const bc = mix(C.beardDark, C.beardGrey, clamp(grey, 0, 1));
    c = mix(c, bc, bm * (0.72 + 0.25 * stip));
  }
  return c;
}

export function buildHead() {
  const f = headSDF();
  const scaled = (p) => f([p[0] / HS, p[1] / HS, p[2] / HS]) * HS;
  const raw = sdfMesh(scaled, [-0.1, -0.215, -0.13], [0.1, 0.14, 0.135], 0.0028, { targetTris: 16000, maxError: 0.004 });
  const world = mapPoints(raw, (q) => [q[0] + HC[0], q[1] + HC[1], q[2] + HC[2]]);
  const color = (p) => headColor([(p[0] - HC[0]) / HS, (p[1] - HC[1]) / HS, (p[2] - HC[2]) / HS]);
  const sdf = (p) => scaled([p[0] - HC[0], p[1] - HC[1], p[2] - HC[2]]);
  // front planar projection for the painted face; back-facing facets use a plain corner of the map
  const uvFn = (p, n) => {
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    if (n[2] / l < 0.3 || (p[1] - HC[1]) / HS < -0.135) return [0.06 + (p[2] - HC[2]) * 0.3, 0.06 + (p[1] - HC[1]) * 0.15]; // plain corner
    return [0.5 + (p[0] - HC[0]) / HS / FACE_SPAN, 0.5 + (p[1] - HC[1]) / HS / FACE_SPAN];
  };
  return { raw: world, color, sdf, uvFn };
}

// ---------- hair ----------
export function hairSDF() {
  // skull-hugging base; distinct locks on top define the silhouette
  const CC = [0, 0.03, -0.016];
  const cap = ellipsoid(CC, [0.075, 0.104, 0.105]);
  const R = [0.08, 0.106, 0.107];
  const onCap = (x, ang, lift) => {
    const k = Math.sqrt(Math.max(0.05, 1 - (x / (R[0] + 0.012)) ** 2));
    return [x, CC[1] + Math.sin(ang) * (R[1] * k + lift), CC[2] + Math.cos(ang) * (R[2] * k + lift)];
  };
  const locks = [];
  const lock = (pts, r0, r1) => {
    for (let k = 0; k < pts.length - 1; k++) locks.push(roundCone(pts[k], pts[k + 1], lerp(r0, r1, k / (pts.length - 1)), lerp(r0, r1, (k + 1) / (pts.length - 1))));
  };
  // top: swept up off the forehead and back over the crown, wavy
  for (let i = 0; i < 9; i++) {
    const s = (i / 8) * 2 - 1;
    const pts = [];
    for (let k = 0; k <= 7; k++) {
      const t = k / 7;
      const ang = lerp(0.95, 3.6, t);
      const x = s * 0.05 * (1 + 0.15 * t) + 0.006 * Math.sin(t * 7 + i * 2.1);
      const lift = 0.004 + 0.024 * (1 - t) ** 1.5 * (1 - 0.45 * Math.abs(s)) + 0.004 * Math.sin(t * 9 + i);
      pts.push(onCap(x, ang, lift));
    }
    lock(pts, 0.021, 0.014);
  }
  // sides: from the temples back over the tops of the ears, ends flicking out behind
  for (const sd of [1, -1])
    for (let i = 0; i < 4; i++) {
      const y0 = 0.085 - i * 0.026;
      const pts = [
        [sd * 0.062, y0, 0.048 - i * 0.01],
        [sd * 0.07, y0 - 0.012, 0.0 - i * 0.008],
        [sd * 0.072, y0 - 0.028, -0.055],
        [sd * (0.076 + 0.005 * (i % 2)), y0 - 0.04, -0.09],
      ];
      lock(pts, 0.014, 0.009);
    }
  // back: crown down to the nape, ends curling out
  for (let i = 0; i < 6; i++) {
    const x = (i - 2.5) * 0.024;
    lock([[x, 0.07, -0.11], [x * 1.05, 0.0, -0.118], [x * 1.12, -0.045, -0.1], [x * 1.25, -0.062, -0.082]], 0.017, 0.007);
  }
  const lockF = union(0.014, ...locks);
  const mass = (p) => smin(cap(p), lockF(p), 0.016);
  return (p) => {
    const [x, y, z] = p;
    const ax = Math.abs(x);
    let d = mass(p) - 0.0025 * fbm(x * 90 + 3, y * 60, z * 90, 2);
    // expose the face: cut in front of the hairline (swept back, dropping into the sideburns)
    const hl = 0.096 - 0.012 * smoothstep(0.02, 0.06, ax) - 0.07 * smoothstep(0.054, 0.074, ax);
    const zz = 0.045 - 0.03 * smoothstep(0.05, 0.08, ax);
    // locks lifted above the hairline survive the cut
    const R2 = Math.max(zz - z, y - hl - 0.012 * smoothstep(0.08, 0.1, z));
    d = smax(d, -R2, 0.01);
    return smax(d, -(y + 0.07), 0.01);
  };
}

export function hairColor(p) {
  const [x, y, z] = p;
  const ax = Math.abs(x);
  const n = fbm(x * 70, y * 30, z * 70, 2);
  let c = mix(C.hair, C.hairDark, smoothstep(0.0, 0.5, -n) * 0.6);
  // grey: strongest at the temples and above the ears, streaks running back through the waves
  const temple = smoothstep(0.035, 0.07, ax) * smoothstep(0.13, 0.0, y) * smoothstep(-0.09, 0.02, z);
  const streak = smoothstep(0.35, 0.7, noise3(x * 90, y * 6 + 2, z * 14)) * (0.45 + 0.55 * smoothstep(0.02, 0.06, ax));
  c = mix(c, C.hairGrey, clamp(temple * 0.9 + streak * 0.75, 0, 0.92));
  // warm sunlit tips on the upward-facing waves
  c = mix(c, srgb('#8A6040'), smoothstep(0.15, 0.55, n) * 0.6);
  return c;
}

export function buildHair() {
  const f = hairSDF();
  const scaled = (p) => f([p[0] / HS, p[1] / HS, p[2] / HS]) * HS;
  const raw = sdfMesh(scaled, [-0.12, -0.085, -0.16], [0.12, 0.16, 0.14], 0.0038, { targetTris: 12000, maxError: 0.004 });
  const world = mapPoints(raw, (q) => [q[0] + HC[0], q[1] + HC[1], q[2] + HC[2]]);
  const sdf = (p) => scaled([p[0] - HC[0], p[1] - HC[1], p[2] - HC[2]]);
  return { raw: world, sdf, color: (p) => hairColor([(p[0] - HC[0]) / HS, (p[1] - HC[1]) / HS, (p[2] - HC[2]) / HS]) };
}

// ---------- eyes & lids ----------
const eyeCenter = (s) => [HC[0] + s * EYE.x * HS, HC[1] + EYE.y * HS, HC[2] + EYE.z * HS];

export function buildEye(s) {
  // sphere with pole on +Z so iris rings are concentric
  const r = EYE.r * HS, c = eyeCenter(s);
  const g = grid(28, 18, (u, v) => {
    const th = v * Math.PI, ph = u * Math.PI * 2;
    return [c[0] + r * Math.sin(th) * Math.cos(ph), c[1] + r * Math.sin(th) * Math.sin(ph), c[2] + r * Math.cos(th)];
  }, { closedU: true });
  orient(g, () => c);
  const color = (p) => {
    const dz = (p[2] - c[2]) / r;
    const ang = Math.acos(clamp(dz, -1, 1));
    if (ang < 0.24) return C.pupil;
    if (ang < 0.64) return mix(C.iris, srgb('#5A3A22'), noise3(p[0] * 3000, p[1] * 3000, 1) * 0.5 + 0.2);
    return C.eyeWhite;
  };
  return { raw: g, color, center: c };
}

// lid caps. upperEdge / lowerEdge: elevation (rad) of the lid edge from the eye's horizontal
export function buildLids(s, upperEdge, lowerEdge) {
  const r = EYE.r * HS * 1.06, c = eyeCenter(s);
  const lid = (from, to) =>
    grid(16, 6, (u, v) => {
      const ph = lerp(-1.25, 1.25, u) * s; // horizontal angle from forward
      const outer = (ph * s + 1.25) / 2.5; // 0 inner corner .. 1 outer corner
      let el = lerp(from, to(outer), v);
      return [c[0] + r * Math.sin(ph) * Math.cos(el), c[1] + r * Math.sin(el), c[2] + r * Math.cos(ph) * Math.cos(el)];
    });
  // edge shape: slight droop toward the outer corner on the upper lid, lifted lower lid (amused squint)
  const up = lid(1.45, (o) => upperEdge - 0.08 * o + 0.05 * Math.sin(o * Math.PI));
  const lo = lid(-1.3, (o) => lowerEdge + 0.08 * Math.sin(o * Math.PI) * 0.5);
  orient(up, () => c);
  orient(lo, () => c);
  return { up, lo, center: c, r };
}
function flipRaw(g) {
  for (let i = 0; i < g.indices.length; i += 3) {
    const t = g.indices[i + 1]; g.indices[i + 1] = g.indices[i + 2]; g.indices[i + 2] = t;
  }
}
export function lidColor(center, r, upperEdge, lowerEdge) {
  return (p) => {
    const el = Math.asin(clamp((p[1] - center[1]) / r, -1, 1));
    const lash = Math.max(smoothstep(upperEdge + 0.16, upperEdge + 0.02, el), smoothstep(lowerEdge - 0.1, lowerEdge - 0.01, el) * 0.6);
    const base = mix(C.skin, C.skinDark, 0.3);
    return mix(base, srgb('#24160E'), lash);
  };
}

// ---------- painted face texture (front projection, head-local coords) ----------
export function paintFaceTexture(THREE) {
  const S = 1024;
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d');
  const X = (x) => (0.5 + x / FACE_SPAN) * S;
  const Y = (y) => (0.5 - y / FACE_SPAN) * S;
  const MM = S / FACE_SPAN / 1000; // pixels per millimetre
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  g.fillStyle = 'rgb(222,222,222)';
  g.fillRect(0, 0, S, S);
  // skin brushwork: soft warm/cool dabs
  for (let i = 0; i < 5000; i++) {
    const x = rnd() * S, y = rnd() * S, r = (1 + rnd() * 4) * MM;
    const v = 200 + rnd() * 55;
    g.fillStyle = `rgba(${v},${v * (0.93 + rnd() * 0.07)},${v * (0.88 + rnd() * 0.1)},0.25)`;
    g.beginPath(); g.ellipse(x, y, r * 1.8, r, rnd() * Math.PI, 0, Math.PI * 2); g.fill();
  }
  const line = (pts, w, col, alpha = 1) => {
    g.strokeStyle = col; g.globalAlpha = alpha; g.lineWidth = w * MM; g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath(); g.moveTo(X(pts[0][0]), Y(pts[0][1]));
    for (let i = 1; i < pts.length; i++) g.lineTo(X(pts[i][0]), Y(pts[i][1]));
    g.stroke(); g.globalAlpha = 1;
  };
  const curve = (f, a, b, n = 24) => Array.from({ length: n + 1 }, (_, i) => f(a + (b - a) * (i / n)));
  const wrinkle = 'rgb(120,78,58)';
  for (const s of [1, -1]) {
    // crow's feet (fanned, a touch more on the smiling side)
    for (const [a, len] of [[-0.42, 0.01], [-0.05, 0.012], [0.34, 0.009]]) {
      const ox = s * 0.051 + s * Math.cos(a) * 0.004, oy = EYE.y - 0.001 + Math.sin(a) * 0.004;
      line(curve((t) => [ox + s * Math.cos(a) * len * t, oy + Math.sin(a) * len * t - 0.0012 * t * t], 0, 1, 6), 0.55, wrinkle, 0.4);
    }
    // under-eye creases
    line(curve((t) => [s * (0.02 + 0.026 * t), EYE.y - 0.0105 - 0.003 * Math.sin(t * Math.PI)], 0, 1, 10), 0.6, wrinkle, 0.45);
    line(curve((t) => [s * (0.024 + 0.022 * t), EYE.y - 0.016 - 0.003 * Math.sin(t * Math.PI)], 0, 1, 10), 0.5, wrinkle, 0.3);
    // upper lid crease shadow
    line(curve((t) => [s * (EYE.x - 0.013 + 0.026 * t), EYE.y + 0.0085 + 0.0025 * Math.sin(t * Math.PI)], 0, 1, 10), 1.0, 'rgb(110,70,52)', 0.5);
    // laugh lines (nasolabial), deeper on the smiling (+x) side
    const hi = s > 0 ? 0.004 : 0;
    line(curve((t) => [s * (0.017 + 0.013 * t + 0.004 * Math.sin(t * Math.PI)), -0.027 - (0.038 - hi) * t], 0, 1, 12), s > 0 ? 1.3 : 1.0, wrinkle, 0.6);
    // brow hair strokes
    for (let i = 0; i < 70; i++) {
      const bx = rnd();
      const x0 = s * (0.009 + 0.05 * bx);
      const by = 0.031 + 0.006 * Math.sin(Math.PI * Math.min(1, bx * 0.85 + 0.05)) - 0.002 * bx + (rnd() - 0.5) * 0.006 * (1 - 0.4 * bx);
      const len = 0.004 + rnd() * 0.003;
      const grey = rnd() < 0.15;
      line([[x0, by], [x0 + s * len, by + 0.0012 - 0.002 * bx]], 0.4, grey ? 'rgb(170,160,150)' : 'rgb(92,66,48)', 0.45);
    }
  }
  // forehead lines & a vertical furrow
  for (const fy of [0.055, 0.066, 0.077]) line(curve((x) => [x, fy + 0.0025 * Math.cos(x * 70 + fy * 300) + 0.0015 * Math.sin(x * 160)], -0.038 + fy * 0.1, 0.04 - fy * 0.1, 24), 0.5, wrinkle, 0.28);
  for (const s of [1, -1]) line([[s * 0.005, 0.036], [s * 0.006, 0.05]], 0.6, wrinkle, 0.35);
  // mouth: parting line with the wry raised corner (+x), small tick at that corner
  line(curve((x) => [x, mouthY(x)], -0.0245, 0.0255, 30), 1.0, 'rgb(70,40,30)', 0.9);
  line([[0.0255, mouthY(0.0255)], [0.029, mouthY(0.0255) + 0.0035]], 0.7, 'rgb(90,55,40)', 0.6);
  line([[-0.0245, mouthY(-0.0245)], [-0.0265, mouthY(-0.0245) - 0.0008]], 0.6, 'rgb(90,55,40)', 0.5);
  // scar: Pell's right cheek (-x), from below the outer eye toward the side of the nose
  const scar = curve((t) => [-0.056 + 0.035 * t, -0.004 - 0.037 * t + 0.002 * Math.sin(t * Math.PI)], 0, 1, 16);
  line(scar, 2.2, 'rgb(175,120,100)', 0.4);
  line(scar, 0.9, 'rgb(255,220,206)', 0.8);
  for (let i = 1; i < 6; i++) { const [sx, sy] = scar[i * 3]; line([[sx - 0.0012, sy - 0.001], [sx + 0.0012, sy + 0.001]], 0.4, 'rgb(170,110,90)', 0.4); }
  // beard stubble dots
  for (let i = 0; i < 60000; i++) {
    const x = (rnd() - 0.5) * 0.16, y = -0.17 + rnd() * 0.17;
    const m = beardMask([x, y, 0.08]);
    if (m <= 0.05 || rnd() > m) continue;
    const grey = rnd() < 0.35 + 0.4 * smoothstep(-0.07, -0.11, y) && !(y > mouthY(x) && y < -0.036 && Math.abs(x) < 0.034);
    g.fillStyle = grey ? 'rgba(240,236,228,0.35)' : 'rgba(60,40,28,0.28)';
    const r = (0.12 + rnd() * 0.18) * MM;
    g.fillRect(X(x), Y(y), r * 2, r * (2 + rnd() * 2.5));
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
