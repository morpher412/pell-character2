// Drop-in runtime for Pell in a three.js game.
//
//   import { PellCharacter } from './PellCharacter.js';
//   const pell = await PellCharacter.load('/models/pell_meshopt.glb');
//   scene.add(pell.root);
//   pell.play('Neutral');
//   // in your loop:  pell.update(deltaSeconds);
//
// Works with all three exported files (raw, quantized, meshopt-compressed).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

export class PellCharacter {
  /** Load the GLB and return a ready PellCharacter. */
  static async load(url, { shadows = true, loader } = {}) {
    const l = loader ?? new GLTFLoader();
    l.setMeshoptDecoder(MeshoptDecoder);
    const gltf = await l.loadAsync(url);
    return new PellCharacter(gltf, { shadows });
  }

  constructor(gltf, { shadows = true } = {}) {
    /** Add this to your scene. 1 unit = 1 m, feet at the origin, facing +Z. */
    this.root = gltf.scene;
    this.root.name = 'Pell';
    this.clips = gltf.animations; // Neutral, Pointing, Resting
    this.mixer = new THREE.AnimationMixer(this.root);
    this.actions = {};
    for (const clip of this.clips) {
      const a = this.mixer.clipAction(clip);
      a.setLoop(THREE.LoopRepeat, Infinity);
      this.actions[clip.name] = a;
    }
    this.current = null;
    this.bones = {};
    this.lids = null;
    this.root.traverse((o) => {
      if (o.isBone) this.bones[o.name] = o;
      if (o.isMesh) {
        o.castShadow = shadows;
        // the face is a projection of the painted bust, its shadows are painted in: it receives none
        o.receiveShadow = shadows && !['Face', 'Eye', 'Eyelids', 'Hair'].includes(o.material.name);
        // skinned meshes move away from their bind-pose bounds; avoid popping out of view
        o.frustumCulled = false;
        // the hair ribbons' cut-out edges, smoothed by the multisampling (needs an antialiased renderer)
        if (o.material.name === 'Hair') o.material.alphaToCoverage = true;
        if (o.morphTargetDictionary && 'EyesClosed' in o.morphTargetDictionary) this.lids = o;
      }
    });
    this._lidIndex = this.lids ? this.lids.morphTargetDictionary.EyesClosed : -1;
    this.eyesClosed = 0; // used when no clip drives the lids
    this.blinking = true;
    this._blinkT = 0;
    this._nextBlink = 2 + Math.random() * 3;
  }

  /** Crossfade to a pose clip: 'Neutral' | 'Pointing' | 'Resting'. */
  play(name, { fade = 0.35 } = {}) {
    const next = this.actions[name];
    if (!next) throw new Error(`Pell has no clip "${name}". Available: ${Object.keys(this.actions).join(', ')}`);
    if (next === this.current) return;
    next.reset().setEffectiveWeight(1).play();
    if (this.current && fade > 0) this.current.crossFadeTo(next, fade, false);
    else if (this.current) this.current.stop();
    this.current = next;
  }

  /** Back to the bind (A-) pose. */
  stop() {
    this.mixer.stopAllAction();
    this.current = null;
  }

  /** Call once per frame. */
  update(dt) {
    this.mixer.update(dt);
    if (!this.lids) return;
    const inf = this.lids.morphTargetInfluences;
    // the clip sets a base lid value (Resting = half-closed); a blink is layered on top
    const base = this.current ? inf[this._lidIndex] : this.eyesClosed;
    let blink = 0;
    if (this.blinking) {
      this._blinkT += dt;
      if (this._blinkT > this._nextBlink) {
        const t = (this._blinkT - this._nextBlink) / 0.16; // 160 ms blink
        blink = t < 1 ? Math.sin(Math.PI * t) : 0;
        if (t >= 1) { this._blinkT = 0; this._nextBlink = 2.5 + Math.random() * 4; }
      }
    }
    inf[this._lidIndex] = Math.max(base, blink);
  }

  /** Bone lookup, e.g. pell.bone('RightHand'). Mixamo-style names. */
  bone(name) {
    return this.bones[name];
  }

  /**
   * Parent a prop (sign pole, sword, glowing object...) to a hand's grip socket.
   * Grip space: origin in the palm, +X along the fingers, -Y out of the palm, Z along the fist
   * (a pole held in the fist runs along Z). Offsets are in metres, rotations in radians.
   */
  attachToHand(object, side = 'Right', { position = [0, 0, 0], rotation = [0, 0, 0] } = {}) {
    object.position.set(...position);
    object.rotation.set(...rotation);
    this.grip(side).add(object);
    return object;
  }

  /** The grip socket Object3D for 'Left' or 'Right' (created on first use). */
  grip(side = 'Right') {
    const name = `${side}HandGrip`;
    const hand = this.bones[`${side}Hand`];
    let g = hand.getObjectByName(name);
    if (g) return g;
    // bones have identity rest rotations, so build the frame from the A-pose hand direction
    const s = side === 'Left' ? 1 : -1;
    const fingers = new THREE.Vector3(s * Math.SQRT1_2, -Math.SQRT1_2, 0);
    const palm = new THREE.Vector3(-s * Math.SQRT1_2, -Math.SQRT1_2, 0);
    const y = palm.clone().negate();
    const z = new THREE.Vector3().crossVectors(fingers, y);
    g = new THREE.Object3D();
    g.name = name;
    g.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(fingers, y, z));
    g.position.copy(fingers).multiplyScalar(0.07).addScaledVector(palm, 0.028); // palm centre
    hand.add(g);
    return g;
  }
}
