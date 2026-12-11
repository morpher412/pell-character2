// Assembles Pell: builds every part, colours, weights, merges per material, binds to the skeleton.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { finalize, mirrorMesh } from './geo.js';
import { buildSkeleton, applyWeights, chainWeights, single } from './rig.js';
import { buildHair } from './hair.js';
import { buildHead, buildEye, buildLids, lidColor, HEAD_COLORS, paintFaceTexture, BUST_CAM, HC, HS, HAIR_CC } from './head.js';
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
  lights: [{ dir: [-1.8, 3.4, 2.6], c: lin('#ffc894', 5.0) }, { dir: [2, 1.2, 3], c: lin('#b08a6a', 0.45) }, { dir: [-0.5, 3, -3], c: lin('#9a7a5e', 2.0) }],
  hemi: { sky: lin('#7a6250', 1.1), ground: lin('#2a1e16', 1.1) },
};
// the painted face's far (viewer's right) edge in the 1254px neutral bust: [y, x] pairs
const FAR_EDGE = [[100, 832], [200, 845], [250, 830], [280, 816], [320, 818], [350, 805], [380, 795], [400, 782], [440, 760], [470, 740]];
const farEdge = (v) => {
  if (v <= FAR_EDGE[0][0]) return FAR_EDGE[0][1];
  for (let i = 1; i < FAR_EDGE.length; i++) if (v <= FAR_EDGE[i][0]) { const [y0, x0] = FAR_EDGE[i - 1], [y1, x1] = FAR_EDGE[i]; return x0 + ((x1 - x0) * (v - y0)) / (y1 - y0); }
  return FAR_EDGE[FAR_EDGE.length - 1][1];
};
const toLocal = (p) => [(p[0] - HC[0]) / HS, (p[1] - HC[1]) / HS, (p[2] - HC[2]) / HS];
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
      // the approved neutral bust painting, projected from its own viewpoint, is the face's colour
      if (!paint) return;
      const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
      skinTone = bakeBust(geo, M.Face.map.image, paint, BUST_CAM, {
        toLocal,
        ...LIGHTS,
        gain: [1.5, 1.72, 1.98],
        // the far side of the face as painted ends at his hair: keep the painted hair off the far cheek
        paintMask: (u, v) => sm(farEdge(v) + 2, farEdge(v) - 12, u),
        mask: (l) => sm(-0.122, -0.104, l[1]) * sm(-0.1, -0.08, l[1] + 0.25 * Math.min(0, l[2] - 0.05)),
      }).ratio;
      M.Face.map.needsUpdate = true;
    },
    opts: { jitter: 0.04, facetSize: 0.012, sdf: head.sdf, uvFn: head.uvFn, indexed: true } });
  const hair = buildHair();
  addPart({ name: 'hairCap', raw: hair.cap, mat: 'Hair', weights: single('Head'), post: (g) => { capGeo = g; }, opts: { jitter: 0.05, facetSize: 0.01, indexed: true } });
  addPart({
    name: 'hair', raw: hair.locks, mat: 'Hair', weights: single('Head'),
    // the painting's hair colour (golden lit locks, the grey streak) where the bust shows it
    post: (g) => paint && projectColors([g, capGeo], [headGeo, capGeo, g], paint, BUST_CAM, { toLocal, pw: [hair.locks.projW, null], ...LIGHTS, delight: 0.5, gain: [1.25, 1.3, 1.42], strength: 1, centre: HAIR_CC }),
    opts: { jitter: 0.08, facetSize: 0.012, indexed: true },
  });
  for (const s of [1, -1]) {
    const eye = buildEye(s);
    addPart({ name: 'eye' + s, raw: eye.raw, mat: 'Eye', colorFn: eye.color, weights: single(s > 0 ? 'LeftEye' : 'RightEye'), opts: { jitter: 0.0, indexed: true } });
  }
  // ---- hands ----
  const hand = buildHand();
  addPart({ name: 'hands', raw: hand.raw, mat: 'Skin', colorFn: hand.color, weights: hand.weights, mirror: true, opts: { jitter: 0.1, facetSize: 0.012, uvScale: 6, sdf: hand.sdf, indexed: true } });

  // ---- clothes & gear ----
  if (withClothes) for (const p of buildClothes()) addPart(p);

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
