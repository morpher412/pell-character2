// Bakes the owner's approved neutral bust painting onto Pell's face texture: a camera projection from the
// painting's own viewpoint (fitted to the head, see BUST_CAM), faded into the procedural paint toward the
// sides and back. Runs once at build time; the GLB carries the baked texture, not the painting.
import { paintRot } from './head.js';

const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// rasterise triangle (a,b,c in pixel coords) over integer pixel centres; cb(index, w0, w1, w2)
function raster(W, H, ax, ay, bx, by, cx, cy, cb) {
  const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
  const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (Math.abs(area) < 1e-9) return;
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5;
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5;
      const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
      const w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
      const w2 = 1 - w0 - w1;
      if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
      cb(x + y * W, w0, w1, w2);
    }
  }
}

// geo: finalized head geometry (world positions, normals, uv, color); canvas: the painted face texture (multiplier);
// paint: ImageData of the bust; toLocal: world -> head-local; mask(local) -> 0..1 extra fade (e.g. below the beard)
export function bakeBust(geo, canvas, paint, cam, { toLocal, tint = () => [1, 1, 1], mask = () => 1, paintMask = () => 1, fillW = () => 0, lights = [], hemi = null, delight = 1, gain = [1, 1, 1] }) {
  const R = paintRot(cam.yaw, cam.pitch, cam.roll);
  const P = geo.attributes.position.array, N = geo.attributes.normal.array, UV = geo.attributes.uv.array, C = geo.attributes.color.array;
  const I = geo.index.array, n = P.length / 3;
  // the renderer's lights (head-local, rest pose; linear colour x intensity): their irradiance is divided out so
  // that, lit again, the face shows the painting's own light and shadow
  const LD = lights.map((l) => { const n = Math.hypot(...l.dir); return { d: l.dir.map((v) => v / n), c: l.c }; });
  const irr = (nn) => [0, 1, 2].map((ch) => {
    let e = hemi ? hemi.ground[ch] + (hemi.sky[ch] - hemi.ground[ch]) * (0.5 + 0.5 * nn[1]) : 0;
    for (const l of LD) e += l.c[ch] * Math.max(0, nn[0] * l.d[0] + nn[1] * l.d[1] + nn[2] * l.d[2]);
    return e;
  });
  const IU = new Float32Array(n), IV = new Float32Array(n), IZ = new Float32Array(n), F = new Float32Array(n), LT = new Float32Array(n * 3), MK = new Float32Array(n), RAD = new Float32Array(n);
  // A second projection from the opposite side supplies missing cheek
  // detail. Keep its lighting in the source frame when deriving albedo.
  const opposite = new Float32Array(n * 6), tones = new Float32Array(n * 3);
  for (let v = 0; v < n; v++) {
    const l = toLocal([P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]);
    const q = R.map((r) => r[0] * l[0] + r[1] * l[1] + r[2] * l[2]);
    IU[v] = cam.s * q[0] + cam.tx; IV[v] = -cam.s * q[1] + cam.ty; IZ[v] = q[2];
    const nn = [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]];
    F[v] = R[2][0] * nn[0] + R[2][1] * nn[1] + R[2][2] * nn[2];
    tones.set(tint(l), v * 3);
    opposite.set([l[0], l[1], l[2], ...irr([-nn[0], nn[1], nn[2]])], 6 * v);
    LT.set(irr(nn), v * 3);
    MK[v] = mask(l);
    RAD[v] = Math.hypot(l[0], l[2] + 0.06);
  }
  // depth from the painting's viewpoint (self-occlusion: nose, brow, ear)
  const PW = paint.width, PH = paint.height, depth = new Float32Array(PW * PH).fill(-1e9);
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t], b = I[t + 1], c = I[t + 2];
    raster(PW, PH, IU[a], IV[a], IU[b], IV[b], IU[c], IV[c], (k, w0, w1, w2) => {
      const z = IZ[a] * w0 + IZ[b] * w1 + IZ[c] * w2;
      if (z > depth[k]) depth[k] = z;
    });
  }
  const pix = paint.data;
  const sample = (u, v) => {
    // bilinear RGBA
    const x = Math.min(PW - 1.001, Math.max(0, u - 0.5)), y = Math.min(PH - 1.001, Math.max(0, v - 0.5));
    const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j, o = [0, 0, 0, 0];
    for (const [di, dj, w] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]]) {
      const k = ((i + di) + (j + dj) * PW) * 4;
      for (let c = 0; c < 4; c++) o[c] += pix[k + c] * w;
    }
    return o;
  };
  const visible = (u, v, z) => {
    const k = Math.min(PW - 1, Math.max(0, Math.floor(u))) + Math.min(PH - 1, Math.max(0, Math.floor(v))) * PW;
    return sstep(0.0035, 0.0012, depth[k] - z);
  };
  const weight = (f, u, v, z, m) => sstep(0.2, 0.62, f) * m * (m > 0 ? visible(u, v, z) * paintMask(u, v) : 0);

  // painting pixels that are not the face: transparent background and the teal rim light on the far edge
  const paintOK = (c) => sstep(40, 230, c[3]) * sstep(0.0, -0.12, (c[2] - c[0]) / (c[0] + c[1] + c[2] + 1));
  const LUT = new Float32Array(256);
  for (let i = 0; i < 256; i++) { const x = i / 255; LUT[i] = x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }
  const s2l = (x) => { x = Math.min(255, Math.max(0, x)) / 255; return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
  const l2s = (x) => 255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(Math.min(1, x), 1 / 2.4) - 0.055);
  // the painting's colour, warm light colour and the renderer's shading divided out (the renderer lights it again)
  // (never boosted more than ~2.5x: the painting's deepest shadows stay dark instead of turning into glare)
  const Eref = irr([0, 0.2, 0.98]);
  const albedo = (c, e, ch) => (s2l(c[ch]) / Math.pow(Math.max(e[ch], 0.22 * Eref[ch]), delight)) * gain[ch];

  const SW = canvas.width, SH = canvas.height, T = SW * SH;
  const g = canvas.getContext('2d');
  const img = g.getImageData(0, 0, SW, SH), d = img.data, old = d.slice();
  // the procedural paint's own detail (stubble, hairline strands, wrinkles: the paint over its blur), carried into the
  // painting where its skin was only filled in (fillW), so the filled skin is not a smooth patch
  const bc = document.createElement('canvas');
  bc.width = SW; bc.height = SH;
  const bg = bc.getContext('2d');
  bg.filter = `blur(${Math.round(SW / 340)}px)`; bg.drawImage(canvas, 0, 0);
  const oldB = bg.getImageData(0, 0, SW, SH).data;
  const tpx = (v) => [UV[v * 2] * SW, (1 - UV[v * 2 + 1]) * SH];
  // triangles the face texture covers (inside its UV range, no wrap); vertices of uncovered ones keep their colour
  const nt = I.length / 3, covered = new Uint8Array(nt), outside = new Uint8Array(n);
  for (let t = 0; t < nt; t++) {
    const [ua, va] = tpx(I[t * 3]), [ub, vb] = tpx(I[t * 3 + 1]), [uc, vc] = tpx(I[t * 3 + 2]);
    const ok = Math.max(ua, ub, uc) - Math.min(ua, ub, uc) < SW * 0.05 && Math.min(ua, ub, uc) > SW * 0.02 && Math.max(ua, ub, uc) < SW * 0.98 && Math.min(va, vb, vc) > SH * 0.02 && Math.max(va, vb, vc) < SH * 0.98;
    covered[t] = ok ? 1 : 0;
    if (!ok) outside[I[t * 3]] = outside[I[t * 3 + 1]] = outside[I[t * 3 + 2]] = 1;
  }
  // tone of the procedural paint matched to the painting where the two meet
  const sum = [0, 0, 0, 0, 0, 0];
  for (let v = 0; v < n; v++) {
    if (outside[v]) continue;
    const c = sample(IU[v], IV[v]);
    const w = weight(F[v], IU[v], IV[v], IZ[v], MK[v]) * paintOK(c);
    if (w < 0.3 || w > 0.95) continue;
    const [x, y] = tpx(v), k = Math.min(SW - 1, Math.floor(x)) + Math.min(SH - 1, Math.floor(y)) * SW;
    const e = [LT[v * 3], LT[v * 3 + 1], LT[v * 3 + 2]];
    for (let ch = 0; ch < 3; ch++) { sum[ch] += albedo(c, e, ch); sum[3 + ch] += LUT[old[k * 4 + ch]] * C[v * 3 + ch]; }
  }
  const ratio = [0, 1, 2].map((ch) => (sum[3 + ch] > 0 ? Math.min(1.8, Math.max(0.5, sum[ch] / sum[3 + ch])) : 1));
  const C0 = Float32Array.from(C, (x, i) => x * ratio[i % 3]);
  const VC = Float32Array.from(C0, (x, i) => (outside[Math.floor(i / 3)] ? x : 1));
  // texel pass: outermost surface per texel; procedural paint x colour, the painting over it, divided by the vertex colour
  const tR = new Float32Array(T).fill(-1), FW = new Float32Array(T), CORE = new Uint8Array(T);
  for (let t = 0; t < nt; t++) {
    if (!covered[t]) continue;
    const a = I[t * 3], b = I[t * 3 + 1], c = I[t * 3 + 2];
    const [ua, va] = tpx(a), [ub, vb] = tpx(b), [uc, vc] = tpx(c);
    raster(SW, SH, ua, va, ub, vb, uc, vc, (k, w0, w1, w2) => {
      const r = RAD[a] * w0 + RAD[b] * w1 + RAD[c] * w2;
      if (r < tR[k]) return;
      tR[k] = r;
      const u = IU[a] * w0 + IU[b] * w1 + IU[c] * w2, v = IV[a] * w0 + IV[b] * w1 + IV[c] * w2, z = IZ[a] * w0 + IZ[b] * w1 + IZ[c] * w2;
      let w = weight(F[a] * w0 + F[b] * w1 + F[c] * w2, u, v, z, MK[a] * w0 + MK[b] * w1 + MK[c] * w2), pc = null, lt = null, fw = 0;
      if (w > 0) { pc = sample(u, v); w *= paintOK(pc); lt = [0, 1, 2].map((ch) => LT[a * 3 + ch] * w0 + LT[b * 3 + ch] * w1 + LT[c * 3 + ch] * w2); fw = fillW(u, v); }
      const at = (i) => opposite[6 * a + i] * w0 + opposite[6 * b + i] * w1 + opposite[6 * c + i] * w2;
      const x = at(0), y = at(1);
      let blend = 0, reflected;
      if (x > 0.002 && y < 0.075 && y > -0.102) {
        const cheek = sstep(0.032, 0.053, x);
        // The far wall of the nose is edge-on to the source camera.
        // Crossfade by distance from the ridge, independently of the depth test.
        const nose = sstep(0.034, 0.021, x) * sstep(0.026, 0.012, y) * sstep(-0.046, -0.029, y);
        const side = sstep(0.002, 0.009, x) * nose * (1 - 0.4 * sstep(0.012, 0.021, x));
        const region = Math.max(0.72 * cheek * (1 - w * (1 - fw)), side) * sstep(-0.102, -0.078, y);
        const su = u - 2 * cam.s * R[0][0] * x, sv = v + 2 * cam.s * R[1][0] * x;
        // Keep the diagonal scar on his right only. Borrow adjacent clear
        // skin inside a feathered strip along the painted scar.
        const scar = 334 - 0.55 * (su - 565);
        const avoid = sstep(18, 5, Math.abs(sv - scar)) * sstep(723, 695, su);
        reflected = sample(su, sv);
        if (avoid > 0) {
          const clean = sample(su, sv + 21);
          reflected = reflected.map((q, i) => q + (clean[i] - q) * avoid);
        }
        blend = region * paintMask(su, sv) * paintOK(reflected)
          * sstep(555, 603, su) * sstep(0.005, 0.036, at(2));
      }
      const sourceLight = blend > 0 ? [at(3), at(4), at(5)] : null;
      FW[k] = w * fw; CORE[k] = w > 0.7 && fw < 0.1 ? 1 : 0;
      for (let ch = 0; ch < 3; ch++) {
        let want = (C0[a * 3 + ch] * w0 + C0[b * 3 + ch] * w1 + C0[c * 3 + ch] * w2) * LUT[old[k * 4 + ch]];
        if (w > 0) {
          const det = fw > 0 ? Math.min(1.6, Math.max(0.35, LUT[old[k * 4 + ch]] / Math.max(LUT[oldB[k * 4 + ch]], 1e-3))) : 1;
          want += (albedo(pc, lt, ch) * (1 + (det - 1) * fw) - want) * w;
        }
        if (blend > 0) {
          const source = albedo(reflected, sourceLight, ch);
          want += (source - want) * blend;
        }
        const vcol = VC[a * 3 + ch] * w0 + VC[b * 3 + ch] * w1 + VC[c * 3 + ch] * w2;
        const tone = tones[a * 3 + ch] * w0 + tones[b * 3 + ch] * w1 + tones[c * 3 + ch] * w2;
        d[k * 4 + ch] = l2s((want * tone) / Math.max(vcol, 1e-3));
      }
    });
  }
  // Transfer only fine skin grain. Translate whole patches in cylindrical UV space
  // so each brushstroke keeps its direction as it crosses the temple.
  {
    const Lm = new Float32Array(T);
    for (let k = 0; k < T; k++) Lm[k] = 0.3 * LUT[d[k * 4]] + 0.55 * LUT[d[k * 4 + 1]] + 0.15 * LUT[d[k * 4 + 2]];
    const box = (src, r) => {
      const tmp = new Float32Array(T), out = new Float32Array(T);
      for (let y = 0; y < SH; y++) { let acc = 0; for (let x = -r; x < SW; x++) { if (x + r < SW) acc += src[x + r + y * SW]; if (x - r - 1 >= 0) acc -= src[x - r - 1 + y * SW]; if (x >= 0) tmp[x + y * SW] = acc; } }
      for (let x = 0; x < SW; x++) { let acc = 0; for (let y = -r; y < SH; y++) { if (y + r < SH) acc += tmp[x + (y + r) * SW]; if (y - r - 1 >= 0) acc -= tmp[x + (y - r - 1) * SW]; if (y >= 0) out[x + y * SW] = acc; } }
      return out;
    };
    const r = Math.round(SW / 200), ones = new Float32Array(T).map((_, k) => (tR[k] >= 0 ? 1 : 0)), Nb = box(ones, r);
    const LbS = box(Lm.map((x, k) => (tR[k] >= 0 ? x : 0)), r);
    const hp = (k) => { const m = LbS[k] / Math.max(Nb[k], 1); const h = Lm[k] / Math.max(m, 1e-4); return h > 1.3 || h < 0.72 ? 1 : h; };
    const span = Math.round(SW / 24);
    for (let k = 0; k < T; k++) {
      if (FW[k] < 0.02) continue;
      const step = k % SW < SW / 2 ? span : -span;
      for (const offset of [step, 2 * step, 3 * step, span * SW, -span * SW]) {
        if (!CORE[k + offset]) continue;
        const grain = 1 + (hp(k + offset) - 1) * FW[k];
        for (let ch = 0; ch < 3; ch++) d[k * 4 + ch] = l2s(LUT[d[k * 4 + ch]] * grain);
        break;
      }
    }
  }
  // grow the baked island a few texels so filtering never reaches the unbaked paint
  for (let it = 0; it < 4; it++) {
    const grow = [];
    for (let y = 1; y < SH - 1; y++)
      for (let x = 1; x < SW - 1; x++) {
        const k = x + y * SW;
        if (tR[k] >= 0) continue;
        for (const o of [1, -1, SW, -SW]) if (tR[k + o] >= 0) { grow.push([k, k + o]); break; }
      }
    for (const [k, j] of grow) { for (let ch = 0; ch < 3; ch++) d[k * 4 + ch] = d[j * 4 + ch]; tR[k] = 0; }
  }
  g.putImageData(img, 0, 0);
  C.set(VC);
  geo.attributes.color.needsUpdate = true;
  return { ratio };
}

// Projects the painting onto vertex colours (the hair): seen from the painting's viewpoint, unoccluded, facing it.
// geos: geometries to colour; occluders: all geometries for the depth test; pw[i]: optional per-vertex weights.
export function projectColors(geos, occluders, paint, cam, { toLocal, pw = [], lights = [], hemi = null, delight = 0.5, gain = [1, 1, 1], strength = 1, centre = null, floor = 0, rad = 2, paintMask = () => 1 }) {
  const R = paintRot(cam.yaw, cam.pitch, cam.roll);
  const PW = paint.width, PH = paint.height, depth = new Float32Array(PW * PH).fill(-1e9);
  const project = (geo) => {
    const P = geo.attributes.position.array, n = P.length / 3, U = new Float32Array(n), V = new Float32Array(n), Z = new Float32Array(n);
    for (let v = 0; v < n; v++) {
      const l = toLocal([P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]);
      U[v] = cam.s * (R[0][0] * l[0] + R[0][1] * l[1] + R[0][2] * l[2]) + cam.tx;
      V[v] = -cam.s * (R[1][0] * l[0] + R[1][1] * l[1] + R[1][2] * l[2]) + cam.ty;
      Z[v] = R[2][0] * l[0] + R[2][1] * l[1] + R[2][2] * l[2];
    }
    return { U, V, Z };
  };
  for (const g of occluders) {
    const { U, V, Z } = project(g), I = g.index.array;
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t], b = I[t + 1], c = I[t + 2];
      raster(PW, PH, U[a], V[a], U[b], V[b], U[c], V[c], (k, w0, w1, w2) => {
        const z = Z[a] * w0 + Z[b] * w1 + Z[c] * w2;
        if (z > depth[k]) depth[k] = z;
      });
    }
  }
  const LD = lights.map((l) => { const m = Math.hypot(...l.dir); return { d: l.dir.map((v) => v / m), c: l.c }; });
  const irr = (nn, ch) => {
    let e = hemi ? hemi.ground[ch] + (hemi.sky[ch] - hemi.ground[ch]) * (0.5 + 0.5 * nn[1]) : 0;
    for (const l of LD) e += l.c[ch] * Math.max(0, nn[0] * l.d[0] + nn[1] * l.d[1] + nn[2] * l.d[2]);
    return e;
  };
  const s2l = (x) => { x = Math.min(255, Math.max(0, x)) / 255; return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
  const pix = paint.data;
  // average over a few pixels (the painted strands are finer than the locks), weighted by alpha: the cut-out's
  // transparent pixels hold pure red, which must never bleed into the hair
  const sample = (u, v) => {
    const o = [0, 0, 0, 0];
    let cnt = 0;
    for (let dy = -rad; dy <= rad; dy += rad || 1)
      for (let dx = -rad; dx <= rad; dx += rad || 1) {
        const x = Math.min(PW - 1, Math.max(0, Math.round(u + dx))), y = Math.min(PH - 1, Math.max(0, Math.round(v + dy)));
        const k = (x + y * PW) * 4, a = pix[k + 3] / 255;
        for (let c = 0; c < 3; c++) o[c] += pix[k + c] * a;
        o[3] += pix[k + 3]; cnt += a;
      }
    return [o[0] / (cnt || 1), o[1] / (cnt || 1), o[2] / (cnt || 1), o[3] / (rad ? 9 : 1)];
  };
  // painted hair, not painted skin: skin is the saturated orange of mid to high brightness
  const hairLike = (c) => {
    const lum = (c[0] + c[1] + c[2]) / 3, mx = Math.max(c[0], c[1], c[2]), sat = mx > 0 ? (mx - Math.min(c[0], c[1], c[2])) / mx : 0;
    const gr = c[1] / (c[0] + 1);
    // (the golden lit hair is as saturated, but has almost no blue)
    return 1 - sstep(0.48, 0.6, sat) * sstep(85, 110, lum) * (1 - sstep(190, 220, lum)) * sstep(0.7, 0.64, gr) * sstep(0.22, 0.3, c[2] / (c[0] + 1));
  };
  // (the irradiance divided out never below `floor` x that of an upward surface: no glare in the deep shadows)
  const Eup = [0, 1, 2].map((ch) => irr([0, 1, 0], ch));
  geos.forEach((geo, gi) => {
    const { U, V, Z } = project(geo), N = geo.attributes.normal.array, C = geo.attributes.color.array, n = U.length;
    for (let v = 0; v < n; v++) {
      const nn = [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]];
      const f = R[2][0] * nn[0] + R[2][1] * nn[1] + R[2][2] * nn[2];
      const k = Math.min(PW - 1, Math.max(0, Math.floor(U[v]))) + Math.min(PH - 1, Math.max(0, Math.floor(V[v]))) * PW;
      const vis = sstep(0.014, 0.007, depth[k] - Z[v]);
      if (vis <= 0) continue;
      const c = sample(U[v], V[v]);
      const ok = sstep(200, 245, c[3]) * sstep(0.02, -0.1, (c[2] - c[0]) / (c[0] + c[1] + c[2] + 1)) * hairLike(c);
      const w = strength * vis * ok * sstep(-0.1, 0.35, f) * (pw[gi] ? pw[gi][v] : 1) * paintMask(U[v], V[v]);
      if (w <= 0) continue;
      // light divided out against the mane's overall direction (centre given) rather than each lock's own normal
      let ln = nn;
      if (centre) { const l = toLocal([geo.attributes.position.array[v * 3], geo.attributes.position.array[v * 3 + 1], geo.attributes.position.array[v * 3 + 2]]); const d = [l[0] - centre[0], l[1] - centre[1], l[2] - centre[2]], m = Math.hypot(...d) || 1; ln = d.map((x) => x / m); }
      for (let ch = 0; ch < 3; ch++) {
        const al = (s2l(c[ch]) / Math.pow(Math.max(irr(ln, ch), 0.05, floor * Eup[ch]), delight)) * gain[ch];
        C[v * 3 + ch] += (al - C[v * 3 + ch]) * w;
      }
    }
    geo.attributes.color.needsUpdate = true;
  });
}
