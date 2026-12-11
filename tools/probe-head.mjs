// prints the head's width profile (surface x at given y,z) for sculpting checks
import { headSDF } from '../src/head.js';
const f = headSDF();
const zs = (process.argv[2] || '0.06,0.04,0.02,0.0').split(',').map(Number);
for (let y = 0.04; y >= -0.11; y -= 0.01) {
  const row = zs.map((z) => { let x = 0.12; while (x > 0 && f([x, y, z]) > 0) x -= 0.0005; return x.toFixed(4); });
  console.log(y.toFixed(3), row.join('  '));
}
