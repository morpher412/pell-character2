// Assembles Pell: builds every part, colours, weights, merges per material, binds to the skeleton.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { finalize, mirrorMesh } from './geo.js';
import { buildSkeleton, applyWeights, chainWeights, single } from './rig.js';
import { buildHead, buildHair, buildEye, buildLids, lidColor, HEAD_COLORS, paintFaceTexture } from './head.js';
import { buildHand } from './hands.js';
import { buildClothes } from './clothes.js';
import { makeTextures, makeMaterials } from './textures.js';

const swapSide = (b) => (b.startsWith('Left') ? 'Right' + b.slice(4) : b.startsWith('Right') ? 'Left' + b.slice(5) : b);
export const mirrorWeights = (fn) => (p) => fn([-p[0], p[1], p[2]]).map(([b, w]) => [swapSide(b), w]);

export function buildPell({ withClothes = true } = {}) {
  const T = makeTextures();
  const M = makeMaterials(T);
  M.Face = M.Skin.clone();
  M.Face.name = 'Face';
  M.Face.map = paintFaceTexture(THREE);
  const rig = buildSkeleton();
  const buckets = {};
  const stats = {};
  // part: { name, raw, mat, color|colorFn, weights, mirror?, opts }
  const addPart = (part) => {
    const geo = finalize(part.raw, { color: part.color, colorFn: part.colorFn, ...(part.opts || {}) });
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
  addPart({ name: 'head', raw: head.raw, mat: 'Face', colorFn: head.color, weights: chainWeights(['Neck', 'Head'], { blend: 0.03 }), opts: { jitter: 0.04, facetSize: 0.012, sdf: head.sdf, uvFn: head.uvFn, indexed: true } });
  const hair = buildHair();
  addPart({ name: 'hair', raw: hair.raw, mat: 'Hair', colorFn: hair.color, weights: single('Head'), opts: { jitter: 0.12, facetSize: 0.015, uvScale: 5, sdf: hair.sdf, indexed: true } });
  for (const s of [1, -1]) {
    const eye = buildEye(s);
    addPart({ name: 'eye' + s, raw: eye.raw, mat: 'Eye', colorFn: eye.color, weights: single(s > 0 ? 'LeftEye' : 'RightEye'), opts: { jitter: 0.0, indexed: true } });
  }
  // ---- hands ----
  const hand = buildHand();
  addPart({ name: 'hands', raw: hand.raw, mat: 'Skin', color: HEAD_COLORS.skin, weights: hand.weights, mirror: true, opts: { jitter: 0.06, facetSize: 0.015, uvScale: 6, sdf: hand.sdf, indexed: true } });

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
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    group.add(mesh);
    mesh.bind(rig.skeleton, new THREE.Matrix4());
    meshes[mat] = mesh;
  }

  // ---- eyelids with a blink/half-close morph ----
  const lidOpen = [], lidClosed = [];
  for (const s of [1, -1]) {
    const UP = 0.08, LO = -0.2;
    const o = buildLids(s, UP, LO); // narrowed, amused
    const c = buildLids(s, -0.12, -0.2); // closed
    const col = lidColor(o.center, o.r, UP, LO);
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
  group.add(lids);
  lids.bind(rig.skeleton, new THREE.Matrix4());
  meshes.Eyelids = lids;

  let tris = 0;
  group.traverse((o) => { if (o.isMesh) tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; });
  return { group, rig, meshes, materials: M, stats, tris };
}
