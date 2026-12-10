// Hands: built in the canonical hand frame (+X fingers, -Y palm, +Z thumb), A-posed into world.
import { roundCone, roundBox, ellipsoid, union, smin } from './sdf.js';
import { sdfMesh, mapPoints, mirrorMesh, srgb, mix } from './geo.js';
import { FINGERS, handLocalToWorld, handWorldToLocal, primWeights } from './rig.js';

export function buildHand() {
  const prims = [];
  const palm = roundBox([0.05, 0.0, 0.0], [0.05, 0.0135, 0.039], 0.012);
  const thenar = ellipsoid([0.03, -0.008, 0.024], [0.032, 0.013, 0.018]);
  const hypo = ellipsoid([0.04, -0.008, -0.025], [0.04, 0.011, 0.013]);
  const wrist = roundCone([-0.07, 0.0, 0.0], [0.005, 0.0, 0.0], 0.024, 0.025);
  prims.push({ f: palm, bone: 'LeftHand' }, { f: thenar, bone: 'LeftHand' }, { f: hypo, bone: 'LeftHand' });
  prims.push({ f: roundCone([-0.07, 0, 0], [-0.03, 0, 0], 0.024, 0.024), bone: 'LeftForeArm' }, { f: roundCone([-0.03, 0, 0], [0.005, 0, 0], 0.024, 0.025), bone: 'LeftHand' });
  const fingerSegs = [];
  for (const [name, d] of Object.entries(FINGERS)) {
    const l = Math.hypot(...d.dir);
    const dir = d.dir.map((v) => v / l);
    let p = d.base;
    if (name === 'Thumb') {
      // metacarpal web into the palm
      const m = roundCone([0.012, -0.004, 0.01], p, 0.014, d.r[0]);
      fingerSegs.push(m); prims.push({ f: m, bone: 'LeftHand' });
    }
    for (let i = 0; i < 3; i++) {
      // gentle natural curl downward for the rest pose
      const dd = [dir[0], dir[1] - 0.05 * i, dir[2]];
      const q = [p[0] + dd[0] * d.len[i], p[1] + dd[1] * d.len[i], p[2] + dd[2] * d.len[i]];
      const seg = roundCone(p, q, d.r[i], i < 2 ? d.r[i + 1] : d.r[i] * 0.85);
      fingerSegs.push(seg);
      prims.push({ f: seg, bone: `LeftHand${name}${i + 1}` });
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
  const raw = sdfMesh(f, [-0.075, -0.04, -0.055], [0.22, 0.035, 0.115], 0.0034, { targetTris: 4000, maxError: 0.002 });
  const world = mapPoints(raw, (q) => handLocalToWorld(q, 1));
  // weights computed in local frame
  const pw = primWeights(prims, 0.003);
  return { raw: world, weights: (p) => pw(handWorldToLocal(p)), sdf: (p) => f(handWorldToLocal(p)) };
}
