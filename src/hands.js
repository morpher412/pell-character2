// Hands: built in the canonical hand frame (+X fingers, -Y palm, +Z thumb), A-posed into world.
import { roundCone, roundBox, ellipsoid, union, smin, smoothstep, fbm } from './sdf.js';
import { Vector3 } from 'three';
import { HEAD_COLORS } from './head.js';
import { sdfMesh, mapPoints, srgb, mix } from './geo.js';
import { FINGERS, handLocalToWorld, handWorldToLocal, primWeights } from './rig.js';

export function buildHand() {
  const prims = [];
  const palm = roundBox([0.05, 0.0, 0.0], [0.05, 0.0135, 0.039], 0.012);
  const thenar = ellipsoid([0.03, -0.008, 0.024], [0.032, 0.013, 0.018]);
  const hypo = ellipsoid([0.04, -0.008, -0.025], [0.04, 0.011, 0.013]);
  const wrist = roundCone([-0.07, 0.0, 0.0], [0.005, 0.0, 0.0], 0.024, 0.025);
  prims.push({ f: palm, bone: 'LeftHand' }, { f: thenar, bone: 'LeftHand' }, { f: hypo, bone: 'LeftHand' });
  prims.push({ f: roundCone([-0.07, 0, 0], [-0.03, 0, 0], 0.024, 0.024), bone: 'LeftForeArm' }, { f: roundCone([-0.03, 0, 0], [0.005, 0, 0], 0.024, 0.025), bone: 'LeftHand' });
  const fingerSegs = [], digits = [];
  for (const [name, d] of Object.entries(FINGERS)) {
    const l = Math.hypot(...d.dir);
    const dir = d.dir.map((v) => v / l);
    let p = d.base;
    const joints = [p];
    digits.push({ name, joints });
    if (name === 'Thumb') {
      // metacarpal web into the palm
      const m = roundCone([0.012, -0.004, 0.01], p, 0.014, d.r[0]);
      fingerSegs.push(m); prims.push({ f: m, bone: 'LeftHand' });
    }
    for (let i = 0; i < 3; i++) {
      // gentle natural curl downward for the rest pose
      const dd = [dir[0], dir[1] - 0.05 * i, dir[2]];
      const q = [p[0] + dd[0] * d.len[i], p[1] + dd[1] * d.len[i], p[2] + dd[2] * d.len[i]];
      const seg = roundCone(p, q, d.r[i], i < 2 ? d.r[i + 1] : d.r[i] * 0.98);
      // Add fullness on the palm and knuckle sides without bridging
      // neighbouring fingers across the narrow web.
      const pad = (v) => [v[0], v[1] - 0.0022, v[2]];
      fingerSegs.push(seg, roundCone(pad(p), pad(q), d.r[i] * 0.97, (d.r[i + 1] ?? d.r[i]) * 0.96));
      if (i < 2) fingerSegs.push(ellipsoid(q, [0.009, d.r[i + 1] + 0.0018, d.r[i + 1] + 0.0004]));
      prims.push({ f: seg, bone: `LeftHand${name}${i + 1}` });
      joints.push(q);
      p = q;
    }
  }
  const knuckles = roundCone([0.094, 0.009, 0.028], [0.088, 0.008, -0.03], 0.006, 0.005);
  const f = (q) => {
    let d = union(0.012, palm, thenar, hypo, wrist)(q);
    d = smin(d, knuckles(q), 0.008);
    let fd = fingerSegs[0](q);
    for (let i = 1; i < fingerSegs.length; i++) fd = Math.min(fd, fingerSegs[i](q));
    return smin(d, fd, 0.007);
  };
  const raw = sdfMesh(f, [-0.075, -0.058, -0.055], [0.22, 0.035, 0.115], 0.0026, { targetTris: 5200, maxError: 0.0018 });
  const world = mapPoints(raw, (q) => handLocalToWorld(q, 1));
  // weights computed in local frame
  const pw = primWeights(prims, 0.003);
  // Follow the actual joint centres, including the thumb's oblique axis.
  const crease = srgb('#502718'), tan = srgb('#755845'), flush = srgb('#884e3a');
  const color = (p) => {
    const [x,y,z] = handWorldToLocal(p);
    const back = smoothstep(-0.005, 0.012, y);
    const grain = fbm(x * 123, y * 153, z * 245, 3);
    let c = mix(tan, HEAD_COLORS.skinDark, 0.28 + grain * 0.23);
    let value = 0.78 + 0.24 * grain;
    for (const { name, joints } of digits) {
      const [a] = joints;
      if (name !== 'Thumb') {
        const dz = z - a[2] * (0.36 + 0.64 * x / a[0]);
        const tendon = back * smoothstep(0, 0.04, x) * smoothstep(a[0], 0.072, x);
        value += tendon * (0.22 * smoothstep(0.005, 0, Math.abs(dz)) - 0.13 * smoothstep(0.005, 0, Math.abs(dz - 0.006)));
      }
      for (let i = 0; i < 3; i++) {
        const [u,v,w] = joints[i];
        const dist = Math.hypot(x - u, y - v, z - w);
        if (dist > 0.022) continue;
        const r = i ? 0.013 : 0.021;
        c = mix(c, flush, 0.41 * smoothstep(r, r * 0.47, dist));
        const fold = x - u + (name === 'Thumb' ? 0.9 * (z - w) : 0.18 * Math.abs(z - w));
        const weight = smoothstep(r, 0.007, dist);
        c = mix(c, crease, weight * 0.78 * smoothstep(0.0035, 0, Math.abs(fold + 0.002)));
        value += 0.22 * weight * smoothstep(0.004, 0, Math.abs(fold - 0.002));
      }
    }
    const web = Math.min(Math.abs(z - 0.017), Math.abs(z + 0.002), Math.abs(z + 0.02));
    value *= 1 - 0.47 * smoothstep(0.081, 0.1, x) * smoothstep(0.13, 0.103, x) * smoothstep(0.006, 0, web);
    return c.map((k) => k * value);
  };

  // Rounded nail plates sit on the distal segments. Sample their surface
  // along the local nail normal so the thumb can roll onto its side.
  const nails = { positions: [], indices: [] };
  for (const { name, joints } of digits) {
    const tip = new Vector3(...joints[3]);
    const axis = tip.clone().sub(new Vector3(...joints[2])).normalize();
    const up = name === 'Thumb' ? new Vector3(-0.75, 0.26, 0.62) : new Vector3(0, 1, 0);
    const across = axis.clone().cross(up).normalize();
    up.crossVectors(across, axis);
    const radius = FINGERS[name].r[2];
    const start = nails.positions.length / 3;
    for (let i = 0; i <= 6; i++) {
      for (let j = 0; j <= 6; j++) {
        const t = i / 3 - 1, s = j / 3 - 1;
        const q = tip.clone().addScaledVector(axis, radius * (t * (0.84 - 0.18 * s * s) - 0.33))
          .addScaledVector(across, radius * 0.58 * s * (1 - 0.14 * t * t));
        let height = radius;
        for (let k = 0; k < 6; k++) height -= f(q.clone().addScaledVector(up, height).toArray());
        const bulge = 0.0006 * (1 - s * s) * (1 - t * t);
        nails.positions.push(...handLocalToWorld(q.addScaledVector(up, height + bulge + 0.00014).toArray()));
        const a = start + i * 7 + j;
        if (i && j) nails.indices.push(a - 8, a - 7, a, a - 8, a, a - 1);
      }
    }
  }
  const nailColor = (p) => {
    const q = handWorldToLocal(p);
    let d = Infinity;
    for (const { joints } of digits) d = Math.min(d, Math.hypot(...q.map((v, i) => v - joints[3][i])));
    return mix(nailBed, cuticle, smoothstep(0.007, 0.011, d));
  };
  const nailBed = srgb('#a77862'), cuticle = srgb('#6f3625');
  const uv = ([x, y, z]) => {
    const q = handWorldToLocal([Math.abs(x), y, z]);
    return [q[0] * 11, (q[2] + 0.63 * q[1]) * 11];
  };
  return { raw: world, color, uv, nails, nailColor, weights: (p) => pw(handWorldToLocal(p)), sdf: (p) => f(handWorldToLocal(p)) };
}
