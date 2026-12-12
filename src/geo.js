// Mesh helpers: parametric grids (lofts), SDF meshes, facet colouring, per-facet triplanar UVs.
import * as THREE from 'three';
import { surfaceNets, noise3, hash3 } from './sdf.js';
import { MeshoptSimplifier } from 'meshoptimizer/simplifier';

export function srgb(hex) {
  const c = new THREE.Color(hex); // three converts hex (sRGB) to linear working space
  return [c.r, c.g, c.b];
}
export const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const scale3 = (a, s) => [a[0] * s, a[1] * s, a[2] * s];

// ---- parametric grid: fn(u,v) -> [x,y,z]; u,v in [0,1] ----
export function grid(nu, nv, fn, { closedU = false, thickness = 0, capV0 = false, capV1 = false } = {}) {
  const cu = closedU ? nu : nu + 1;
  const pos = [];
  for (let j = 0; j <= nv; j++)
    for (let i = 0; i < cu; i++) pos.push(...fn(i / nu, j / nv));
  const idx = [];
  const at = (i, j) => (i % cu) + j * cu;
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const a = at(i, j), b = at(i + 1, j), c = at(i + 1, j + 1), d = at(i, j + 1);
      idx.push(a, b, c, a, c, d);
    }
  let g = { positions: new Float32Array(pos), indices: idx };
  if (capV0 || capV1) g = capGrid(g, cu, nv, capV0, capV1);
  if (thickness) g = shellGrid(g, cu, nv, thickness, closedU);
  return g;
}

function capGrid(g, cu, nv, c0, c1) {
  const pos = Array.from(g.positions), idx = g.indices.slice();
  const addCap = (j, flip) => {
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < cu; i++) { cx += pos[(i + j * cu) * 3]; cy += pos[(i + j * cu) * 3 + 1]; cz += pos[(i + j * cu) * 3 + 2]; }
    const c = pos.length / 3; pos.push(cx / cu, cy / cu, cz / cu);
    for (let i = 0; i < cu; i++) {
      const a = i + j * cu, b = ((i + 1) % cu) + j * cu;
      flip ? idx.push(c, a, b) : idx.push(c, b, a);
    }
  };
  if (c0) addCap(0, false);
  if (c1) addCap(nv, true);
  return { positions: new Float32Array(pos), indices: idx };
}

// give an open grid surface a thickness: inner copy offset against the normals, rims stitched
function shellGrid(g, cu, nv, t, closedU) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(g.positions, 3));
  geo.setIndex(g.indices);
  geo.computeVertexNormals();
  const n = geo.attributes.normal.array;
  const N = g.positions.length / 3;
  const pos = new Float32Array(N * 6);
  pos.set(g.positions);
  for (let v = 0; v < N; v++)
    for (let a = 0; a < 3; a++) pos[(N + v) * 3 + a] = g.positions[v * 3 + a] - n[v * 3 + a] * t;
  const idx = g.indices.slice();
  for (let k = 0; k < g.indices.length; k += 3) idx.push(g.indices[k] + N, g.indices[k + 2] + N, g.indices[k + 1] + N);
  const rim = (a, b) => idx.push(a, b + N, b, a, a + N, b + N);
  // v rims
  for (let i = 0; i < (closedU ? cu : cu - 1); i++) {
    const i1 = (i + 1) % cu;
    rim(i1, i); // bottom row (j=0)
    rim(i + nv * cu, i1 + nv * cu);
  }
  if (!closedU)
    for (let j = 0; j < nv; j++) {
      rim(j * cu, (j + 1) * cu); // u=0 edge
      rim((j + 1) * cu + cu - 1, j * cu + cu - 1);
    }
  return { positions: pos, indices: idx };
}

// SDF -> mesh, optionally decimated to `targetTris` with meshoptimizer
export function sdfMesh(f, bmin, bmax, h, opts = {}) {
  const r = surfaceNets(f, bmin, bmax, h, opts);
  let idx = r.indices;
  if (opts.targetTris && idx.length / 3 > opts.targetTris) {
    const [out] = MeshoptSimplifier.simplify(idx, r.positions, 3, opts.targetTris * 3, opts.maxError ?? 0.01, []);
    idx = out;
    const [remap, count] = MeshoptSimplifier.compactMesh(idx);
    r.positions = compactAttribute(r.positions, 3, remap, count);
  }
  // fix individually folded triangles (from projection/decimation) against the SDF gradient
  const P = r.positions, I = Array.from(idx), e = h * 0.3;
  for (let k = 0; k < I.length; k += 3) {
    const a = I[k] * 3, b = I[k + 1] * 3, c = I[k + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const cx = (P[a] + P[b] + P[c]) / 3, cy = (P[a + 1] + P[b + 1] + P[c + 1]) / 3, cz = (P[a + 2] + P[b + 2] + P[c + 2]) / 3;
    const gx = f([cx + e, cy, cz]) - f([cx - e, cy, cz]);
    const gy = f([cx, cy + e, cz]) - f([cx, cy - e, cz]);
    const gz = f([cx, cy, cz + e]) - f([cx, cy, cz - e]);
    if (nx * gx + ny * gy + nz * gz < 0) { const t = I[k + 1]; I[k + 1] = I[k + 2]; I[k + 2] = t; }
  }
  return { positions: r.positions, indices: I };
}

// flip triangle winding if normals mostly point toward inside(p); returns true if flipped
export function orient(g, inside) {
  const P = g.positions, I = g.indices;
  let s = 0;
  const step = 3 * Math.max(1, Math.floor(I.length / 9000));
  for (let k = 0; k < I.length; k += step) {
    const a = I[k] * 3, b = I[k + 1] * 3, c = I[k + 2] * 3;
    const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
    const e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const q = inside([P[a], P[a + 1], P[a + 2]]);
    s += n[0] * (P[a] - q[0]) + n[1] * (P[a + 1] - q[1]) + n[2] * (P[a + 2] - q[2]);
  }
  if (s < 0) for (let k = 0; k < I.length; k += 3) { const t = I[k + 1]; I[k + 1] = I[k + 2]; I[k + 2] = t; }
  return s < 0;
}

// apply a point transform to a raw mesh
export function mapPoints(g, fn) {
  const p = g.positions.slice();
  for (let i = 0; i < p.length; i += 3) {
    const q = fn([p[i], p[i + 1], p[i + 2]]);
    p[i] = q[0]; p[i + 1] = q[1]; p[i + 2] = q[2];
  }
  return { positions: p, indices: g.indices.slice() };
}
export function mirrorMesh(g) {
  const m = mapPoints(g, (q) => [-q[0], q[1], q[2]]);
  for (let i = 0; i < m.indices.length; i += 3) {
    const t = m.indices[i + 1]; m.indices[i + 1] = m.indices[i + 2]; m.indices[i + 2] = t;
  }
  return m;
}
export function mergeRaw(list) {
  const pos = [], idx = [];
  for (const g of list) {
    const base = pos.length / 3;
    for (const v of g.positions) pos.push(v);
    for (const i of g.indices) idx.push(i + base);
  }
  return { positions: new Float32Array(pos), indices: idx };
}
export function transformMesh(g, m4) {
  const v = new THREE.Vector3();
  return mapPoints(g, (q) => v.set(q[0], q[1], q[2]).applyMatrix4(m4).toArray());
}

// ---- finalise: flat-shaded (non-indexed), vertex colours, facet jitter, per-facet triplanar UVs ----
// colorFn(p, n) -> [r,g,b] linear.  jitter: per-facet value variation.  uvScale: texture tiles per metre
let facetSeed = 1;
// sdf: optional world-space distance function; normals then come from its gradient, blended with the
// facet normal by `facet` (0 = fully smooth, 1 = fully faceted)
export function finalize(raw, opts = {}) {
  if (opts.indexed) return finalizeIndexed(raw, opts);
  return finalizeFlat(raw, opts);
}

// shared-vertex path for smooth SDF parts (much lighter on export): gradient normals, per-vertex colour/UV
function finalizeIndexed(raw, { colorFn, color = [1, 1, 1], jitter = 0.08, hueJitter = 0.03, uvScale = 3, facetSize = 0, sdf = null, uvFn = null }) {
  const geo = new THREE.BufferGeometry();
  const P = new Float32Array(raw.positions);
  geo.setAttribute('position', new THREE.BufferAttribute(P, 3));
  geo.setIndex(raw.indices);
  geo.computeVertexNormals();
  const N = geo.attributes.normal.array, cnt = P.length / 3;
  if (sdf) {
    const e = 0.0012;
    for (let v = 0; v < cnt; v++) {
      const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
      const gx = sdf([x + e, y, z]) - sdf([x - e, y, z]), gy = sdf([x, y + e, z]) - sdf([x, y - e, z]), gz = sdf([x, y, z + e]) - sdf([x, y, z - e]);
      const l = Math.hypot(gx, gy, gz);
      if (l > 0) { N[v * 3] = gx / l; N[v * 3 + 1] = gy / l; N[v * 3 + 2] = gz / l; }
    }
  }
  const col = new Float32Array(cnt * 3), uv = new Float32Array(cnt * 2);
  const fs = facetSize || 0.04, seed = facetSeed++ * 17.13;
  for (let v = 0; v < cnt; v++) {
    const p = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]], n = [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]];
    const c = raw.colors ? [raw.colors[v * 3], raw.colors[v * 3 + 1], raw.colors[v * 3 + 2]] : colorFn ? colorFn(p, n) : color;
    const val = 1 + noise3(p[0] / fs + seed, p[1] / fs, p[2] / fs) * jitter;
    const hn = noise3(p[0] / fs + 5.3, p[1] / fs - seed, p[2] / fs);
    col[v * 3] = Math.max(0, c[0] * val * (1 + hn * hueJitter)); col[v * 3 + 1] = Math.max(0, c[1] * val); col[v * 3 + 2] = Math.max(0, c[2] * val * (1 - hn * hueJitter));
    let r;
    if (raw.uvs) r = [raw.uvs[v * 2], raw.uvs[v * 2 + 1]];
    else if (uvFn) r = uvFn(p, n);
    else { const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]); r = ax >= ay && ax >= az ? [p[2], p[1]] : ay >= az ? [p[0], p[2]] : [p[0], p[1]]; r = [r[0] * uvScale, r[1] * uvScale]; }
    uv[v * 2] = r[0]; uv[v * 2 + 1] = r[1];
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

function finalizeFlat(raw, { colorFn, color = [1, 1, 1], jitter = 0.08, hueJitter = 0.03, uvScale = 3, smooth = false, facetSize = 0, sdf = null, facet = 0.25, gridFacet = 0.15, crumple = null, knife = null, uvFn = null } = {}) {
  let geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(raw.positions), 3));
  geo.setIndex(raw.indices);
  if (crumple) {
    // worn-cloth creases: ridged noise pushed along the normal (stretched along `crumpleAxis` so folds hang)
    geo.computeVertexNormals();
    const P = geo.attributes.position.array, N = geo.attributes.normal.array;
    const [amp, f, ax = [1, 0.35, 1]] = crumple;
    for (let i = 0; i < P.length; i += 3) {
      const x = P[i] * f * ax[0], y = P[i + 1] * f * ax[1], z = P[i + 2] * f * ax[2];
      const r = 1 - Math.abs(noise3(x, y, z)) * 2 + 0.5 * (1 - Math.abs(noise3(x * 2.1 + 9, y * 2.1, z * 2.1)) * 2);
      const d = amp * r * 0.6;
      P[i] += N[i] * d; P[i + 1] += N[i + 1] * d; P[i + 2] += N[i + 2] * d;
    }
  }
  // lofted cloth: smooth shading with only a hint of the facet normal, so the rings never show as hard bands;
  // the palette-knife look comes from the per-facet colour jitter and the brush textures instead
  geo.computeVertexNormals();
  geo = geo.toNonIndexed();
  if (!smooth && !sdf) {
    const sm = geo.attributes.normal.array.slice();
    geo.computeVertexNormals(); // non-indexed => face normals
    const fn = geo.attributes.normal.array, k = gridFacet;
    for (let i = 0; i < fn.length; i += 3) {
      const x = sm[i] * (1 - k) + fn[i] * k, y = sm[i + 1] * (1 - k) + fn[i + 1] * k, z = sm[i + 2] * (1 - k) + fn[i + 2] * k;
      const l = Math.hypot(x, y, z) || 1;
      fn[i] = x / l; fn[i + 1] = y / l; fn[i + 2] = z / l;
    }
  } else if (sdf) geo.computeVertexNormals();
  const P = geo.attributes.position.array, Nn = geo.attributes.normal.array;
  const cnt = P.length / 3;
  const col = new Float32Array(cnt * 3), uv = new Float32Array(cnt * 2);
  const seed = facetSeed++ * 17.13;
  // palette-knife planes: the surface split into irregular (Voronoi) patches, each tilted its own way and given its
  // own value, so worn cloth reads as crumpled, angular strokes of paint (hard edges between the patches)
  const cellVal = knife ? new Float32Array(cnt / 3) : null;
  if (knife) {
    const [cs, tilt, sy = 1] = knife, si = (seed * 31) | 0;
    for (let t = 0; t < cnt; t += 3) {
      const cx = (P[t * 3] + P[t * 3 + 3] + P[t * 3 + 6]) / 3 / cs, cy = (P[t * 3 + 1] + P[t * 3 + 4] + P[t * 3 + 7]) / 3 / (cs * sy), cz = (P[t * 3 + 2] + P[t * 3 + 5] + P[t * 3 + 8]) / 3 / cs;
      const xi = Math.floor(cx), yi = Math.floor(cy), zi = Math.floor(cz);
      let bd = Infinity, id = [0, 0, 0];
      for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = xi + dx, Y = yi + dy, Z = zi + dz;
        const px = X + hash3(X, Y, Z + si), py = Y + hash3(X + 71, Y, Z + si), pz = Z + hash3(X, Y + 37, Z + si);
        const d = (px - cx) ** 2 + (py - cy) ** 2 + (pz - cz) ** 2;
        if (d < bd) { bd = d; id = [X, Y, Z]; }
      }
      const r = [hash3(id[0] + 5, id[1], id[2] + si) * 2 - 1, hash3(id[0], id[1] + 11, id[2] + si) * 2 - 1, hash3(id[0], id[1], id[2] + 17 + si) * 2 - 1];
      cellVal[t / 3] = hash3(id[0] + 3, id[1] + 7, id[2] + 13 + si) * 2 - 1;
      for (let k = 0; k < 3; k++) {
        const v = (t + k) * 3;
        const d = r[0] * Nn[v] + r[1] * Nn[v + 1] + r[2] * Nn[v + 2];
        const x = Nn[v] + tilt * (r[0] - d * Nn[v]), y = Nn[v + 1] + tilt * (r[1] - d * Nn[v + 1]), z = Nn[v + 2] + tilt * (r[2] - d * Nn[v + 2]);
        const l = Math.hypot(x, y, z) || 1;
        Nn[v] = x / l; Nn[v + 1] = y / l; Nn[v + 2] = z / l;
      }
    }
  }
  for (let t = 0; t < cnt; t += 3) {
    // face normal for projection
    const ax = P[t * 3 + 3] - P[t * 3], ay = P[t * 3 + 4] - P[t * 3 + 1], az = P[t * 3 + 5] - P[t * 3 + 2];
    const bx = P[t * 3 + 6] - P[t * 3], by = P[t * 3 + 7] - P[t * 3 + 1], bz = P[t * 3 + 8] - P[t * 3 + 2];
    const nx = Math.abs(ay * bz - az * by), ny = Math.abs(az * bx - ax * bz), nz = Math.abs(ax * by - ay * bx);
    const cx = (P[t * 3] + P[t * 3 + 3] + P[t * 3 + 6]) / 3, cy = (P[t * 3 + 1] + P[t * 3 + 4] + P[t * 3 + 7]) / 3, cz = (P[t * 3 + 2] + P[t * 3 + 5] + P[t * 3 + 8]) / 3;
    // facet jitter: blocky noise so neighbouring facets share "palette-knife" patches
    const fs = facetSize || 0.04;
    const jn = noise3(cx / fs + seed, cy / fs, cz / fs) * 0.6 + noise3(cx * 97.1, cy * 89.3, cz * 83.7 + seed) * 0.4;
    const hn = noise3(cx / fs + 5.3, cy / fs - seed, cz / fs);
    const val = 1 + (knife ? jn * 0.4 + cellVal[t / 3] * 0.6 : jn) * jitter;
    for (let k = 0; k < 3; k++) {
      const v = t + k;
      const p = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
      const n = [Nn[v * 3], Nn[v * 3 + 1], Nn[v * 3 + 2]];
      const c = colorFn ? colorFn(p, n) : color;
      col[v * 3] = Math.max(0, c[0] * val * (1 + hn * hueJitter));
      col[v * 3 + 1] = Math.max(0, c[1] * val);
      col[v * 3 + 2] = Math.max(0, c[2] * val * (1 - hn * hueJitter));
      let u, w;
      if (uvFn) {
        const fnrm = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
        const r = uvFn(p, fnrm);
        uv[v * 2] = r[0]; uv[v * 2 + 1] = r[1];
        continue;
      }
      if (nx >= ny && nx >= nz) { u = p[2]; w = p[1]; }
      else if (ny >= nz) { u = p[0]; w = p[2]; }
      else { u = p[0]; w = p[1]; }
      uv[v * 2] = u * uvScale; uv[v * 2 + 1] = w * uvScale;
    }
  }
  if (sdf) {
    const e = 0.0012;
    for (let v = 0; v < cnt; v++) {
      const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
      let gx = sdf([x + e, y, z]) - sdf([x - e, y, z]);
      let gy = sdf([x, y + e, z]) - sdf([x, y - e, z]);
      let gz = sdf([x, y, z + e]) - sdf([x, y, z - e]);
      const l = Math.hypot(gx, gy, gz) || 1;
      gx = gx / l * (1 - facet) + Nn[v * 3] * facet;
      gy = gy / l * (1 - facet) + Nn[v * 3 + 1] * facet;
      gz = gz / l * (1 - facet) + Nn[v * 3 + 2] * facet;
      const l2 = Math.hypot(gx, gy, gz) || 1;
      Nn[v * 3] = gx / l2; Nn[v * 3 + 1] = gy / l2; Nn[v * 3 + 2] = gz / l2;
    }
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

export function compactAttribute(data, stride, remap, count) {
  const result = new Float32Array(count * stride);
  for (let i = 0; i < remap.length; i++) {
    if (remap[i] >= count) continue;
    for (let j = 0; j < stride; j++) result[remap[i] * stride + j] = data[i * stride + j];
  }
  return result;
}
