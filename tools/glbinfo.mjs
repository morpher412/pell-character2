// Print a GLB's mesh/node names, morph target names, skins, animations and extensions.
import fs from 'fs';
const b = fs.readFileSync(process.argv[2]);
const len = b.readUInt32LE(12);
const j = JSON.parse(b.slice(20, 20 + len).toString());
console.log('extensions', j.extensionsUsed, 'required', j.extensionsRequired);
console.log('meshes', j.meshes.map((m) => m.name + (m.extras?.targetNames ? ' morphs=' + m.extras.targetNames : '')).join(', '));
console.log('mesh nodes', j.nodes.filter((n) => n.mesh !== undefined).map((n) => n.name).join(', '));
console.log('skins', j.skins.length, 'joints', j.skins[0].joints.length, 'anims', j.animations.map((a) => a.name).join(', '));
console.log('images', j.images.length, 'materials', j.materials.map((m) => m.name).join(', '));
