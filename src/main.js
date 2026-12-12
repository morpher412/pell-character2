// Viewer / render / export harness. Exposes window.api for the Playwright driver.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { buildPell } from './pell.js';
import { MeshoptSimplifier } from 'meshoptimizer/simplifier';
import { POSES, applyPose, poseClips } from './poses.js';
import { J } from './rig.js';
import { HC, paintRot } from './head.js';

const W = 900, H = 1200;
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setSize(W, H);
renderer.setPixelRatio(1);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.45;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#10262a');
// game look: warm amber key from above-left, cool teal rim from behind
const key = new THREE.DirectionalLight('#ffc894', 5.0);
key.position.set(-1.8, 3.4, 2.6);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
Object.assign(key.shadow.camera, { left: -1.2, right: 1.2, top: 2.2, bottom: -0.2, near: 0.5, far: 10 });
key.shadow.bias = -0.0004;
key.shadow.normalBias = 0.01;
scene.add(key);
const rim = new THREE.DirectionalLight('#4fd1c5', 0.3);
rim.position.set(1.6, 1.6, -3.4);
scene.add(rim);
const rim2 = new THREE.DirectionalLight('#3aa6a0', 0.0);
rim2.position.set(-2.0, 1.5, -2.5);
scene.add(rim2);
scene.add(new THREE.HemisphereLight('#aca297', '#ad8972', 1.1));
const fill = new THREE.DirectionalLight('#e4cebb', 0.75);
fill.position.set(2, 1.2, 3);
scene.add(fill);
const backFill = new THREE.DirectionalLight('#9a7a5e', 2.0); // warm bounce so the back still reads (no teal flood)
backFill.position.set(-0.5, 3, -3);
scene.add(backFill);
const ground = new THREE.Mesh(new THREE.CircleGeometry(2, 48), new THREE.MeshStandardMaterial({ color: '#141210', roughness: 1 }));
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
let currentPose = 'rest';
// thin teal rim (render look): a fresnel edge on the side facing the rim light, instead of a back light
// that would flood every back-facing surface teal
const rimUniforms = { rimDir: { value: new THREE.Vector3() }, rimColor: { value: new THREE.Color('#4fd1c5').multiplyScalar(1.1) } };
function addRim(mat, e0 = 0.72, k = 1, guard = false) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, rimUniforms);
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', 'uniform vec3 rimDir; uniform vec3 rimColor;\nvoid main() {')
      .replace('#include <opaque_fragment>', `{
        vec3 V = normalize(vViewPosition);
        float edge = (1.0 - clamp(dot(normal, V), 0.0, 1.0))${guard ? ' * smoothstep(-0.12, 0.0, dot(normal, V))' : ''};
        float side = clamp(dot(normal, rimDir) * 1.2 + 0.1, 0.0, 1.0);
        float amber = smoothstep(0.24, 0.95, dot(normal, vec3(-0.83, 0.55, 0.0)));
        vec3 gold = vec3(1.0, 0.47, 0.135) * amber * smoothstep(0.44, 0.97, edge);
        vec3 teal = rimColor * smoothstep(${e0.toFixed(2)}, 0.97, edge) * side * ${k.toFixed(2)};
        vec3 reflection = ${guard ? 'min(vec3(0.32), diffuseColor.rgb * 3.5)' : '0.18 + 0.95 * diffuseColor.rgb'};
        if (gl_FrontFacing) outgoingLight += gold * reflection + teal * (0.26 + 0.9 * diffuseColor.rgb);
      }
      #include <opaque_fragment>`);
  };
  // (three.js caches programs by the onBeforeCompile source: each rim variant needs its own key)
  mat.customProgramCacheKey = () => `rim-${e0}-${k}-${guard}`;
  mat.needsUpdate = true;
}
const camera = new THREE.PerspectiveCamera(30, W / H, 0.05, 50);

const VIEWS = {
  front: { az: 0, el: 0.05, dist: 4.6, target: [0, 0.92, 0], fov: 30 },
  threeq: { az: 30, el: 0.08, dist: 4.6, target: [0, 0.92, 0], fov: 30 },
  threeqL: { az: -35, el: 0.08, dist: 4.6, target: [0, 0.92, 0], fov: 30 },
  side: { az: 90, el: 0.05, dist: 4.6, target: [0, 0.92, 0], fov: 30 },
  back: { az: 180, el: 0.08, dist: 4.6, target: [0, 0.92, 0], fov: 30 },
  bust: { az: 22, el: 0.04, dist: 2.0, target: [0, 1.4, 0], fov: 30 },
  face: { az: 0, el: 0.0, dist: 0.9, target: [0, 1.66, 0], fov: 30, follow: true },
  face34: { az: 30, el: 0.02, dist: 0.9, target: [0, 1.66, 0], fov: 30, follow: true },
  faceSide: { az: 90, el: 0.0, dist: 0.9, target: [0, 1.66, 0], fov: 30 },
  eyes: { az: 12, el: 0.0, dist: 0.42, target: [0, 1.655, 0.05], fov: 30 },
  eyeZoom: { az: 0, el: 0.0, dist: 0.22, target: [-0.03, 1.678, 0.06], fov: 30 },
  faceBack: { az: 160, el: 0.15, dist: 0.9, target: [0, 1.66, 0], fov: 30 },
  faceSideR: { az: -90, el: 0.0, dist: 0.9, target: [0, 1.66, 0], fov: 30 },
  faceC: { az: 0, el: 0.02, dist: 0.5, target: [0, 1.64, 0], fov: 30 },
  faceC34: { az: -28, el: 0.02, dist: 0.5, target: [0, 1.64, 0], fov: 30 },
  faceCSide: { az: -90, el: 0.0, dist: 0.55, target: [0, 1.64, 0], fov: 30 },
  eyesC: { az: -15, el: 0.02, dist: 0.26, target: [0, 1.672, 0.06], fov: 30 },
  mouthC: { az: -15, el: 0.0, dist: 0.26, target: [0, 1.62, 0.06], fov: 30 },
  headC: { az: 0, el: 0.05, dist: 0.7, target: [0, 1.66, 0], fov: 30 },
  headC34: { az: -30, el: 0.05, dist: 0.7, target: [0, 1.66, 0], fov: 30 },
  headCSide: { az: -90, el: 0.05, dist: 0.7, target: [0, 1.66, 0], fov: 30 },
  headCBack: { az: 150, el: 0.15, dist: 0.7, target: [0, 1.66, 0], fov: 30 },
  hairTop: { az: -20, el: 0.35, dist: 0.45, target: [0, 1.74, 0.02], fov: 30 },
  faceN: { az: -8, el: 0.02, dist: 0.74, target: [0, 1.65, 0.02], fov: 30, follow: true },
  faceN34: { az: -32, el: 0.02, dist: 0.74, target: [0, 1.65, 0.02], fov: 30, follow: true },
  lapC: { az: -20, el: 0.35, dist: 1.1, target: [0, 0.75, 0.25], fov: 30 },
  bustL: { az: -28, el: 0.04, dist: 1.9, target: [0.06, 1.44, 0], fov: 30 },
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

// the approved neutral bust painting (projected onto the face at build time)
const paintReady = (async () => {
  const im = new Image();
  im.src = 'refs/neutral.png';
  await im.decode();
  const c = document.createElement('canvas');
  c.width = im.width; c.height = im.height;
  const g = c.getContext('2d');
  g.drawImage(im, 0, 0);
  return g.getImageData(0, 0, c.width, c.height);
})();
let paintData = null;
let loaded = null;
window.api = {
  // load an exported GLB back in, hide the procedural build, and pose it with one of its clips
  async verify(b64, clipName) {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    if (!loaded) {
      const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(bin.buffer, '');
      loaded = gltf;
      gltf.scene.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = !['Face', 'Eye', 'Eyelids', 'Hair'].includes(o.material.name); o.frustumCulled = false; if (o.material.name === 'Hair') o.material.alphaToCoverage = true; } });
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
    pell = buildPell({ paint: paintData, ...opts });
    scene.add(pell.group);
    // the hair's normals follow the whole mane: only its outer edge catches the rim, less of it, and never the
    // inside of the mane where those normals face away from the camera
    for (const m of Object.values(pell.meshes)) m.material.name === 'Hair' ? addRim(m.material, 0.93, 0.35, true) : addRim(m.material);
    return { ms: Math.round(performance.now() - t0), tris: pell.tris, stats: pell.stats };
  },
  lights(mode) {
    const neutral = mode === 'neutral';
    key.color.set(neutral ? '#ffffff' : '#ffc98f');
    rim.visible = rim2.visible = !neutral;
    if (mode === 'noshadow') key.castShadow = false;
    if (mode === 'flat') for (const m of Object.values(pell.meshes)) m.material = new THREE.MeshBasicMaterial({ vertexColors: true, map: m.material.map });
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
  // orthographic camera matching a fitted painting view (head-local yaw/pitch/roll, px per metre, head-origin pixel), cropped to x0..x1, y0..y1
  renderPaint(c) {
    const { yaw, pitch, roll, s, tx, ty, x0, y0, x1, y1, px = 2 } = c;
    const R = paintRot(yaw, pitch, roll);
    const ax = (i) => new THREE.Vector3(R[i][0], R[i][1], R[i][2]);
    const hb = pell.rig.bones.Head; hb.updateWorldMatrix(true, false);
    const hc = new THREE.Vector3(...HC).sub(new THREE.Vector3(...J.Head)).applyMatrix4(hb.matrixWorld);
    const oc = new THREE.OrthographicCamera((x0 - tx) / s, (x1 - tx) / s, (ty - y0) / s, (ty - y1) / s, 0.05, 5);
    oc.matrixAutoUpdate = false;
    const m = new THREE.Matrix4().makeBasis(ax(0), ax(1), ax(2));
    m.setPosition(hc.clone().add(ax(2).multiplyScalar(1.5)));
    oc.matrix.copy(m); oc.matrixWorld.copy(m); oc.matrixWorldInverse.copy(m).invert(); oc.updateProjectionMatrix();
    const w = Math.round((x1 - x0) * px), h = Math.round((y1 - y0) * px);
    renderer.setSize(w, h);
    rimUniforms.rimDir.value.copy(rim.position).normalize().transformDirection(oc.matrixWorldInverse);
    renderer.render(scene, oc);
    const url = renderer.domElement.toDataURL('image/png');
    renderer.setSize(W, H);
    return url;
  },
  faceTex() { return pell.materials.Face.map.image.toDataURL('image/png'); },
  only(mats) {
    for (const [k, m] of Object.entries(pell.meshes)) m.visible = !mats || mats.includes(k);
    return true;
  },
  pose(name) {
    applyPose(pell, name);
    currentPose = name;
    crate.visible = name === 'resting';
    return true;
  },
  render(view, override = {}) {
    const framing = view === 'bustL' && currentPose === 'pointing' ? { az: -13, dist: 2.55, target: [0.22, 1.39, 0.08] } : {};
    const v = { ...VIEWS[view], ...framing, ...override };
    if (v.follow && pell) {
      // frame the head where the pose puts it: offset from the rest-pose head centre, carried by the Head bone
      const hb = pell.rig.bones.Head;
      hb.updateWorldMatrix(true, false);
      const rest = new THREE.Vector3(...J.Head);
      const t = new THREE.Vector3(...v.target).sub(rest).applyMatrix4(hb.matrixWorld);
      v.target = t.toArray();
    }
    setView(v);
    camera.updateMatrixWorld();
    rimUniforms.rimDir.value.copy(rim.position).normalize().transformDirection(camera.matrixWorldInverse);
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
Promise.all([MeshoptSimplifier.ready, paintReady]).then(([, p]) => { paintData = p; window.apiReady = true; });
