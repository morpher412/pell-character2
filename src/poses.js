// Poses built with two-bone IK + aim frames on the identity-rest skeleton.
import * as THREE from 'three';
import { J, jointPos, ARM_DIR, HAND_ROT, FINGERS } from './rig.js';
import { coatPoint } from './clothes.js';

const V = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const mir = (v, s) => (s > 0 ? v.clone() : new THREE.Vector3(-v.x, v.y, v.z));

function frameQuat(dir, up) {
  const x = dir.clone().normalize();
  const y = up.clone().sub(x.clone().multiplyScalar(up.dot(x))).normalize();
  const z = new THREE.Vector3().crossVectors(x, y);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}
// rotate bone so its rest frame (restDir, restUp) maps onto (dir, up) in world space
function aimBone(bone, restDir, restUp, dir, up) {
  const qWorld = frameQuat(dir, up).multiply(frameQuat(restDir, restUp).invert());
  const parentQ = new THREE.Quaternion();
  bone.parent.getWorldQuaternion(parentQ);
  bone.quaternion.copy(parentQ.invert().multiply(qWorld));
  bone.updateMatrixWorld(true);
}
const worldPos = (b) => b.getWorldPosition(new THREE.Vector3());

function twoBone(root, target, l1, l2, pole) {
  const d = target.clone().sub(root);
  const dist = THREE.MathUtils.clamp(d.length(), 0.02, l1 + l2 - 1e-4);
  const dir = d.normalize();
  const a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  const pd = pole.clone().sub(root);
  pd.sub(dir.clone().multiplyScalar(pd.dot(dir))).normalize();
  return { elbow: root.clone().addScaledVector(dir, a).addScaledVector(pd, h), poleDir: pd, end: root.clone().addScaledVector(dir, dist) };
}
const len = (a, b) => V(jointPos(a)).distanceTo(V(jointPos(b)));

// side: 1 = Left (+X), -1 = Right
function armIK(B, side, wrist, pole, handDir, palmN) {
  const S = side > 0 ? 'Left' : 'Right';
  const arm = B[S + 'Arm'], fore = B[S + 'ForeArm'], hand = B[S + 'Hand'];
  const restDir = mir(V(ARM_DIR), side);
  const restUp = new THREE.Vector3(0, 0, -1); // elbow points back at rest
  const root = worldPos(arm);
  const ik = twoBone(root, wrist, len('LeftArm', 'LeftForeArm'), len('LeftForeArm', 'LeftHand'), pole);
  aimBone(arm, restDir, restUp, ik.elbow.clone().sub(root), ik.poleDir);
  aimBone(fore, restDir, restUp, ik.end.clone().sub(ik.elbow), ik.poleDir);
  const restPalm = mir(new THREE.Vector3(0, -1, 0).applyMatrix4(HAND_ROT), side);
  aimBone(hand, restDir, restPalm, handDir.clone().normalize(), palmN.clone().normalize());
}
function legIK(B, side, ankle, pole) {
  const S = side > 0 ? 'Left' : 'Right';
  const up = B[S + 'UpLeg'], leg = B[S + 'Leg'], foot = B[S + 'Foot'];
  const restDir = V(jointPos(S + 'Leg')).sub(V(jointPos(S + 'UpLeg'))).normalize();
  const restDir2 = V(jointPos(S + 'Foot')).sub(V(jointPos(S + 'Leg'))).normalize();
  const restUp = new THREE.Vector3(0, 0, 1); // knee points forward
  const root = worldPos(up);
  const ik = twoBone(root, ankle, len('LeftUpLeg', 'LeftLeg'), len('LeftLeg', 'LeftFoot'), pole);
  aimBone(up, restDir, restUp, ik.elbow.clone().sub(root), ik.poleDir);
  aimBone(leg, restDir2, restUp, ik.end.clone().sub(ik.elbow), ik.poleDir);
  // keep the foot flat: world orientation = rest with a slight toe-out yaw
  const parentQ = new THREE.Quaternion();
  foot.parent.getWorldQuaternion(parentQ);
  foot.quaternion.copy(parentQ.invert().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), side * 0.12)));
  foot.updateMatrixWorld(true);
}

// finger curls: { Index: [j1, j2, j3], ... }
function fingers(B, side, curls) {
  const S = side > 0 ? 'Left' : 'Right';
  const palm = mir(new THREE.Vector3(0, -1, 0).applyMatrix4(HAND_ROT), side);
  for (const [f, angs] of Object.entries(curls)) {
    const d = FINGERS[f];
    const l = Math.hypot(...d.dir);
    const dir = mir(new THREE.Vector3(d.dir[0] / l, d.dir[1] / l, d.dir[2] / l).applyMatrix4(HAND_ROT), side);
    const toward = f === 'Thumb' ? palm.clone().add(mir(V(ARM_DIR), side).multiplyScalar(0.6)) : palm;
    const axis = new THREE.Vector3().crossVectors(dir, toward).normalize();
    for (let i = 0; i < 3; i++) B[`${S}Hand${f}${i + 1}`].quaternion.setFromAxisAngle(axis, angs[i]);
  }
}
const relaxed = (k = 1) => ({ Index: [0.25 * k, 0.3 * k, 0.2 * k], Middle: [0.3 * k, 0.35 * k, 0.25 * k], Ring: [0.35 * k, 0.4 * k, 0.25 * k], Pinky: [0.4 * k, 0.45 * k, 0.3 * k], Thumb: [0.1 * k, 0.2 * k, 0.15 * k] });

function reset(pell) {
  for (const b of pell.rig.skeleton.bones) b.quaternion.identity();
  pell.rig.bones.Hips.position.set(...J.Hips);
  pell.rig.root.updateMatrixWorld(true);
  if (pell.meshes.Eyelids) pell.meshes.Eyelids.morphTargetInfluences[0] = 0;
}
const rot = (b, x = 0, y = 0, z = 0) => b.quaternion.setFromEuler(new THREE.Euler(x, y, z, 'YXZ'));
// a point just inside the coat behind the patch pocket opening
const coatPocket = (side) => V(coatPoint(side > 0 ? 1.02 : Math.PI * 2 - 1.02, 0.85, -0.052));

export const POSES = {
  rest() {},
  // default stance: easy slouch, weight on his right leg, left hand in coat pocket, right hand in trouser pocket
  neutral(B) {
    B.Hips.position.set(-0.028, J.Hips[1] - 0.012, 0.0);
    rot(B.Hips, 0.02, 0.06, -0.045);
    rot(B.Spine, 0.04, 0.0, 0.03);
    rot(B.Spine1, 0.05, -0.02, 0.02);
    rot(B.Spine2, 0.04, -0.03, 0.01);
    rot(B.Neck, 0.04, 0.0, 0.0);
    rot(B.Head, -0.12, 0.05, -0.15);
    rot(B.LeftEye, 0, -0.22, 0);
    rot(B.RightEye, 0, -0.22, 0);
    rot(B.LeftShoulder, 0, 0, -0.06);
    rot(B.RightShoulder, 0, 0, 0.08);
    B.Hips.updateMatrixWorld(true);
    legIK(B, -1, V([-0.115, 0.09, -0.02]), V([-0.13, 0.5, 1.0]));
    legIK(B, 1, V([0.15, 0.092, 0.07]), V([0.3, 0.5, 1.0]));
    armIK(B, 1, coatPocket(1), V([0.6, 1.0, -0.6]), V([0.0, -1, -0.05]), V([-0.85, 0, -0.52]));
    armIK(B, -1, V([-0.13, 0.94, 0.055]), V([-0.6, 1.0, -0.6]), V([0.05, -1, -0.12]), V([1, 0, 0.25]));
    fingers(B, 1, relaxed(0.5));
    fingers(B, -1, relaxed(0.6));
  },
  // looking off to the viewer's right, left arm raised beside the shoulder pointing that way
  pointing(B) {
    B.Hips.position.set(-0.02, J.Hips[1] - 0.01, 0.0);
    rot(B.Hips, 0.0, 0.12, -0.03);
    rot(B.Spine, 0.02, 0.04, 0.02);
    rot(B.Spine1, 0.03, 0.05, 0.0);
    rot(B.Spine2, 0.02, 0.05, -0.02);
    rot(B.Neck, 0.0, 0.18, 0.0);
    rot(B.Head, -0.06, 0.38, 0.06);
    rot(B.LeftEye, 0, 0.28, 0);
    rot(B.RightEye, 0, 0.28, 0);
    rot(B.LeftShoulder, 0, 0, 0.08);
    B.Hips.updateMatrixWorld(true);
    legIK(B, -1, V([-0.115, 0.09, -0.02]), V([-0.13, 0.5, 1.0]));
    legIK(B, 1, V([0.15, 0.092, 0.05]), V([0.3, 0.5, 1.0]));
    armIK(B, 1, V([0.5, 1.46, 0.16]), V([0.45, 0.6, -0.4]), V([1, 0.12, 0.25]), V([-0.1, -0.55, 0.83]));
    fingers(B, 1, { Index: [0.02, 0.05, 0.04], Middle: [1.35, 1.5, 0.9], Ring: [1.4, 1.5, 0.9], Pinky: [1.45, 1.5, 0.9], Thumb: [0.5, 0.6, 0.4] });
    armIK(B, -1, coatPocket(-1), V([-0.6, 1.0, -0.6]), V([0.0, -1, -0.05]), V([0.85, 0, -0.52]));
    fingers(B, -1, relaxed(1.2));
  },
  // seated: shoulders down, head inclined, forearms on thighs, open hands resting, eyes half-closed
  resting(B, pell) {
    B.Hips.position.set(0, 0.56, -0.04);
    rot(B.Hips, -0.05, 0, 0);
    rot(B.Spine, 0.1, 0, 0);
    rot(B.Spine1, 0.12, 0, 0);
    rot(B.Spine2, 0.08, 0, 0);
    rot(B.Neck, 0.02, 0, 0);
    rot(B.Head, -0.06, 0.06, 0.09);
    rot(B.LeftShoulder, 0, 0, -0.1);
    rot(B.RightShoulder, 0, 0, 0.1);
    B.Hips.updateMatrixWorld(true);
    legIK(B, 1, V([0.15, 0.09, 0.4]), V([0.2, 0.6, 2.0]));
    legIK(B, -1, V([-0.15, 0.09, 0.38]), V([-0.2, 0.6, 2.0]));
    armIK(B, 1, V([0.13, 0.64, 0.3]), V([0.5, 0.8, -0.2]), V([-0.08, -0.35, 1]), V([0, -1, 0.1]));
    armIK(B, -1, V([-0.13, 0.64, 0.3]), V([-0.5, 0.8, -0.2]), V([0.08, -0.35, 1]), V([0, -1, 0.1]));
    fingers(B, 1, relaxed(2.1));
    fingers(B, -1, relaxed(2.1));
    pell.meshes.Eyelids.morphTargetInfluences[0] = 0.55;
  },
};

export function applyPose(pell, name) {
  reset(pell);
  POSES[name](pell.rig.bones, pell);
  pell.rig.root.updateMatrixWorld(true);
}

// one static clip per pose (two identical keys) so engines can play/blend them
export function poseClips(pell) {
  const clips = [];
  for (const name of ['neutral', 'pointing', 'resting']) {
    applyPose(pell, name);
    const tracks = [];
    for (const b of pell.rig.skeleton.bones) {
      const q = b.quaternion.toArray();
      tracks.push(new THREE.QuaternionKeyframeTrack(`${b.name}.quaternion`, [0, 1], [...q, ...q]));
    }
    const hp = pell.rig.bones.Hips.position.toArray();
    tracks.push(new THREE.VectorKeyframeTrack('Hips.position', [0, 1], [...hp, ...hp]));
    const lid = pell.meshes.Eyelids.morphTargetInfluences[0];
    tracks.push(new THREE.NumberKeyframeTrack('Pell_Eyelids.morphTargetInfluences', [0, 1], [lid, lid]));
    clips.push(new THREE.AnimationClip(name[0].toUpperCase() + name.slice(1), 1, tracks));
  }
  applyPose(pell, 'rest');
  return clips;
}
