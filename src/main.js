// Viewer / render / export harness. Exposes window.api for the Playwright driver.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { buildPell } from './pell.js';
import { MeshoptSimplifier } from 'meshoptimizer/simplifier';
import { POSES, applyPose, poseClips } from './poses.js';

const W = 900, H = 1200;
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setSize(W, H);
renderer.setPixelRatio(1);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.45;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#10262a');
// game look: warm amber key from above-left, cool teal rim from behind
const key = new THREE.DirectionalLight('#ffc98f', 3.0);
key.position.set(-2.2, 3.6, 2.4);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
Object.assign(key.shadow.camera, { left: -1.2, right: 1.2, top: 2.2, bottom: -0.2, near: 0.5, far: 10 });
key.shadow.bias = -0.0004;
key.shadow.normalBias = 0.01;
scene.add(key);
const rim = new THREE.DirectionalLight('#4fd1c5', 2.6);
rim.position.set(1.8, 2.2, -2.8);
scene.add(rim);
const rim2 = new THREE.DirectionalLight('#3aa6a0', 1.2);
rim2.position.set(-2.0, 1.5, -2.5);
scene.add(rim2);
scene.add(new THREE.HemisphereLight('#8a9ca0', '#3a2a1e', 1.1));
const fill = new THREE.DirectionalLight('#c9a98a', 0.5);
fill.position.set(2, 1.2, 3);
scene.add(fill);
const ground = new THREE.Mesh(new THREE.CircleGeometry(2, 48), new THREE.MeshStandardMaterial({ color: '#1d2a2a', roughness: 1 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

// render-only seat for the resting pose (not exported)
const crate = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.46, 0.42), new THREE.MeshStandardMaterial({ color: '#4a3a2c', roughness: 1 }));
crate.position.set(0, 0.23, -0.1);
crate.castShadow = crate.receiveShadow = true;
crate.visible = false;
scene.add(crate);
let pell = null;
const camera = new THREE.PerspectiveCamera(30, W / H, 0.05, 50);

const VIEWS = {
  front: { az: 0, el: 0.05, dist: 4.6, target: [0, 0.92, 0], fov: 30 },
  threeq: { az: 30, el: 0.08, dist: 4.6, target: [0, 0.92, 0], fov: 30 },
  threeqL: { az: -35, el: 0.08, dist: 4.6, target: [0, 0.92, 0], fov: 30 },
  side: { az: 90, el: 0.05, dist: 4.6, target: [0, 0.92, 0], fov: 30 },
  back: { az: 180, el: 0.08, dist: 4.6, target: [0, 0.92, 0], fov: 30 },
  bust: { az: 22, el: 0.04, dist: 2.0, target: [0, 1.4, 0], fov: 30 },
  face: { az: 0, el: 0.0, dist: 0.9, target: [0, 1.66, 0], fov: 30 },
  face34: { az: 30, el: 0.02, dist: 0.9, target: [0, 1.66, 0], fov: 30 },
  faceSide: { az: 90, el: 0.0, dist: 0.9, target: [0, 1.66, 0], fov: 30 },
  eyes: { az: 12, el: 0.0, dist: 0.42, target: [0, 1.655, 0.05], fov: 30 },
  eyeZoom: { az: 0, el: 0.0, dist: 0.22, target: [-0.03, 1.678, 0.06], fov: 30 },
  faceBack: { az: 160, el: 0.15, dist: 0.9, target: [0, 1.66, 0], fov: 30 },
  faceSideR: { az: -90, el: 0.0, dist: 0.9, target: [0, 1.66, 0], fov: 30 },
  bustL: { az: -28, el: 0.04, dist: 2.0, target: [0.08, 1.4, 0], fov: 30 },
  chest: { az: 0, el: 0.05, dist: 1.2, target: [0, 1.3, 0], fov: 30 },
  brooch: { az: -10, el: 0.05, dist: 0.45, target: [-0.1, 1.37, 0.12], fov: 30 },
  hip: { az: 60, el: 0.05, dist: 1.3, target: [0.12, 0.88, 0], fov: 30 },
  seatedL: { az: -22, el: 0.1, dist: 2.6, target: [0, 0.85, 0.05], fov: 30 },
  fullL: { az: -28, el: 0.06, dist: 4.4, target: [0, 0.92, 0], fov: 30 },
  hands: { az: 0, el: 0.6, dist: 1.0, target: [0.5, 1.1, 0], fov: 30 },
  seated: { az: 25, el: 0.12, dist: 3.4, target: [0, 0.8, 0], fov: 30 },
};

function setView(v) {
  const az = THREE.MathUtils.degToRad(v.az);
  const t = new THREE.Vector3(...v.target);
  camera.fov = v.fov;
  camera.position.set(t.x + Math.sin(az) * Math.cos(v.el) * v.dist, t.y + Math.sin(v.el) * v.dist, t.z + Math.cos(az) * Math.cos(v.el) * v.dist);
  camera.lookAt(t);
  camera.updateProjectionMatrix();
}

let loaded = null;
window.api = {
  // load an exported GLB back in, hide the procedural build, and pose it with one of its clips
  async verify(b64, clipName) {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    if (!loaded) {
      const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(bin.buffer, '');
      loaded = gltf;
      gltf.scene.traverse((o) => { if (o.isMesh) { o.castShadow = o.receiveShadow = true; o.frustumCulled = false; } });
      scene.add(gltf.scene);
      if (pell) pell.group.visible = false;
    }
    const info = { clips: loaded.animations.map((a) => a.name), meshes: [], bones: 0, tris: 0, materials: new Set() };
    loaded.scene.traverse((o) => {
      if (o.isBone) info.bones++;
      if (o.isMesh) { info.meshes.push(o.name); info.tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; info.materials.add(o.material.name + (o.material.map ? '+tex' : '')); }
    });
    info.materials = [...info.materials];
    const mixer = new THREE.AnimationMixer(loaded.scene);
    mixer.stopAllAction();
    const clip = loaded.animations.find((a) => a.name === clipName);
    if (clip) { mixer.clipAction(clip).play(); mixer.update(0.5); }
    loaded.scene.updateMatrixWorld(true);
    crate.visible = clipName === 'Resting';
    return info;
  },
  build(opts = {}) {
    if (pell) scene.remove(pell.group);
    const t0 = performance.now();
    pell = buildPell(opts);
    scene.add(pell.group);
    return { ms: Math.round(performance.now() - t0), tris: pell.tris, stats: pell.stats };
  },
  lights(mode) {
    const neutral = mode === 'neutral';
    key.color.set(neutral ? '#ffffff' : '#ffc98f');
    rim.visible = rim2.visible = !neutral;
    return true;
  },
  inspect(mat) {
    const g = pell.meshes[mat].geometry;
    const c = g.attributes.color.array, p = g.attributes.position.array;
    let mn = 9, mx = 0, frontC = null, fz = -9;
    for (let i = 0; i < c.length; i += 3) { const v = c[i] + c[i + 1] + c[i + 2]; mn = Math.min(mn, v); mx = Math.max(mx, v); if (p[i + 2] > fz) { fz = p[i + 2]; frontC = [c[i], c[i + 1], c[i + 2], p[i], p[i + 1], p[i + 2]]; } }
    return { n: c.length / 3, mn, mx, frontC, morph: !!g.morphAttributes.position };
  },
  debug() {
    const out = {};
    for (const n of ['LeftArm', 'LeftForeArm', 'LeftHand', 'LeftHandMiddle4', 'RightHand', 'Hips']) out[n] = pell.rig.bones[n].getWorldPosition(new THREE.Vector3()).toArray().map((v) => +v.toFixed(3));
    return out;
  },
  only(mats) {
    for (const [k, m] of Object.entries(pell.meshes)) m.visible = !mats || mats.includes(k);
    return true;
  },
  pose(name) {
    applyPose(pell, name);
    crate.visible = name === 'resting';
    return true;
  },
  render(view, override = {}) {
    setView({ ...VIEWS[view], ...override });
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL('image/png');
  },
  async exportGLB() {
    applyPose(pell, 'rest');
    const exporter = new GLTFExporter();
    const clips = poseClips(pell);
    const buf = await exporter.parseAsync(pell.group, { binary: true, animations: clips, onlyVisible: true });
    let s = '';
    const b = new Uint8Array(buf);
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return btoa(s);
  },
};
MeshoptSimplifier.ready.then(() => { window.apiReady = true; });
