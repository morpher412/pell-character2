// gltfpack drops names on skinned mesh nodes; restore "Pell_<Material>" on each mesh + its node (in place).
import fs from 'fs';
const file = process.argv[2];
const b = fs.readFileSync(file);
const jsonLen = b.readUInt32LE(12);
const j = JSON.parse(b.slice(20, 20 + jsonLen).toString());
const rest = b.slice(20 + jsonLen);
j.meshes.forEach((m) => { m.name = 'Pell_' + j.materials[m.primitives[0].material].name; });
j.nodes.forEach((n) => { if (n.mesh !== undefined) n.name = j.meshes[n.mesh].name; });
let txt = JSON.stringify(j);
while (Buffer.byteLength(txt) % 4) txt += ' ';
const jb = Buffer.from(txt);
const header = Buffer.alloc(20);
header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4);
header.writeUInt32LE(20 + jb.length + rest.length, 8);
header.writeUInt32LE(jb.length, 12); header.writeUInt32LE(0x4e4f534a, 16);
fs.writeFileSync(file, Buffer.concat([header, jb, rest]));
console.log('named', j.meshes.map((m) => m.name).join(', '));
