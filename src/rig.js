// Skeleton (Mixamo-style names, identity rest rotations), skin weighting and pose helpers.
import * as THREE from 'three';
import { smoothstep, clamp } from './sdf.js';
import { HC, HS, EYE } from './head.js';

// ---- proportions (metres, facing +Z, Pell's left = +X) ----
export const ARM_DOWN = THREE.MathUtils.degToRad(45); // A-pose arm angle below horizontal
export const ARM_DIR = [Math.cos(ARM_DOWN), -Math.sin(ARM_DOWN), 0];
const UPPER = 0.29, FORE = 0.255;

// hand-local canonical frame: +X fingers, -Y palm, +Z thumb side. Rotated by A-pose into world.
export const HAND_ROT = new THREE.Matrix4().makeRotationZ(-ARM_DOWN);

export const FINGERS = {
  Thumb: { base: [0.022, -0.012, 0.022], dir: [0.62, -0.25, 0.74], len: [0.038, 0.031, 0.026], r: [0.0115, 0.0095, 0.0085] },
  Index: { base: [0.094, 0.0, 0.026], dir: [1, 0, 0.06], len: [0.044, 0.026, 0.021], r: [0.0092, 0.0084, 0.0076] },
  Middle: { base: [0.098, 0.001, 0.007], dir: [1, 0, 0], len: [0.049, 0.029, 0.023], r: [0.0095, 0.0086, 0.0078] },
  Ring: { base: [0.094, 0.0, -0.012], dir: [1, 0, -0.06], len: [0.045, 0.027, 0.021], r: [0.009, 0.0082, 0.0074] },
  Pinky: { base: [0.086, -0.002, -0.029], dir: [1, 0, -0.14], len: [0.035, 0.021, 0.018], r: [0.008, 0.0072, 0.0066] },
};

const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const norm = (a) => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };

export function handLocalToWorld(p, side = 1) {
  const v = new THREE.Vector3(...p).applyMatrix4(HAND_ROT).toArray();
  const w = add(J.LeftHand, v);
  return side > 0 ? w : [-w[0], w[1], w[2]];
}

const HAND_INV = HAND_ROT.clone().invert();
export function handWorldToLocal(p) {
  const v = new THREE.Vector3(p[0] - J.LeftHand[0], p[1] - J.LeftHand[1], p[2] - J.LeftHand[2]);
  return v.applyMatrix4(HAND_INV).toArray();
}

// joint world positions (left side; right mirrored)
export const J = {};
J.Hips = [0, 0.98, 0];
J.Spine = [0, 1.07, 0];
J.Spine1 = [0, 1.19, 0];
J.Spine2 = [0, 1.31, 0];
J.Neck = [0, 1.485, -0.02];
J.Head = [0, 1.565, -0.005];
J.HeadTop_End = [0, 1.80, -0.005];
J.LeftEye = [HC[0] + EYE.x * HS, HC[1] + EYE.y * HS, HC[2] + EYE.z * HS]; // eye centre, so the eyes turn in place
J.LeftShoulder = [0.035, 1.435, -0.005];
J.LeftArm = [0.175, 1.44, -0.015];
J.LeftForeArm = add(J.LeftArm, ARM_DIR, UPPER);
J.LeftHand = add(J.LeftForeArm, ARM_DIR, FORE);
J.LeftUpLeg = [0.09, 0.935, 0.0];
J.LeftLeg = [0.1, 0.51, 0.012];
J.LeftFoot = [0.105, 0.09, -0.025];
J.LeftToeBase = [0.11, 0.025, 0.105];
J.LeftToe_End = [0.112, 0.025, 0.2];

const BONES = [
  ['Hips', null], ['Spine', 'Hips'], ['Spine1', 'Spine'], ['Spine2', 'Spine1'], ['Neck', 'Spine2'], ['Head', 'Neck'],
  ['HeadTop_End', 'Head'], ['LeftEye', 'Head'], ['RightEye', 'Head'],
];
for (const S of ['Left', 'Right']) {
  BONES.push([`${S}Shoulder`, 'Spine2'], [`${S}Arm`, `${S}Shoulder`], [`${S}ForeArm`, `${S}Arm`], [`${S}Hand`, `${S}ForeArm`]);
  for (const f of Object.keys(FINGERS))
    for (let i = 1; i <= 4; i++) BONES.push([`${S}Hand${f}${i}`, i === 1 ? `${S}Hand` : `${S}Hand${f}${i - 1}`]);
  BONES.push([`${S}UpLeg`, 'Hips'], [`${S}Leg`, `${S}UpLeg`], [`${S}Foot`, `${S}Leg`], [`${S}ToeBase`, `${S}Foot`], [`${S}Toe_End`, `${S}ToeBase`]);
}
// finger joint positions
for (const [f, d] of Object.entries(FINGERS)) {
  let p = d.base;
  const dir = norm(d.dir);
  for (let i = 1; i <= 4; i++) {
    J[`LeftHand${f}${i}`] = handLocalToWorld(p);
    J[`LeftHand${f}${i}_local`] = p;
    if (i <= 3) p = add(p, dir, d.len[i - 1]);
  }
}
export function jointPos(name) {
  if (J[name]) return J[name];
  if (name.startsWith('Right')) {
    const l = J['Left' + name.slice(5)];
    return [-l[0], l[1], l[2]];
  }
  throw new Error('no joint ' + name);
}
export const BONE_LIST = BONES;
export const PARENT = Object.fromEntries(BONES);
export const CHILD = {};
for (const [b, p] of BONES) if (p && !CHILD[p]) CHILD[p] = b;
// preferred child (segment end) for weighting
Object.assign(CHILD, { Hips: 'Spine', Spine2: 'Neck', Head: 'HeadTop_End', LeftHand: 'LeftHandMiddle1', RightHand: 'RightHandMiddle1' });

export function buildSkeleton() {
  const bones = {};
  for (const [name, parent] of BONES) {
    const b = new THREE.Bone();
    b.name = name;
    const p = jointPos(name);
    const pp = parent ? jointPos(parent) : [0, 0, 0];
    b.position.set(p[0] - pp[0], p[1] - pp[1], p[2] - pp[2]);
    if (parent) bones[parent].add(b);
    bones[name] = b;
  }
  bones.Hips.updateMatrixWorld(true);
  const list = BONES.map(([n]) => bones[n]);
  return { bones, skeleton: new THREE.Skeleton(list), root: bones.Hips, index: Object.fromEntries(BONES.map(([n], i) => [n, i])) };
}

// ---------- weighting ----------
function segParam(p, a, b) {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const l2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
  const t = ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / l2;
  const tc = clamp(t, 0, 1);
  const d = Math.hypot(p[0] - a[0] - ab[0] * tc, p[1] - a[1] - ab[1] * tc, p[2] - a[2] - ab[2] * tc);
  return { t, d, len: Math.sqrt(l2) };
}

// chain weighting: bones in order, each segment from bone to next joint (or `end`).
// blend: half-width (metres) of the blend zone around each joint.
export function chainWeights(chain, { end, blend = 0.04, ends = {} } = {}) {
  const segs = chain.map((b, i) => {
    const a = jointPos(b);
    const e = i < chain.length - 1 ? jointPos(chain[i + 1]) : ends[b] ? ends[b] : end ? jointPos(end) : jointPos(CHILD[b]);
    return { b, a, e };
  });
  return (p) => {
    let best = 0, bd = Infinity, bt = 0, bl = 1;
    segs.forEach((s, i) => {
      const r = segParam(p, s.a, s.e);
      if (r.d < bd - 1e-9) { bd = r.d; best = i; bt = r.t; bl = r.len; }
    });
    const s = bt * bl; // distance along segment
    const out = [[segs[best].b, 1]];
    if (best < segs.length - 1) {
      const w = smoothstep(bl - blend, bl + blend, s) * 0.5;
      if (w > 0) { out[0][1] -= w; out.push([segs[best + 1].b, w]); }
    }
    if (best > 0) {
      const w = (1 - smoothstep(-blend, blend, s)) * 0.5;
      if (w > 0) { out[0][1] -= w; out.push([segs[best - 1].b, w]); }
    }
    return out;
  };
}

// nearest-primitive weighting: prims [{f: sdf, bone}], sigma softness
export function primWeights(prims, sigma = 0.004) {
  return (p) => {
    const ds = prims.map((q) => q.f(p));
    const m = Math.min(...ds);
    const acc = {};
    ds.forEach((d, i) => { const w = Math.exp(-(d - m) / sigma); acc[prims[i].bone] = (acc[prims[i].bone] || 0) + w; });
    return Object.entries(acc);
  };
}

export const single = (bone) => () => [[bone, 1]];

export function applyWeights(geo, weightFn, index) {
  const P = geo.attributes.position.array;
  const n = P.length / 3;
  const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
  for (let v = 0; v < n; v++) {
    let ws = weightFn([P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]).filter((w) => w[1] > 1e-4);
    // merge duplicate bones
    const m = {};
    for (const [b, w] of ws) m[b] = (m[b] || 0) + w;
    ws = Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 4);
    const tot = ws.reduce((s, w) => s + w[1], 0) || 1;
    ws.forEach(([b, w], k) => {
      if (index[b] === undefined) throw new Error('unknown bone ' + b);
      si[v * 4 + k] = index[b]; sw[v * 4 + k] = w / tot;
    });
  }
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  return geo;
}

// blend two weight functions: t(p) in [0,1] chooses B
export const blendWeights = (A, B, t) => (p) => {
  const k = t(p);
  if (k <= 0) return A(p);
  if (k >= 1) return B(p);
  return [...A(p).map(([b, w]) => [b, w * (1 - k)]), ...B(p).map(([b, w]) => [b, w * k])];
};
