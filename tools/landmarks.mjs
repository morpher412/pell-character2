// head-local surface landmarks of the model (for fitting the bust-painting projection)
import { headSDF, EYE, EYE_AZ, MOUTH, mouthY, mouthW } from '../src/head.js';
const f = headSDF();
const hitZ = (x, y) => { let z = 0.16; for (let k = 0; k < 400; k++) { const d = f([x, y, z]); if (d < 0.0002) break; z -= Math.max(d * 0.8, 0.0003); } return z; };
const L = {};
for (const s of [1, -1]) {
  const n = s > 0 ? 'L' : 'R';
  L['pupil' + n] = [s * EYE.x, EYE.y, EYE.z + EYE.r];
  L['eyeIn' + n] = [s * (EYE.x - EYE.r * Math.sin(EYE_AZ)), EYE.y - 0.0008, EYE.z + EYE.r * Math.cos(EYE_AZ)];
  L['eyeOut' + n] = [s * (EYE.x + EYE.r * Math.sin(EYE_AZ)), EYE.y - 0.0001, EYE.z + EYE.r * Math.cos(EYE_AZ)];
  const mx = s * mouthW(s), my = mouthY(mx); L['mouth' + n] = [mx, my, hitZ(mx, my)];
}
let best = [0, 0, -1];
for (let y = 0.0; y > -0.04; y -= 0.0005) { const z = hitZ(0, y); if (z > best[2]) best = [0, y, z]; }
L.noseTip = best;
// subnasale: deepest point between nose and lip
let sn = [0, 0, 1];
for (let y = best[1] - 0.003; y > MOUTH.y; y -= 0.0005) { const z = hitZ(0, y); if (z < sn[2]) sn = [0, y, z]; }
{ let m = [0, 0, 1]; for (let y = best[1] - 0.004; y > MOUTH.y + 0.008; y -= 0.0005) { const z = hitZ(0, y); if (z < m[2]) m = [0, y, z]; } L.subnasale = [0, -0.033, hitZ(0, -0.033)]; }
// chin: lowest front point at x=0
let ch = null;
for (let y = -0.07; y > -0.16; y -= 0.0005) { const z = hitZ(0, y); if (z < 0.03) break; ch = [0, y, z]; }
L.chin = [0, -0.1, hitZ(0, -0.1)];
L.earR = [-0.084, -0.019, -0.02];
console.log(JSON.stringify(L));
