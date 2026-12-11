// Signed-distance-field modelling + Surface Nets polygonisation.
// Points are plain [x,y,z] arrays for speed. Every primitive returns a function p => distance.

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const lerp = (a, b, t) => a + (b - a) * t;

export function smin(a, b, k) {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}
export const smax = (a, b, k) => -smin(-a, -b, k);

// ---------- primitives ----------
export const sphere = (c, r) => (p) =>
  Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) - r;

export const ellipsoid = (c, r) => (p) => {
  const x = (p[0] - c[0]) / r[0], y = (p[1] - c[1]) / r[1], z = (p[2] - c[2]) / r[2];
  const k0 = Math.hypot(x, y, z);
  const k1 = Math.hypot(x / r[0], y / r[1], z / r[2]);
  return k1 === 0 ? -Math.min(r[0], r[1], r[2]) : (k0 * (k0 - 1)) / k1;
};

// capsule whose radius goes from r1 (at a) to r2 (at b)  (iq's round cone)
export function roundCone(a, b, r1, r2 = r1) {
  const ba = sub(b, a);
  const l2 = dot(ba, ba);
  const rr = r1 - r2;
  const a2 = l2 - rr * rr;
  const il2 = 1 / l2;
  return (p) => {
    const pa = sub(p, a);
    const y = dot(pa, ba);
    const z = y - l2;
    const xv = [pa[0] * l2 - ba[0] * y, pa[1] * l2 - ba[1] * y, pa[2] * l2 - ba[2] * y];
    const x2 = dot(xv, xv);
    const y2 = y * y * l2;
    const z2 = z * z * l2;
    const k = Math.sign(rr) * rr * rr * x2;
    if (Math.sign(z) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r2;
    if (Math.sign(y) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r1;
    return (Math.sqrt(x2 * a2 * il2) + y * rr) * il2 - r1;
  };
}

// rounded box, half-extents b, rounding r, optional 3x3 rotation (row-major, world->local)
export function roundBox(c, b, r, rot = null) {
  return (p) => {
    let q = sub(p, c);
    if (rot) q = [dot(rot[0], q), dot(rot[1], q), dot(rot[2], q)];
    const qx = Math.abs(q[0]) - b[0] + r, qy = Math.abs(q[1]) - b[1] + r, qz = Math.abs(q[2]) - b[2] + r;
    const o = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0));
    return o + Math.min(Math.max(qx, qy, qz), 0) - r;
  };
}

// polyline tube with per-point radius, smooth-unioned
export function tube(points, radii, k = 0) {
  const segs = [];
  for (let i = 0; i < points.length - 1; i++)
    segs.push(roundCone(points[i], points[i + 1], radii[i], radii[i + 1]));
  return union(k, ...segs);
}

// ---------- combinators ----------
export function union(k, ...fs) {
  return (p) => {
    let d = fs[0](p);
    for (let i = 1; i < fs.length; i++) d = smin(d, fs[i](p), k);
    return d;
  };
}
export const subtract = (k, f, ...gs) => (p) => {
  let d = f(p);
  for (const g of gs) d = smax(d, -g(p), k);
  return d;
};
export const intersect = (k, f, g) => (p) => smax(f(p), g(p), k);
export const offset = (f, amt) => (p) => f(p) - (typeof amt === 'function' ? amt(p) : amt);
export const mirrorX = (f) => (p) => f([Math.abs(p[0]), p[1], p[2]]);

// ---------- cheap value noise (deterministic) ----------
export function hash3(x, y, z) {
  let h = (x * 374761393 + y * 668265263 + z * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
export function noise3(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  let r = 0;
  for (let dz = 0; dz < 2; dz++)
    for (let dy = 0; dy < 2; dy++)
      for (let dx = 0; dx < 2; dx++) {
        const wt = (dx ? u : 1 - u) * (dy ? v : 1 - v) * (dz ? w : 1 - w);
        r += wt * hash3(xi + dx, yi + dy, zi + dz);
      }
  return r * 2 - 1;
}
export const fbm = (x, y, z, oct = 3) => {
  let a = 0.5, s = 0;
  for (let i = 0; i < oct; i++) {
    s += a * noise3(x, y, z);
    x *= 2.03; y *= 2.03; z *= 2.03; a *= 0.5;
  }
  return s;
};

// ---------- Surface Nets ----------
// Returns { positions: Float32Array, indices: Uint32Array }
export function surfaceNets(f, bmin, bmax, h, { project = 2 } = {}) {
  const nx = Math.ceil((bmax[0] - bmin[0]) / h) + 1;
  const ny = Math.ceil((bmax[1] - bmin[1]) / h) + 1;
  const nz = Math.ceil((bmax[2] - bmin[2]) / h) + 1;
  const vals = new Float32Array(nx * ny * nz);
  const id = (i, j, k) => i + nx * (j + ny * k);
  const p = [0, 0, 0];
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        p[0] = bmin[0] + i * h; p[1] = bmin[1] + j * h; p[2] = bmin[2] + k * h;
        vals[id(i, j, k)] = f(p);
      }

  const cellVert = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
  const cid = (i, j, k) => i + (nx - 1) * (j + (ny - 1) * k);
  const pos = [];
  const corner = [[0,0,0],[1,0,0],[0,1,0],[1,1,0],[0,0,1],[1,0,1],[0,1,1],[1,1,1]];
  const edges = [[0,1],[2,3],[4,5],[6,7],[0,2],[1,3],[4,6],[5,7],[0,4],[1,5],[2,6],[3,7]];
  const cv = new Float32Array(8);
  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        let inside = 0;
        for (let c = 0; c < 8; c++) {
          cv[c] = vals[id(i + corner[c][0], j + corner[c][1], k + corner[c][2])];
          if (cv[c] < 0) inside++;
        }
        if (inside === 0 || inside === 8) continue;
        let sx = 0, sy = 0, sz = 0, n = 0;
        for (const [a, b] of edges) {
          if (cv[a] < 0 === cv[b] < 0) continue;
          const t = cv[a] / (cv[a] - cv[b]);
          sx += corner[a][0] + t * (corner[b][0] - corner[a][0]);
          sy += corner[a][1] + t * (corner[b][1] - corner[a][1]);
          sz += corner[a][2] + t * (corner[b][2] - corner[a][2]);
          n++;
        }
        cellVert[cid(i, j, k)] = pos.length / 3;
        pos.push(bmin[0] + (i + sx / n) * h, bmin[1] + (j + sy / n) * h, bmin[2] + (k + sz / n) * h);
      }

  // project vertices onto the surface along the gradient
  const e = h * 0.25;
  const grad = (q) => {
    const g = [
      f([q[0] + e, q[1], q[2]]) - f([q[0] - e, q[1], q[2]]),
      f([q[0], q[1] + e, q[2]]) - f([q[0], q[1] - e, q[2]]),
      f([q[0], q[1], q[2] + e]) - f([q[0], q[1], q[2] - e]),
    ];
    const l = Math.hypot(g[0], g[1], g[2]) || 1;
    return [g[0] / l, g[1] / l, g[2] / l];
  };
  for (let it = 0; it < project; it++)
    for (let v = 0; v < pos.length; v += 3) {
      const q = [pos[v], pos[v + 1], pos[v + 2]];
      const d = f(q);
      if (Math.abs(d) > h) continue;
      const g = grad(q);
      pos[v] -= g[0] * d * 0.8; pos[v + 1] -= g[1] * d * 0.8; pos[v + 2] -= g[2] * d * 0.8;
    }

  const idx = [];
  const P = (vi) => [pos[vi * 3], pos[vi * 3 + 1], pos[vi * 3 + 2]];
  const pushQuad = (a, b, c, d, outward) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    // orientation: outward is the axis direction pointing to the outside value
    const A = P(a), B = P(b), C = P(c);
    const n = cross(sub(B, A), sub(C, A));
    const flip = dot(n, outward) < 0;
    const q = flip ? [a, d, c, b] : [a, b, c, d];
    // split along the shorter diagonal
    const dAC = dist(P(q[0]), P(q[2])), dBD = dist(P(q[1]), P(q[3]));
    if (dAC < dBD) idx.push(q[0], q[1], q[2], q[0], q[2], q[3]);
    else idx.push(q[0], q[1], q[3], q[1], q[2], q[3]);
  };
  for (let k = 1; k < nz - 1; k++)
    for (let j = 1; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const v0 = vals[id(i, j, k)];
        // x edge
        if (i < nx - 1) {
          const v1 = vals[id(i + 1, j, k)];
          if (v0 < 0 !== v1 < 0 && i < nx - 1)
            pushQuad(cellVert[cid(i, j - 1, k - 1)], cellVert[cid(i, j, k - 1)], cellVert[cid(i, j, k)], cellVert[cid(i, j - 1, k)], [v0 < 0 ? 1 : -1, 0, 0]);
        }
        if (j < ny - 1) {
          const v1 = vals[id(i, j + 1, k)];
          if (v0 < 0 !== v1 < 0)
            pushQuad(cellVert[cid(i - 1, j, k - 1)], cellVert[cid(i, j, k - 1)], cellVert[cid(i, j, k)], cellVert[cid(i - 1, j, k)], [0, v0 < 0 ? 1 : -1, 0]);
        }
        if (k < nz - 1) {
          const v1 = vals[id(i, j, k + 1)];
          if (v0 < 0 !== v1 < 0)
            pushQuad(cellVert[cid(i - 1, j - 1, k)], cellVert[cid(i, j - 1, k)], cellVert[cid(i, j, k)], cellVert[cid(i - 1, j, k)], [0, 0, v0 < 0 ? 1 : -1]);
        }
      }
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
