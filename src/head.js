// Pell's head, neck, hair, eyes, eyelids. Modelled in head-local space (origin HC), metres.
import { sphere, ellipsoid, roundCone, roundBox, union, subtract, smin, smax, smoothstep, clamp, fbm, noise3, lerp } from './sdf.js';
import { srgb, mix, sdfMesh, mapPoints, grid, orient } from './geo.js';

export const HC = [0, 1.666, 0.004]; // head centre in world
export const HS = 1.0; // overall head scale
export const FACE_SPAN = 0.26; // metres covered by the painted face texture

const C = {
  skin: srgb('#B07A55'), skinRed: srgb('#B0634A'), skinDark: srgb('#7A4E36'), skinLight: srgb('#C4906A'),
  lip: srgb('#9A6450'), mouth: srgb('#3A2218'), brow: srgb('#2E2018'),
  beardDark: srgb('#3A2A1E'), beardMid: srgb('#6A5646'), beardGrey: srgb('#A8A296'), scar: srgb('#D4A08C'), scarRim: srgb('#8E5640'),
  hair: srgb('#5A4130'), hairDark: srgb('#33241A'), hairGrey: srgb('#9A9488'),
  eyeWhite: srgb('#8A7666'), iris: srgb('#3A2618'), pupil: srgb('#120A06'),
};
export const HEAD_COLORS = C;

// closed mouth with the wry half-smile: Pell's left corner (+x) clearly higher
export const MOUTH = { y: -0.0555, w: 0.024 };
export const mouthY = (x) => {
  const t = Math.min(1, Math.abs(x) / MOUTH.w);
  return MOUTH.y + (x > 0 ? 0.0085 : 0.003) * t * t * (0.4 + 0.6 * t) + (x > 0 ? 0.0012 * t : 0);
};
export const EYE = { x: 0.032, y: 0.013, z: 0.065, r: 0.0124 };
// lid edges (elevation in radians from the eye's horizontal): narrowed with amusement, iris clearly visible
export const LID_OPEN = { up: 0.28, lo: -0.24 };
export const EYE_AZ = 1.04; // half-width of the eye opening (radians round the eyeball)
const LID_R = 1.12; // lid surface radius, in eyeball radii
// lid edge elevation along the opening; o: 0 inner corner .. 1 outer corner
const cornerEl = (o) => lerp(-0.07, -0.01, o);
const bump = (o, peak, pw) => Math.pow(Math.sin(Math.PI * (o < peak ? 0.5 * o / peak : 0.5 + 0.5 * (o - peak) / (1 - peak))), pw);
export const upperEl = (o, up = LID_OPEN.up) => cornerEl(o) + (up - cornerEl(0.42)) * bump(clamp(o, 0, 1), 0.42, 0.55);
export const lowerEl = (o, lo = LID_OPEN.lo) => cornerEl(o) + (lo - cornerEl(0.56)) * bump(clamp(o, 0, 1), 0.56, 0.8);

// ---- facial-hair masks (head-local) ----
// moustache: dark, from under the nose over the upper lip, drooping at the corners into the goatee
function moustacheMask(x, y, z) {
  const ax = Math.abs(x), ym = mouthY(x);
  if (z < 0.055) return 0;
  const top = -0.0335 - 0.006 * smoothstep(0.006, 0.03, ax); // under the nose, sloping down to the corners
  const bottom = ym - 0.0012 - 0.007 * smoothstep(0.018, 0.031, ax); // overhangs the lip line, droops at the corners
  const side = smoothstep(0.034, 0.029, ax);
  return side * smoothstep(top + 0.001, top - 0.0018, y) * smoothstep(bottom - 0.001, bottom + 0.0012, y) * smoothstep(0.06, 0.075, z);
}
// goatee / chin beard: under the lower lip and round the chin, greys most
function goateeMask(x, y, z) {
  const ax = Math.abs(x), ym = mouthY(x);
  if (z < 0.02) return 0;
  const top = ym - 0.0085 + 0.004 * smoothstep(0.012, 0.03, ax); // bare lower lip, soul patch below
  const side = smoothstep(0.042, 0.032, ax + 0.006 * smoothstep(-0.075, -0.11, y));
  return side * smoothstep(top + 0.0008, top - 0.002, y) * smoothstep(-0.122, -0.098, y + 0.012 * smoothstep(0.075, 0.05, z));
}
// short stubble-beard over the jaw and lower cheeks, up into the sideburns
function cheekMask(x, y, z) {
  const ax = Math.abs(x);
  if (z < -0.03) return 0;
  const top = lerp(-0.048, -0.008, smoothstep(0.034, 0.07, ax));
  return smoothstep(top + 0.003, top - 0.006, y) * smoothstep(-0.128, -0.108, y) * smoothstep(-0.006, 0.022, z + 0.02 * smoothstep(-0.02, -0.08, y));
}
const lipMask = (x, y) => {
  const ax = Math.abs(x), ym = mouthY(x);
  return smoothstep(0.024, 0.017, ax) * smoothstep(ym - 0.0095, ym - 0.006, y) * smoothstep(ym + 0.0006, ym - 0.0006, y);
};
// beard density 0..1 for colour (local coords)
export function beardMask(p) {
  const [x, y, z] = p;
  const n = fbm(x * 260, y * 260, z * 260, 2);
  const m = Math.max(moustacheMask(x, y, z), goateeMask(x, y + n * 0.002, z), cheekMask(x, y + n * 0.004, z) * 0.85);
  return clamp(m * (1 - lipMask(x, y)), 0, 1);
}
// beard thickness in metres (geometry)
function beardThickness(p) {
  const [x, y, z] = p;
  const n = fbm(x * 180 + 7, y * 180, z * 180, 2);
  const chin = 0.0042 + 0.0028 * smoothstep(-0.075, -0.1, y);
  const ym = mouthY(x);
  const gTop = ym - 0.0085;
  const t = Math.max(moustacheMask(x, y, z) * 0.0036 * (0.45 + 0.55 * smoothstep(ym, ym + 0.006, y)), goateeMask(x, y, z) * chin * (0.3 + 0.7 * smoothstep(gTop, gTop - 0.012, y)), cheekMask(x, y, z) * 0.0016);
  return t * (1 - lipMask(x, y)) * (1 + 0.25 * n);
}

const rotX = (a) => [[1, 0, 0], [0, Math.cos(a), Math.sin(a)], [0, -Math.sin(a), Math.cos(a)]];
function tilted(c, r, a) {
  // ellipsoid rotated by a about Z (radians)
  const ca = Math.cos(a), sa = Math.sin(a), e = ellipsoid([0, 0, 0], r);
  return (p) => { const x = p[0] - c[0], y = p[1] - c[1]; return e([ca * x + sa * y, -sa * x + ca * y, p[2] - c[2]]); };
}

export function headSDF() {
  const cranium = ellipsoid([0, 0.035, -0.016], [0.073, 0.095, 0.1]);
  const occiput = ellipsoid([0, 0.0, -0.045], [0.064, 0.072, 0.068]);
  const forehead = ellipsoid([0, 0.052, 0.028], [0.063, 0.05, 0.056]);
  const faceBlock = roundBox([0, -0.022, 0.03], [0.051, 0.056, 0.044], 0.041, rotX(-0.1));
  const cheekbone = (s) => tilted([s * 0.043, 0.001, 0.05], [0.022, 0.015, 0.022], s * -0.3);
  const buccal = (s) => ellipsoid([s * 0.038, -0.036, 0.048], [0.019, 0.024, 0.02]);
  const arch = (s) => roundCone([s * 0.05, 0.002, 0.04], [s * 0.064, 0.005, 0.0], 0.012, 0.01);
  const jawLine = (s) => roundCone([s * 0.055, -0.055, -0.014], [s * 0.021, -0.092, 0.064], 0.013, 0.012);
  const chin = ellipsoid([0, -0.091, 0.066], [0.022, 0.013, 0.016]);
  const muzzle = ellipsoid([0, -0.047, 0.065], [0.03, 0.027, 0.028]);
  const brow = (s) => tilted([s * 0.03, 0.031, 0.078], [0.027, 0.0095, 0.0125], s * 0.08);
  const glabella = sphere([0, 0.028, 0.083], 0.0095);
  const noseBridge = roundCone([0, 0.021, 0.0905], [0, -0.0165, 0.1135], 0.0066, 0.0086);
  const noseTip = ellipsoid([0, -0.0205, 0.1095], [0.0072, 0.0085, 0.0085]);
  const ala = (s) => ellipsoid([s * 0.0105, -0.027, 0.1005], [0.0062, 0.0058, 0.0072]);
  const columella = roundCone([0, -0.029, 0.109], [0, -0.0335, 0.0985], 0.0042, 0.0042);
  const upperLip = ellipsoid([0, -0.0515, 0.0905], [0.021, 0.0055, 0.0065]);
  const lowerLip = ellipsoid([0, -0.0598, 0.0852], [0.0175, 0.0046, 0.006]);
  const smileCheek = ellipsoid([0.041, -0.016, 0.066], [0.017, 0.013, 0.013]);
  const ear = (s) => ellipsoid([s * 0.071, 0.003, -0.012], [0.009, 0.027, 0.016]);
  const neck = roundCone([0, -0.045, -0.032], [0, -0.215, -0.022], 0.05, 0.057);
  const adam = ellipsoid([0, -0.128, 0.025], [0.011, 0.015, 0.011]);

  const base = union(0.03, cranium, occiput, forehead, faceBlock);
  const jaw = union(0.014, jawLine(1), jawLine(-1), chin);
  const masseter = (s) => roundCone([s * 0.058, 0.0, 0.012], [s * 0.054, -0.055, -0.004], 0.014, 0.013);
  const cheeks = union(0.02, cheekbone(1), cheekbone(-1), arch(1), arch(-1), masseter(1), masseter(-1), buccal(1), buccal(-1));
  const bones = union(0.016, brow(1), brow(-1), glabella);
  const nose = union(0.0085, noseBridge, noseTip, ala(1), ala(-1), columella);
  const nostril = (s) => ellipsoid([s * 0.0068, -0.0312, 0.1045], [0.0034, 0.0018, 0.0052]);
  const lips = union(0.005, upperLip, lowerLip);
  const eyeSocket = (s) => ellipsoid([s * EYE.x, EYE.y + 0.0015, 0.085], [0.0195, 0.0125, 0.0105]);
  const lidShell = (s) => sphere([s * EYE.x, EYE.y, EYE.z], EYE.r * LID_R);
  // the eye opening: an angular slot round the eyeball, from just inside it out through the skin
  const aperture = (s) => (p) => {
    const q = [p[0] - s * EYE.x, p[1] - EYE.y, p[2] - EYE.z];
    const r = Math.hypot(q[0], q[1], q[2]) || 1e-6;
    const el = Math.asin(q[1] / r), az = Math.atan2(q[0] * s, q[2]);
    const o = (az / EYE_AZ + 1) / 2;
    const da = Math.max(lowerEl(o) - el, el - upperEl(o), Math.abs(az) - EYE_AZ) * r;
    return Math.max(da, EYE.r * 0.9 - r, r - EYE.r * 1.7);
  };
  const cheekHollow = (s) => ellipsoid([s * 0.054, -0.036, 0.056], [0.016, 0.014, 0.006]);
  const sulcus = ellipsoid([0, -0.071, 0.091], [0.012, 0.0035, 0.006]);
  return (q0) => {
    // broader lower face and jaw
    const p = [q0[0] / (1 + 0.03 * smoothstep(0.0, -0.06, q0[1]) * smoothstep(-0.16, -0.11, q0[1])), q0[1], q0[2]];
    // lips and the mouth corners follow the wry smile curve
    const ax = Math.abs(p[0]);
    const lw = smoothstep(0.045, 0.02, ax) * smoothstep(-0.085, -0.065, p[1]) * smoothstep(-0.02, -0.04, p[1]);
    const pl = [p[0], p[1] - (mouthY(p[0]) - MOUTH.y) * lw, p[2]];
    let d = smin(base(p), jaw(p), 0.026);
    d = smin(d, cheeks(p), 0.028);
    d = smin(d, bones(p), 0.014);
    d = smin(d, muzzle(pl), 0.018);
    d = smin(d, smileCheek(p), 0.02);
    d = smin(d, nose(p), 0.007);
    d = smin(d, lips(pl), 0.005);
    d = smin(d, ear(1)(p), 0.007);
    d = smin(d, ear(-1)(p), 0.007);
    d = smin(d, neck(p), 0.03);
    d = smin(d, adam(p), 0.012);
    // closed lips: only a fine crease along the mouth line
    {
      const dl = Math.hypot(Math.max(ax - MOUTH.w, 0), p[1] - mouthY(p[0]));
      d = smax(d, -Math.max(dl - 0.0005, 0.086 - p[2]), 0.001);
    }
    d = smax(d, -sulcus(p), 0.006);
    d = smax(d, -nostril(1)(p), 0.0015);
    d = smax(d, -nostril(-1)(p), 0.0015);
    for (const s of [1, -1]) {
      d = smax(d, -eyeSocket(s)(p), 0.013);
      d = smin(d, lidShell(s)(p), 0.005);
      d = smax(d, -aperture(s)(p), 0.0012);
    }
    // trimmed beard and moustache with real volume
    const bt = beardThickness(p);
    if (bt > 0) d -= bt;
    return d;
  };
}

export function headColor(p) {
  const [x, y, z] = p;
  const ax = Math.abs(x);
  let c = C.skin;
  const n = fbm(x * 90, y * 90, z * 90, 3);
  c = mix(c, n > 0 ? C.skinLight : C.skinDark, Math.abs(n) * 0.35);
  // sun-weathered: ruddier nose, cheekbones and ears
  const red = Math.max(
    smoothstep(0.03, 0.0, Math.hypot(x, y + 0.012, (z - 0.11) * 0.7)),
    smoothstep(0.022, 0.0, Math.hypot(ax - 0.047, y + 0.004)) * (z > 0.04 ? 1 : 0),
    smoothstep(0.02, 0.0, Math.abs(ax - 0.074)) * smoothstep(0.035, 0.02, Math.abs(y)),
  );
  c = mix(c, C.skinRed, red * 0.45);
  if (z > 0.03) {
    // deep-set eyes: darker sockets under the brow ridge
    const eo = Math.hypot((ax - EYE.x) / 0.024, (y - EYE.y - 0.003) / 0.016);
    c = mix(c, C.skinDark, smoothstep(1.25, 0.45, eo) * 0.5);
    // brows: heavy, low, slightly arched
    const bx = (ax - 0.007) / 0.05;
    if (bx > -0.1 && bx < 1.1) {
      const by = browY(ax);
      const th = 0.005 * (1 - 0.45 * bx);
      const bn = noise3(x * 900, y * 900, 3);
      c = mix(c, mix(C.brow, C.beardGrey, bn > 0.6 ? 0.5 : 0), smoothstep(th, th * 0.3, Math.abs(y - by)) * 0.75 * smoothstep(1.1, 0.8, bx));
    }
    // nostrils
    c = mix(c, C.mouth, smoothstep(0.004, 0.0015, Math.hypot(ax - 0.0068, (y + 0.0312) * 1.6)) * smoothstep(0.096, 0.1, z) * 0.85);
    const lm = lipMask(x, y);
    if (lm > 0) c = mix(c, C.lip, lm * 0.5);
  }
  // beard (salt & pepper; moustache darker, chin greyer)
  const bm = beardMask(p);
  if (bm > 0) {
    const stip = noise3(x * 700, y * 700, z * 700);
    const mo = moustacheMask(x, y, z), go = goateeMask(x, y, z);
    let grey = 0.3 + 0.2 * stip;
    grey = lerp(grey, 0.55 + 0.35 * smoothstep(-0.07, -0.105, y) + 0.2 * stip, go);
    grey = lerp(grey, 0.08 + 0.12 * stip, mo);
    const bc = grey < 0.4 ? mix(C.beardDark, C.beardMid, grey / 0.4) : mix(C.beardMid, C.beardGrey, (grey - 0.4) / 0.6);
    c = mix(c, bc, clamp(bm * (0.8 + 0.2 * stip) * (go + mo > 0.3 ? 1 : 0.75), 0, 1));
  }
  if (x < -0.02 && z > 0.0) c = mix(c, C.scar, smoothstep(0.0022, 0.0006, scarDist(x, y)) * 0.8);
  const lum = c[0] * 0.3 + c[1] * 0.55 + c[2] * 0.15;
  c = mix(c, [lum, lum, lum], 0.28);
  return c;
}
// scar: Pell's right cheek (-x), a thin pale diagonal from under the eye down and out toward the jaw
export const scarPt = (t) => [-0.03 - 0.04 * t, -0.009 - 0.03 * t + 0.003 * Math.sin(t * Math.PI)];
function scarDist(x, y) {
  let d = 1;
  for (let i = 0; i < 12; i++) {
    const a = scarPt(i / 12), b = scarPt((i + 1) / 12);
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = clamp(((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy), 0, 1);
    d = Math.min(d, Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t));
  }
  return d;
}
export const browY = (ax) => {
  const bx = (ax - 0.007) / 0.05;
  return 0.0285 + 0.0055 * Math.sin(Math.PI * clamp(bx * 0.8 + 0.12, 0, 1)) - 0.003 * bx;
};

// face texture mapping (head-local): angle round a vertical axis at z = -UV_AXIS, height
const UV_AXIS = 0.06, UV_K = 0.15;
export function faceUV(x, y, z) {
  const a = clamp(Math.atan2(x, z + UV_AXIS), -1.7, 1.7);
  return [0.5 + (a * UV_K) / FACE_SPAN, 0.5 + y / FACE_SPAN];
}

export function buildHead() {
  const f = headSDF();
  const scaled = (p) => f([p[0] / HS, p[1] / HS, p[2] / HS]) * HS;
  const raw = sdfMesh(scaled, [-0.1, -0.215, -0.13], [0.1, 0.14, 0.135], 0.0018, { targetTris: 28000, maxError: 0.002 });
  const world = mapPoints(raw, (q) => [q[0] + HC[0], q[1] + HC[1], q[2] + HC[2]]);
  const color = (p) => headColor([(p[0] - HC[0]) / HS, (p[1] - HC[1]) / HS, (p[2] - HC[2]) / HS]);
  const sdf = (p) => scaled([p[0] - HC[0], p[1] - HC[1], p[2] - HC[2]]);
  // cylindrical projection round the face (axis behind it) so the cheeks and jaw get painted detail too
  const uvFn = (p) => faceUV((p[0] - HC[0]) / HS, (p[1] - HC[1]) / HS, (p[2] - HC[2]) / HS);
  return { raw: world, color, sdf, uvFn };
}

// ---------- hair ----------
// Thick, wavy, swept back and up from the hairline, over the tops of the ears and down to the nape.
// Built as a shell on the scalp that grows out of the hairline (no gap, no bare dome) plus wavy locks.
const HAIR_CC = [0, 0.03, -0.016];
// hairline: forehead edge height (front) and sideburn / behind-the-ear edge (side), head-local
const hairlineY0 = (ax) => 0.074 + 0.008 * smoothstep(0.012, 0.042, ax);
const hairlineWavy = (ax) => hairlineY0(ax) + 0.0025 * Math.sin(ax * 260 + 1) + 0.0015 * Math.sin(ax * 610);
function hairRegion(p, wavy = true) {
  const [x, y, z] = p;
  const ax = Math.abs(x);
  // forehead: allowed above the hairline; the hairline wraps down the temples into the sideburns
  const front = (wavy ? hairlineWavy : hairlineY0)(ax) - y;
  const templeZ = lerp(0.042, 0.024, smoothstep(0.065, -0.01, y)) + (wavy ? 0.003 * Math.sin(y * 260) + 0.0015 * Math.sin(y * 470 + 2) : 0); // sideburn front edge
  const side = Math.max(z - templeZ, 0.052 - ax, -0.012 - y + 0.0 * ax); // temples & sideburns down to y=-0.012
  const behindEar = Math.max(z + 0.02, -0.1 - y); // behind the ears, down to the nape
  const overEar = Math.max(z - 0.02 + 0.25 * Math.max(0, -0.02 - y), -0.052 + 0.009 * Math.sin(z * 160 + 1) + 0.005 * Math.sin(z * 410) - y, 0.058 - ax); // falling loosely over the ears
  return Math.min(front, side, behindEar, overEar);
}
export function hairSDF() {
  const head = headSDF();
  const cranium = ellipsoid([0, 0.035, -0.016], [0.073, 0.095, 0.1]);
  const scalp = (p) => { const c = cranium(p); return c > 0.07 || c < -0.05 ? c : head(p); };
  const locks = [];
  const lock = (pts, r0, r1) => {
    for (let k = 0; k < pts.length - 1; k++) locks.push(roundCone(pts[k], pts[k + 1], lerp(r0, r1, k / (pts.length - 1)), lerp(r0, r1, (k + 1) / (pts.length - 1))));
  };
  const R = [0.073, 0.095, 0.1];
  const onCap = (x, ang, lift) => {
    const k = Math.sqrt(Math.max(0.05, 1 - (x / (R[0] + 0.01)) ** 2));
    return [x, HAIR_CC[1] + 0.005 + Math.sin(ang) * (R[1] * k + lift), HAIR_CC[2] + Math.cos(ang) * (R[2] * k + lift)];
  };
  // top: big wavy locks rising from the hairline, up and back over the crown
  for (let i = 0; i < 9; i++) {
    const s = (i / 8) * 2 - 1, hv = [0.6, 1.1, 0.8, 1.3, 0.9, 1.2, 0.7, 1.0, 0.6][i];
    const pts = [];
    for (let k = 0; k <= 8; k++) {
      const t = k / 8;
      const ang = lerp(0.98, 3.1, t);
      const x = s * 0.056 * (1 + 0.15 * t) + 0.008 * Math.sin(t * 6 + i * 2.1) - 0.014 * Math.sin(Math.PI * t);
      const lift = 0.003 + 0.016 * hv * Math.sin(Math.PI * Math.min(1, 0.12 + t * 1.5)) * (1 - 0.35 * Math.abs(s)) * (1 - 0.5 * t) + 0.007 * Math.sin(t * 8 + i * 1.7);
      pts.push(onCap(x, ang, lift));
    }
    for (let k = 0; k < pts.length - 1; k++) locks.push(roundCone(pts[k], pts[k + 1], k === 0 ? 0.004 : 0.016, 0.016 - 0.003 * (k / 8)));
  }
  // sides: swept back over the ears, ends flicking out at the nape
  for (const sd of [1, -1])
    for (let i = 0; i < 3; i++) {
      const y0 = 0.072 - i * 0.02;
      const pts = [
        [sd * 0.068, y0 + 0.004, 0.012 - i * 0.01],
        [sd * 0.084, y0 - 0.01, -0.018 - i * 0.008],
        [sd * 0.086, y0 - 0.034, -0.05],
        [sd * (0.08 + 0.006 * (i % 2)), y0 - 0.058, -0.074],
      ];
      lock(pts, 0.013, 0.006);
    }
  // loose wavy locks over the sides and back, ends flicking outward (the painted silhouette is never smooth)
  let seed = 11;
  const rr = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 26; i++) {
    const sd = i % 2 ? 1 : -1;
    const ang = lerp(-0.2, 2.2, rr()); // round the back of the head from the temple (0) to behind (2.2)
    const y0 = lerp(0.02, 0.1, rr());
    const len = lerp(0.06, 0.1, rr());
    const pts = [];
    for (let k = 0; k <= 5; k++) {
      const t = k / 5;
      const a = ang + 0.5 * t;
      const out = 0.088 + 0.012 * t + 0.008 * Math.sin(t * 5 + i) + 0.012 * t * t;
      pts.push([sd * Math.cos(a) * out, y0 - len * t + 0.008 * Math.sin(t * 7 + i * 1.3), -0.012 - Math.sin(a) * out * 1.05]);
    }
    for (let k = 0; k < pts.length - 1; k++) locks.push(roundCone(pts[k], pts[k + 1], lerp(0.011, 0.004, k / 5), lerp(0.011, 0.004, (k + 1) / 5)));
  }
  const lockF = union(0.01, ...locks);
  return (p) => {
    const [x, y, z] = p;
    const reg = hairRegion(p);
    // shell thickness: thin at the hairline, growing to full volume a few cm behind it
    const q = [p[0] - HAIR_CC[0], p[1] - HAIR_CC[1], p[2] - HAIR_CC[2]];
    const top = smoothstep(-0.02, 0.1, q[1]);
    const flare = smoothstep(0.035, 0.07, Math.abs(x)) * smoothstep(-0.085, -0.03, q[1]) * smoothstep(0.1, 0.03, q[1]);
    const base = lerp(0.02, 0.025, top) * (1 + 0.15 * smoothstep(0.0, 0.08, z) * top) + 0.032 * flare + 0.012 * smoothstep(0.0, -0.08, z) * (1 - top);
    const grow = smoothstep(0.0, 0.05, -hairRegion(p, false)) ** 1.4;
    const wave = 0.004 * Math.sin(x * 140 + z * 40 + 3 * fbm(x * 30, y * 30, z * 30, 2)) * top + 0.005 * Math.sin(y * 150 + z * 60 + 3 * fbm(x * 30 + 5, y * 30, z * 30, 2)) * (1 - top) + 0.005 * fbm(x * 60 + 3, y * 45, z * 60, 2);
    // swept back and up: volume sits on the top of the head, the front face stays thin so it never overhangs the brow
    const nq = [q[0] / 0.0053, (q[1] - 0.005) / 0.009, (q[2] + 0.0) / 0.01];
    const nl = Math.hypot(nq[0], nq[1], nq[2]) || 1;
    const up = clamp((nq[1] - 0.85 * nq[2]) / nl + 0.5, 0.25, 1);
    const shell = scalp(p) - (0.0015 + Math.max(0.002, (base + wave) * up) * grow);
    let d = smin(shell, smax(lockF(p), reg + 0.012, 0.012), 0.014);
    d = smax(d, reg, 0.004);
    // ragged lower edge at the nape
    const edge = -0.098 + 0.01 * Math.sin(x * 110) + 0.008 * fbm(x * 60, z * 60, 1, 2);
    return smax(d, edge - y, 0.008);
  };
}

export function hairColor(p, nrm = [0, 1, 0]) {
  const [x, y, z] = p;
  const ax = Math.abs(x);
  // strands run up and back from the hairline: noise is fine across them, long along them
  const th = Math.atan2(x - HAIR_CC[0], y - HAIR_CC[1] + 0.2), ph = Math.atan2(-(z - HAIR_CC[2]), y - HAIR_CC[1] + 0.2);
  const n = fbm(th * 60, ph * 8, 1.5, 2);
  const edge = smoothstep(0.0, 0.02, -hairRegion(p)); // lighter, finer right at the hairline
  let c = mix(C.hair, C.hairDark, smoothstep(0.0, 0.6, -n) * 0.35 * edge);
  // grey: strongest at the temples and above the ears, streaks running back through the waves
  const temple = smoothstep(0.035, 0.062, ax) * smoothstep(0.115, 0.04, y) * smoothstep(-0.08, 0.02, z);
  const streak = smoothstep(0.3, 0.7, noise3(x * 90, y * 6 + 2, z * 14)) * (0.35 + 0.65 * smoothstep(0.02, 0.06, ax));
  const tn = smoothstep(-0.3, 0.5, noise3(x * 160, y * 30 + z * 20, z * 50));
  c = mix(c, C.hairGrey, clamp(temple * (0.35 + 0.75 * tn) + streak * 0.6, 0, 0.9));
  // warm sunlit tips on the waves
  c = mix(c, srgb('#A87648'), smoothstep(0.05, 0.45, n) * 0.45 * smoothstep(-0.3, 0.6, nrm[1]));
  return c;
}

export function buildHair() {
  const f = hairSDF();
  const scaled = (p) => f([p[0] / HS, p[1] / HS, p[2] / HS]) * HS;
  const raw = sdfMesh(scaled, [-0.145, -0.11, -0.17], [0.145, 0.19, 0.15], 0.0026, { targetTris: 22000, maxError: 0.0015 });
  const world = mapPoints(raw, (q) => [q[0] + HC[0], q[1] + HC[1], q[2] + HC[2]]);
  const sdf = (p) => scaled([p[0] - HC[0], p[1] - HC[1], p[2] - HC[2]]);
  // strand-following UVs: across the strands = angle round the front-back axis, along = sweep from brow to nape
  const uvFn = (p) => {
    const x = (p[0] - HC[0]) / HS - HAIR_CC[0], y = (p[1] - HC[1]) / HS - HAIR_CC[1], z = (p[2] - HC[2]) / HS - HAIR_CC[2];
    return [Math.atan2(x, y + 0.2) * 7, Math.atan2(-z, y + 0.2) * 2.2];
  };
  return { raw: world, sdf, uvFn, color: (p, n) => hairColor([(p[0] - HC[0]) / HS, (p[1] - HC[1]) / HS, (p[2] - HC[2]) / HS], n) };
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
    if (ang < 0.2) return C.pupil;
    if (ang < 0.6) return mix(mix(C.iris, srgb('#6E4424'), smoothstep(0.24, 0.45, ang) * 0.8), C.pupil, smoothstep(0.52, 0.6, ang) * 0.75);
    return C.eyeWhite;
  };
  return { raw: g, color, center: c };
}

// lid caps (blink morph). Open: tucked under the skin just outside the opening; closed: upper lid meets the lower
export function buildLids(s, closed) {
  const r = EYE.r * HS * 1.06, c = eyeCenter(s), AZ = EYE_AZ * 1.2;
  const lid = (from, to) =>
    grid(20, 8, (u, v) => {
      const ph = lerp(-AZ, AZ, u) * s; // horizontal angle from forward
      const o = clamp((ph * s / EYE_AZ + 1) / 2, 0, 1);
      const el = lerp(from, to(o), v);
      return [c[0] + r * Math.sin(ph) * Math.cos(el), c[1] + r * Math.sin(el), c[2] + r * Math.cos(ph) * Math.cos(el)];
    });
  const up = lid(1.45, closed ? (o) => lowerEl(o) + 0.05 : (o) => upperEl(o) + 0.06);
  const lo = lid(-1.3, (o) => lowerEl(o) - 0.06);
  orient(up, () => c);
  orient(lo, () => c);
  return { up, lo, center: c, r };
}
function flipRaw(g) {
  for (let i = 0; i < g.indices.length; i += 3) {
    const t = g.indices[i + 1]; g.indices[i + 1] = g.indices[i + 2]; g.indices[i + 2] = t;
  }
}
export function lidColor(center, r) {
  return (p) => {
    const q = [p[0] - center[0], p[1] - center[1], p[2] - center[2]];
    const el = Math.asin(clamp(q[1] / r, -1, 1));
    const o = clamp((Math.atan2(Math.abs(q[0]), q[2]) * Math.sign(q[0] * (center[0] > 0 ? 1 : -1)) / EYE_AZ + 1) / 2, 0, 1);
    // lash line along the lower edge of the upper lid
    const lash = smoothstep(0.12, 0.0, el - (lowerEl(o) + 0.05)) * 0.0 + smoothstep(0.1, 0.02, el - Math.min(el, 9));
    const base = mix(C.skin, C.skinDark, 0.35);
    return mix(base, srgb('#24160E'), clamp(lash, 0, 1) * 0);
  };
}

// ---------- painted face texture (cylindrical projection, see faceUV; painted in head-local x/y) ----------
export function paintFaceTexture(THREE) {
  const S = 1024;
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d');
  // surface depth z(x,y) of the face seen from the front, so strokes land where they sit on the head
  const f = headSDF();
  const GX = 0.11, GY0 = -0.18, GY1 = 0.12, GS = 0.002;
  const nx = Math.round((2 * GX) / GS) + 1, ny = Math.round((GY1 - GY0) / GS) + 1;
  const zg = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const x = -GX + i * GS, y = GY0 + j * GS;
      let z = 0.16, d = 1;
      for (let k = 0; k < 60 && z > -0.06; k++) { d = f([x, y, z]); if (d < 0.0004) break; z -= Math.max(d * 0.9, 0.0006); }
      zg[i + j * nx] = z;
    }
  const surfZ = (x, y) => {
    const fi = clamp((x + GX) / GS, 0, nx - 1.001), fj = clamp((y - GY0) / GS, 0, ny - 1.001);
    const i = Math.floor(fi), j = Math.floor(fj), u = fi - i, v = fj - j;
    const a = zg[i + j * nx], b = zg[i + 1 + j * nx], c = zg[i + (j + 1) * nx], e = zg[i + 1 + (j + 1) * nx];
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + e * u) * v;
  };
  const PX = (x, y) => { const [u, v] = faceUV(x, y, surfZ(x, y)); return [u * S, (1 - v) * S]; };
  const MM = S / FACE_SPAN / 1000; // pixels per millimetre (front of the face)
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  g.fillStyle = 'rgb(222,222,222)';
  g.fillRect(0, 0, S, S);
  // skin brushwork: soft warm/cool dabs
  for (let i = 0; i < 6000; i++) {
    const x = rnd() * S, y = rnd() * S, r = (1 + rnd() * 4) * MM;
    const v = 196 + rnd() * 59;
    g.fillStyle = `rgba(${v},${v * (0.92 + rnd() * 0.08)},${v * (0.86 + rnd() * 0.12)},0.25)`;
    g.beginPath(); g.ellipse(x, y, r * 1.8, r, rnd() * Math.PI, 0, Math.PI * 2); g.fill();
  }
  const line = (pts, w, col, alpha = 1) => {
    g.strokeStyle = col; g.globalAlpha = alpha; g.lineWidth = w * MM; g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath(); g.moveTo(...PX(pts[0][0], pts[0][1]));
    for (let i = 1; i < pts.length; i++) g.lineTo(...PX(pts[i][0], pts[i][1]));
    g.stroke(); g.globalAlpha = 1;
  };
  const blob = (x, y, rx, ry, col, alpha) => {
    const [px, py] = PX(x, y);
    const gr = g.createRadialGradient(px, py, 0, px, py, rx * MM);
    gr.addColorStop(0, col); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.globalAlpha = alpha; g.fillStyle = gr;
    g.save(); g.translate(px, py); g.scale(1, ry / rx); g.translate(-px, -py);
    g.beginPath(); g.arc(px, py, rx * MM, 0, Math.PI * 2); g.fill(); g.restore(); g.globalAlpha = 1;
  };
  const curve = (fn, a, b, n = 24) => Array.from({ length: n + 1 }, (_, i) => fn(a + (b - a) * (i / n)));
  const wrinkle = 'rgb(118,74,54)';
  for (const s of [1, -1]) {
    // crow's feet: fans of fine lines at the outer corners, a few more on the smiling side
    const fan = s > 0 ? [[-0.5, 0.011], [-0.22, 0.013], [0.05, 0.014], [0.3, 0.012], [0.55, 0.009]] : [[-0.42, 0.011], [-0.12, 0.013], [0.18, 0.012], [0.45, 0.009]];
    for (const [a, len] of fan) {
      const ox = s * (EYE.x + 0.0155), oy = EYE.y + 0.0005;
      line(curve((t) => [ox + s * Math.cos(a) * len * t, oy + Math.sin(a) * len * t - 0.0015 * t * t], 0, 1, 8), 0.5, wrinkle, 0.5);
    }
    // under-eye creases (lifted on the smiling side)
    const lift = s > 0 ? 0.0015 : 0;
    line(curve((t) => [s * (EYE.x - 0.012 + 0.026 * t), EYE.y - 0.009 + lift - 0.0028 * Math.sin(t * Math.PI)], 0, 1, 10), 0.55, wrinkle, 0.5);
    line(curve((t) => [s * (EYE.x - 0.008 + 0.024 * t), EYE.y - 0.015 + lift - 0.003 * Math.sin(t * Math.PI)], 0, 1, 10), 0.5, wrinkle, 0.3);
    // upper lid crease, deep under the brow
    line(curve((t) => [s * (EYE.x - 0.013 + 0.027 * t), EYE.y + 0.0078 + 0.0022 * Math.sin(t * Math.PI)], 0, 1, 10), 0.9, 'rgb(96,60,44)', 0.55);
    // laugh lines: soft painted shading, not grooves
    const hi = s > 0 ? 0.004 : 0;
    for (let k = 0; k < 3; k++)
      line(curve((t) => [s * (0.0175 + 0.011 * t + 0.003 * Math.sin(t * Math.PI) + k * 0.0012), -0.028 - (0.026 - hi) * t], 0, 1, 12), 1.4 - k * 0.3, wrinkle, 0.12);
    // brow hair strokes, swept outwards
    for (let i = 0; i < 140; i++) {
      const bx = rnd();
      const ax = 0.008 + 0.05 * bx;
      const th = 0.0058 * (1 - 0.4 * bx);
      const by = browY(ax) + (rnd() - 0.5) * th * 1.4;
      const len = 0.004 + rnd() * 0.004;
      const grey = rnd() < 0.12;
      line([[s * ax, by], [s * (ax + len), by + 0.0016 - 0.0028 * bx]], 0.45, grey ? 'rgb(176,166,156)' : 'rgb(56,38,28)', 0.55);
    }
    // cheekbone warmth / weathering
    blob(s * 0.05, -0.002, 14, 9, 'rgb(200,120,100)', 0.25);
  }
  // lash lines and lid creases following the real eye opening (projected from the lid surface)
  for (const s of [1, -1]) {
    const edge = (o, elf, rr) => {
      const az = (o * 2 - 1) * EYE_AZ * s, el = elf(o), r = EYE.r * rr;
      return [s * EYE.x + r * Math.sin(az) * Math.cos(el), EYE.y + r * Math.sin(el)];
    };
    line(curve((o) => edge(o, upperEl, LID_R), 0.02, 1, 24), 1.3, 'rgb(30,18,12)', 0.85);
    line(curve((o) => edge(o, (q) => upperEl(q) + 0.28, LID_R + 0.05), 0.12, 0.95, 20), 0.8, 'rgb(90,54,40)', 0.55);
    line(curve((o) => edge(o, lowerEl, LID_R), 0.15, 0.98, 20), 0.6, 'rgb(70,40,30)', 0.5);
  }
  // weathering: fine short lines over cheeks, forehead and round the eyes
  for (let i = 0; i < 900; i++) {
    const x = (rnd() - 0.5) * 0.13, y = -0.04 + rnd() * 0.13;
    if (Math.abs(x) < 0.012 && y < 0.02) continue;
    const a = (rnd() - 0.5) * 0.9 + (Math.abs(y - EYE.y) < 0.02 && Math.abs(x) > 0.04 ? Math.sign(x) * 0.3 : 0);
    const len = 0.002 + rnd() * 0.004;
    line([[x, y], [x + Math.cos(a) * len, y + Math.sin(a) * len]], 0.35, wrinkle, 0.22);
  }
  // painter's planes: cool-dark under the cheekbones and at the temples, warm light on the brow, nose and cheekbone tops
  for (const s of [1, -1]) {
    blob(s * 0.05, -0.035, 16, 12, 'rgb(120,70,50)', 0.35);
    blob(s * 0.06, 0.04, 14, 18, 'rgb(130,84,60)', 0.3);
    blob(s * 0.042, 0.004, 12, 6, 'rgb(255,236,210)', 0.35);
    blob(s * 0.02, 0.05, 14, 10, 'rgb(255,240,220)', 0.25);
  }
  blob(0, 0.0, 5, 22, 'rgb(255,240,220)', 0.3);
  // forehead lines & the furrows between the brows
  for (const fy of [0.05, 0.061, 0.072]) line(curve((x) => [x, fy + 0.002 * Math.cos(x * 70 + fy * 300) + 0.0012 * Math.sin(x * 160)], -0.036 + fy * 0.1, 0.038 - fy * 0.1, 24), 0.5, wrinkle, 0.32);
  for (const s of [1, -1]) line([[s * 0.0045, 0.032], [s * 0.006, 0.046]], 0.6, wrinkle, 0.4);
  // mouth: closed line with the wry raised corner (+x) and its smile crease
  line(curve((x) => [x, mouthY(x)], -MOUTH.w, MOUTH.w, 30), 0.8, 'rgb(62,36,26)', 0.85);
  line(curve((t) => [MOUTH.w + 0.002 * t, mouthY(MOUTH.w) + 0.002 - 0.006 * t], 0, 1, 6), 0.7, 'rgb(96,58,42)', 0.55);
  line(curve((t) => [-MOUTH.w - 0.0015 * t, mouthY(-MOUTH.w) - 0.003 * t], 0, 1, 6), 0.6, 'rgb(96,58,42)', 0.4);
  // scar: Pell's right cheek (-x), a thin pale diagonal from under the eye down and out toward the jaw
  const scar = curve(scarPt, 0, 1, 20);
  line(scar, 3.0, 'rgb(140,78,60)', 0.55);
  line(scar, 1.6, 'rgb(255,226,212)', 1);
  for (let i = 1; i < 7; i++) { const [sx, sy] = scar[i * 3]; line([[sx - 0.0014, sy + 0.0009], [sx + 0.0014, sy - 0.0009]], 0.45, 'rgb(160,96,76)', 0.45); }
  // facial hair strands: short strokes that follow the growth direction
  for (let i = 0; i < 26000; i++) {
    const x = (rnd() - 0.5) * 0.17, y = -0.15 + rnd() * 0.15;
    const z = surfZ(x, y);
    if (z < -0.03) continue;
    const m = beardMask([x, y, z]);
    if (m <= 0.05 || rnd() > m) continue;
    const mo = moustacheMask(x, y, z), go = goateeMask(x, y, z);
    const pGrey = mo > 0.5 ? 0.12 : go > 0.5 ? 0.45 + 0.35 * smoothstep(-0.07, -0.105, y) : 0.35;
    const grey = rnd() < pGrey;
    // direction: moustache down and out from the centre, chin straight down, cheeks down and back
    const dx = mo > 0.5 ? Math.sign(x) * 0.5 : go > 0.5 ? x * 6 : Math.sign(x) * 0.25;
    const len = (mo > 0.5 ? 0.0035 : go > 0.5 ? 0.004 : 0.0016) * (0.6 + rnd() * 0.8);
    const l = Math.hypot(dx, 1);
    g.lineWidth = (0.22 + rnd() * 0.2) * MM;
    g.strokeStyle = grey ? 'rgba(255,252,244,0.5)' : 'rgba(34,22,16,0.42)';
    const [ax, ay] = PX(x, y), [bx, by] = PX(x + (dx / l) * len, y - len / l);
    g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke();
  }
  // hairline: fine dark strands growing up into the hair, so skin and hair meet softly
  for (let i = 0; i < 2600; i++) {
    const x = (rnd() - 0.5) * 0.15, ax = Math.abs(x);
    let y;
    if (ax < 0.056) y = hairlineWavy(ax) - 0.004 + rnd() * 0.01;
    else y = -0.02 + rnd() * 0.1;
    const z = surfZ(x, y);
    if (ax >= 0.056 && z < 0.0) continue;
    if (ax >= 0.056 && Math.abs(z - lerp(0.03, 0.014, smoothstep(0.065, -0.01, y))) > 0.008) continue;
    const len = 0.003 + rnd() * 0.005;
    const dx = ax < 0.056 ? (rnd() - 0.5) * 0.004 + x * 0.05 : -Math.sign(x) * 0.002;
    g.lineWidth = (0.3 + rnd() * 0.3) * MM;
    const grey = ax > 0.04 && rnd() < 0.6;
    g.strokeStyle = grey ? 'rgba(200,192,182,0.5)' : 'rgba(46,32,24,0.45)';
    const [ax0, ay0] = PX(x, y), [bx, by] = PX(x + dx, y + len);
    g.beginPath(); g.moveTo(ax0, ay0); g.lineTo(bx, by); g.stroke();
  }
  // plain border: clamped UVs at the back of the head sample this edge
  g.globalAlpha = 1; g.strokeStyle = 'rgb(222,222,222)'; g.lineWidth = 24; g.strokeRect(0, 0, S, S);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
