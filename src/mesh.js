import * as THREE from 'three';
import { makeTileQ, DIRS, TILE_TYPES, connsOf, edgeLevel, bridgeRise, TUNNEL_CLEAR } from './tiles.js';
import { computeHandles, convexCorners, GRIP, PADDLE, CUSTOM } from './handles.js';

// Builds a watertight, multi-level maze block. Each tile has a heightfield top
// surface with channels carved as sphere-swept grooves (circular cross-section
// → marble rolls smoothly), sitting at its own height level. Vertical walls
// close every step between neighbouring tiles and the board perimeter, and a
// flat bottom closes the part. Bridge / tunnel tiles add an arched tube under
// a raised roof. All units are millimetres.
//
// Channel shape comes from the tile signed-distance field q (see tiles.js), so
// junction plazas and corner fillets match the 2D editor exactly. The groove
// cross-section is a sphere sweep of radius rc (marble radius + clearance)
// whose lowest point sits `g` below the local top surface: with wall distance
// b = −q, the effective centerline distance is de = halfW − b and
//   depth = sqrt(rc² − de²) − (rc − g),  flat (depth g) where b ≥ halfW.
//
// The geometry is two-colour: triangles are split into two index groups —
// materialIndex 0 = body (uncarved top, walls, bottom, handles, tunnel roof)
// and materialIndex 1 = groove (carved surface, tunnel floor). Top triangles
// that straddle a groove edge are cut along q = 0, so the colour boundary
// follows the true groove lip instead of the sampling grid. The viewer
// renders the groups with two materials and the 3MF export maps them to two
// filaments.

// Resolved groove profile for a parameter set (shared with the cross-section
// illustration so the diagram shows exactly what will be carved).
export function grooveSpec(params) {
  const s = params.cellMM / 2;
  const rb = params.marbleD / 2;

  let rc = rb + 1.6; // groove sphere radius: clearance so the marble rides freely
  let g = Math.min(params.grooveDepth, rc - 0.6);
  let halfW = Math.sqrt(rc * rc - (rc - g) * (rc - g));
  const maxHalfW = s * 0.46; // keep some tile shoulder
  for (let i = 0; i < 60 && halfW > maxHalfW; i++) {
    rc *= 0.96;
    g = Math.min(g, rc - 0.6);
    halfW = Math.sqrt(rc * rc - (rc - g) * (rc - g));
  }

  let chamberR = s * 0.34; // dish = disc SDF, so dish radius = chamberR + halfW
  chamberR = Math.min(chamberR, s - halfW - 1);

  return { s, rb, rc, g, halfW, chamberR };
}

// Height levels: level n's top sits at baseH + n·levelMM. `rise` is how many
// levels a bridge deck / tunnel roof stands above its tunnel floor.
export function levelSpec(params) {
  const levelMM = Math.max(2, params.levelMM || 8);
  return { levelMM, rise: bridgeRise(params.marbleD, levelMM) };
}

// Ramp profile over p ∈ [0, 1]: a linear climb with parabolic blends at both
// ends, so the slope starts and ends flat and meets level tiles smoothly.
const RAMP_BLEND = 0.25;
function rampEase(p) {
  p = p < 0 ? 0 : p > 1 ? 1 : p;
  const m = 1 / (1 - RAMP_BLEND); // slope of the linear middle
  if (p < RAMP_BLEND) return (m * p * p) / (2 * RAMP_BLEND);
  if (p > 1 - RAMP_BLEND) return 1 - (m * (1 - p) * (1 - p)) / (2 * RAMP_BLEND);
  return m * (p - RAMP_BLEND / 2);
}

export function buildMazeMesh(cells, params) {
  const { cellMM, baseH } = params;
  const { s, rb, rc, g, halfW, chamberR } = grooveSpec(params);
  const { levelMM, rise } = levelSpec(params);
  const T = (lv) => baseH + lv * levelMM;
  // tunnel ceiling apex above the tunnel's level top: marble + headroom
  const archH = params.marbleD + TUNNEL_CLEAR - g;

  const depthOf = (q) => {
    if (q >= 0) return 0;                // solid shoulder
    const de = halfW + q;                // effective centerline distance
    if (de <= 0) return g;               // flat floor (plazas, dishes)
    return Math.sqrt(rc * rc - de * de) - (rc - g);
  };

  // per-cell shape: groove field q and uncarved top height, in cell-local mm
  const geom = { s, wHalf: halfW, dishR: chamberR + halfW };
  const parsed = new Map();
  for (const [k, cell] of cells) {
    const [c, r] = k.split(',').map(Number);
    const tt = TILE_TYPES[cell.type];
    const lv = cell.level || 0;
    const p = {
      c, r, cell, lv,
      ccx: (c + 0.5) * cellMM,
      ccy: (r + 0.5) * cellMM,
      qf: makeTileQ(cell.type, cell.rot, geom),
    };
    if (tt.ramp) {
      const [ux, uy] = DIRS[cell.rot];
      p.topf = (lx, ly) => T(lv + rampEase((lx * ux + ly * uy) / (2 * s) + 0.5));
    } else if (tt.bridge || tt.tunnel) {
      p.topf = () => T(lv + rise);
      p.tAxis = cell.rot % 2; // tunnel runs 0: N–S, 1: E–W
    } else {
      p.topf = () => T(lv);
    }
    parsed.set(k, p);
  }
  const neighbour = (p, d) => parsed.get(`${p.c + DIRS[d][0]},${p.r + DIRS[d][1]}`);
  const isTunnelEnd = (p, d) => p.tAxis !== undefined && d % 2 === p.tAxis;
  // a tunnel end is open when the neighbour has a matching opening at the
  // tunnel's level; otherwise the tube is capped just inside the tile
  const tunnelEndOpen = (p, d) => {
    const nb = neighbour(p, d);
    if (!nb) return false;
    const od = (d + 2) % 4;
    return connsOf(nb.cell.type, nb.cell.rot)[od] && edgeLevel(nb.cell, od, rise) === p.lv;
  };

  // sampling resolution per cell edge
  const N = Math.max(20, Math.min(44, Math.round(cellMM / 0.8)));

  // ── rounded silhouette corners ──
  // Convex corners of the footprint are rounded by radially projecting samples
  // in the corner-cut region onto an arc of radius R. R stays below the channel
  // shoulder, so the cut region is always solid — grooves are never touched.
  // Walls and bottom reuse the warped samples, so they follow the arc.
  const R = params.roundEdges ? Math.min(6, (s - halfW) * 0.7) : 0;
  const cornerCuts = new Map(); // "c,r" -> [{ax, az, sx, sz}] arc centers, mm
  if (R > 0.5) {
    for (const cc of convexCorners(cells)) {
      const key = `${cc.c},${cc.r}`;
      if (!cornerCuts.has(key)) cornerCuts.set(key, []);
      cornerCuts.get(key).push({
        ax: cc.X * cellMM + cc.sx * R,
        az: cc.Z * cellMM + cc.sz * R,
        sx: cc.sx,
        sz: cc.sz,
      });
    }
  }
  const warp = (cellKey, x, y) => {
    const list = cornerCuts.get(cellKey);
    if (!list) return [x, y];
    for (const cc of list) {
      const dx = x - cc.ax, dy = y - cc.az;
      if (dx * cc.sx > 0 || dy * cc.sz > 0) continue;               // toward the corner only
      if (Math.abs(dx) > R + 1e-6 || Math.abs(dy) > R + 1e-6) continue; // corner square only
      const len = Math.hypot(dx, dy);
      if (len <= R) continue;
      return [cc.ax + (dx * R) / len, cc.az + (dy * R) / len];
    }
    return [x, y];
  };

  // ── vertex store ──
  // Vertices are welded by position, so faces built independently (tile
  // tops, step walls, tunnel tubes) share vertices wherever they meet and the
  // result is a closed, connected surface.
  const positions = [];
  const vq = [];           // top-surface q per vertex (< 0 → groove colour)
  const vmap = new Map();
  const QUANT = 1e4;
  const posKey = (x, y, z) => `${Math.round(x * QUANT)},${Math.round(y * QUANT)},${Math.round(z * QUANT)}`;
  const vert = (x, y, z) => {
    const key = posKey(x, y, z);
    let i = vmap.get(key);
    if (i === undefined) {
      i = positions.length / 3;
      positions.push(x, y, z);
      vmap.set(key, i);
    }
    return i;
  };
  // Grid samples weld by lattice id + height instead: rounded corners squash
  // several samples onto one arc point, and those must stay distinct.
  const gmap = new Map();
  const gridVert = (gx, gy, x, y, z) => {
    const key = `${gx},${gy},${Math.round(y * QUANT)}`;
    let i = gmap.get(key);
    if (i === undefined) {
      i = positions.length / 3;
      positions.push(x, y, z);
      gmap.set(key, i);
      const pk = posKey(x, y, z);
      if (!vmap.has(pk)) vmap.set(pk, i); // later position lookups find it
    }
    return i;
  };
  const PX = (v) => positions[v * 3], PY = (v) => positions[v * 3 + 1], PZ = (v) => positions[v * 3 + 2];

  const bodyIdx = [];   // material 0
  const grooveIdx = []; // material 1
  const emit = (a, b, c, groove) => {
    if (a === b || b === c || a === c) return;
    (groove ? grooveIdx : bodyIdx).push(a, b, c);
  };
  // emit with the winding chosen so the face normal points along `want`
  const emitFacing = (a, b, c, want, groove) => {
    const ux = PX(b) - PX(a), uy = PY(b) - PY(a), uz = PZ(b) - PZ(a);
    const wx = PX(c) - PX(a), wy = PY(c) - PY(a), wz = PZ(c) - PZ(a);
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    if (nx * want[0] + ny * want[1] + nz * want[2] < 0) emit(a, c, b, groove);
    else emit(a, b, c, groove);
  };

  // ── top + bottom sample grids ──
  const G = N + 1;
  const topGrid = new Map(); // cell -> Int32Array(G·G) vertex indices
  const botGrid = new Map();
  const corners = new Map(); // lattice corner "gx,gy" -> Set of vertex indices
  const addCorner = (gx, gy, v) => {
    const k = `${gx},${gy}`;
    let set = corners.get(k);
    if (!set) corners.set(k, (set = new Set()));
    set.add(v);
  };
  for (const p of parsed.values()) {
    const cellKey = `${p.c},${p.r}`;
    const tg = new Int32Array(G * G);
    const bg = new Int32Array(G * G);
    for (let j = 0; j <= N; j++) {
      for (let i = 0; i <= N; i++) {
        const [x, y] = warp(cellKey, p.c * cellMM + (i / N) * cellMM, p.r * cellMM + (j / N) * cellMM);
        const lx = x - p.ccx, ly = y - p.ccy;
        const q = p.qf(lx, ly);
        const gx = p.c * N + i, gy = p.r * N + j;
        const v = gridVert(gx, gy, x, p.topf(lx, ly) - depthOf(q), y);
        if (vq[v] === undefined) vq[v] = q;
        tg[j * G + i] = v;
        bg[j * G + i] = gridVert(gx, gy, x, 0, y);
        if ((i === 0 || i === N) && (j === 0 || j === N)) {
          addCorner(p.c * N + i, p.r * N + j, v);
          addCorner(p.c * N + i, p.r * N + j, bg[j * G + i]);
        }
      }
    }
    topGrid.set(p, tg);
    botGrid.set(p, bg);
  }

  // ── top surface, cut along the groove lip ──
  // A triangle whose corners straddle q = 0 is split at the interpolated
  // zero crossings; split vertices are cached per edge so neighbouring
  // triangles (and the step walls) share them.
  const splits = new Map(); // "a|b" -> { v, a, f } with f measured from a
  const splitAt = (a, b, p) => {
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    const hit = splits.get(key);
    if (hit) return hit.v;
    const f = vq[a] / (vq[a] - vq[b]);
    let v;
    if (f < 1e-6) v = a;
    else if (f > 1 - 1e-6) v = b;
    else {
      const x = PX(a) + (PX(b) - PX(a)) * f;
      const z = PZ(a) + (PZ(b) - PZ(a)) * f;
      v = vert(x, p.topf(x - p.ccx, z - p.ccy), z); // on the lip: uncarved top
      if (vq[v] === undefined) vq[v] = 0;
    }
    splits.set(key, { v, a, f });
    return v;
  };
  const topTri = (a, b, c, p) => {
    const ga = vq[a] < 0, gb = vq[b] < 0, gc = vq[c] < 0;
    if (ga === gb && gb === gc) { emit(a, b, c, ga); return; }
    // rotate so the odd-one-out vertex L comes first (cyclic order kept)
    let L, M, K;
    if (ga === gb) [L, M, K] = [c, a, b];
    else if (ga === gc) [L, M, K] = [b, c, a];
    else [L, M, K] = [a, b, c];
    const gl = vq[L] < 0;
    const lm = splitAt(L, M, p);
    const lk = splitAt(L, K, p);
    emit(L, lm, lk, gl);
    emit(lm, M, K, !gl);
    emit(lm, K, lk, !gl);
  };
  for (const p of parsed.values()) {
    const tg = topGrid.get(p);
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const a = tg[j * G + i];
        const b = tg[(j + 1) * G + i];
        const cc = tg[(j + 1) * G + i + 1];
        const dd = tg[j * G + i + 1];
        topTri(a, b, cc, p);
        topTri(a, cc, dd, p);
      }
    }
  }

  // ── bottom (flat, downward) ──
  for (const p of parsed.values()) {
    const bg = botGrid.get(p);
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const a = bg[j * G + i];
        const b = bg[(j + 1) * G + i];
        const cc = bg[(j + 1) * G + i + 1];
        const dd = bg[j * G + i + 1];
        emit(a, cc, b, false);
        emit(a, dd, cc, false);
      }
    }
  }

  // ── walls ──
  // A "run" is the ordered list of surface vertices along one side of a tile,
  // parameterised by t ∈ [0, 1] along +x (N/S sides) or +z (E/W sides), with
  // lip-split vertices included. Walls fill the vertical band between two
  // runs on the same line: a tile top vs its neighbour's top (a level step)
  // or a tile top vs the bottom (the perimeter).
  const sideIJ = (d, k) => (d === 0 ? [k, 0] : d === 2 ? [k, N] : d === 3 ? [0, k] : [N, k]);
  const run = (grid, d, withSplits) => {
    const out = [];
    let prev = -1;
    for (let k = 0; k <= N; k++) {
      const [i, j] = sideIJ(d, k);
      const v = grid[j * G + i];
      if (withSplits && prev >= 0) {
        const sp = splits.get(prev < v ? `${prev}|${v}` : `${v}|${prev}`);
        if (sp && sp.v !== prev && sp.v !== v) {
          const f = sp.a === prev ? sp.f : 1 - sp.f;
          out.push({ v: sp.v, t: (k - 1 + f) / N });
        }
      }
      out.push({ v, t: k / N });
      prev = v;
    }
    return out;
  };
  const cornerKeys = (p, d) => {
    const [i0, j0] = sideIJ(d, 0);
    const [i1, j1] = sideIJ(d, N);
    return [`${p.c * N + i0},${p.r * N + j0}`, `${p.c * N + i1},${p.r * N + j1}`];
  };

  // Triangulate the band between a lower chain L and an upper chain U that
  // start and end on shared vertices, both ordered by t (merge/"zipper").
  // Every vertex on both chains is used, so no T-junctions are left behind.
  const zipper = (L, U, want, groove = false) => {
    const same = (a, b) => Math.abs(a - b) < 1e-12;
    let i = 0, j = 0;
    while (i < L.length - 1 || j < U.length - 1) {
      let advU;
      if (i >= L.length - 1) advU = true;
      else if (j >= U.length - 1) advU = false;
      else if (same(L[i].t, U[j].t) && same(U[j + 1].t, L[i].t)) advU = false; // would be collinear
      else advU = U[j + 1].t <= L[i + 1].t + 1e-12;
      if (advU) { emitFacing(L[i].v, U[j].v, U[j + 1].v, want, groove); j++; }
      else { emitFacing(L[i].v, U[j].v, L[i + 1].v, want, groove); i++; }
    }
  };

  // Fill the vertical band between runs A and B. Where A is higher the wall
  // faces along `dir`, where B is higher it faces back. Intervals where the
  // runs coincide get no wall; corner columns pick up every vertex other
  // walls left on that vertical line.
  const EPS = 1e-4;
  const hAt = (rn, t) => {
    if (t <= rn[0].t) return PY(rn[0].v);
    for (let k = 1; k < rn.length; k++) {
      if (t <= rn[k].t + 1e-12) {
        const a = rn[k - 1], b = rn[k];
        const f = b.t - a.t > 1e-12 ? (t - a.t) / (b.t - a.t) : 1;
        return PY(a.v) + (PY(b.v) - PY(a.v)) * f;
      }
    }
    return PY(rn[rn.length - 1].v);
  };
  const pointOn = (rn, t) => {
    for (let k = 1; k < rn.length; k++) {
      if (t <= rn[k].t + 1e-12) {
        const a = rn[k - 1], b = rn[k];
        const f = b.t - a.t > 1e-12 ? (t - a.t) / (b.t - a.t) : 1;
        return [PX(a.v) + (PX(b.v) - PX(a.v)) * f, PZ(a.v) + (PZ(b.v) - PZ(a.v)) * f];
      }
    }
    return [PX(rn[rn.length - 1].v), PZ(rn[rn.length - 1].v)];
  };
  const mids = (ck, h0, h1) => {
    const set = corners.get(ck);
    if (!set) return [];
    return [...set].filter((v) => PY(v) > h0 + EPS && PY(v) < h1 - EPS).sort((a, b) => PY(a) - PY(b));
  };
  const wall = (runA, runB, ck0, ck1, dir) => {
    const ts = [...new Set(runA.concat(runB).map((pt) => pt.t))].sort((a, b) => a - b);
    const diff = ts.map((t) => hAt(runA, t) - hAt(runB, t));
    const sgn = (d) => (Math.abs(d) < EPS ? 0 : d > 0 ? 1 : -1);
    const vertexAt = (t) => {
      for (const pt of runA) if (Math.abs(pt.t - t) < 1e-9) return pt.v;
      for (const pt of runB) if (Math.abs(pt.t - t) < 1e-9) return pt.v;
      const [x, z] = pointOn(runA, t);
      return vert(x, hAt(runA, t), z);
    };

    const band = (ta, pa, tb, pb, sg) => {
      const up = sg > 0 ? runA : runB;
      const lo = sg > 0 ? runB : runA;
      const inner = (rn) => rn.filter((pt) => pt.t > ta + 1e-9 && pt.t < tb - 1e-9);
      const L = [], U = [];
      if (pa !== null) { L.push({ v: pa, t: ta }); U.push({ v: pa, t: ta }); }
      else {
        const lv = lo[0].v, uv = up[0].v;
        L.push({ v: lv, t: ta });
        U.push({ v: lv, t: ta });
        for (const v of mids(ck0, PY(lv), PY(uv))) U.push({ v, t: ta });
        U.push({ v: uv, t: ta });
      }
      L.push(...inner(lo));
      U.push(...inner(up));
      if (pb !== null) { L.push({ v: pb, t: tb }); U.push({ v: pb, t: tb }); }
      else {
        const lv = lo[lo.length - 1].v, uv = up[up.length - 1].v;
        U.push({ v: uv, t: tb });
        for (const v of mids(ck1, PY(lv), PY(uv)).reverse()) U.push({ v, t: tb });
        U.push({ v: lv, t: tb });
        L.push({ v: lv, t: tb });
      }
      zipper(L, U, sg > 0 ? dir : [-dir[0], -dir[1], -dir[2]]);
    };

    let open = null; // { t, pinch, sg } of the band being built
    for (let k = 0; k < ts.length; k++) {
      const sg = sgn(diff[k]);
      if (!open) {
        if (sg !== 0) open = { t: k === 0 ? ts[0] : ts[k - 1], pinch: k === 0 ? null : vertexAt(ts[k - 1]), sg };
        continue;
      }
      if (sg === open.sg) continue;
      if (sg === 0) {
        band(open.t, open.pinch, ts[k], vertexAt(ts[k]), open.sg);
        open = null;
      } else {
        // the runs cross between samples: pinch the walls at the crossing
        const f = diff[k - 1] / (diff[k - 1] - diff[k]);
        const tc = ts[k - 1] + (ts[k] - ts[k - 1]) * f;
        const [x, z] = pointOn(runA, tc);
        const vc = vert(x, hAt(runA, tc), z);
        band(open.t, open.pinch, tc, vc, open.sg);
        open = { t: tc, pinch: vc, sg };
      }
    }
    if (open) band(open.t, open.pinch, ts[ts.length - 1], null, open.sg);
  };

  // tunnel ceiling height at lateral offset u from the tunnel axis
  const ceilH = (X, u) => T(X.lv) + archH * Math.sqrt(Math.max(0, 1 - (u / halfW) ** 2));
  // A step wall facing a tunnel mouth: the band's lower edge follows the
  // tunnel arch instead of the groove floor, leaving the portal open.
  const portalize = (rn, X) => {
    const center = X.tAxis === 0 ? X.ccx : X.ccy;
    return rn.map((pt) => {
      const x = PX(pt.v), z = PZ(pt.v);
      const u = (X.tAxis === 0 ? x : z) - center;
      if (Math.abs(u) >= halfW - 1e-6) return pt;
      return { v: vert(x, ceilH(X, u), z), t: pt.t };
    });
  };

  for (const p of parsed.values()) {
    const tg = topGrid.get(p);
    for (let d = 0; d < 4; d++) {
      const nb = neighbour(p, d);
      const [ck0, ck1] = cornerKeys(p, d);
      const dir = [DIRS[d][0], 0, DIRS[d][1]];
      if (!nb) {
        wall(run(tg, d, true), run(botGrid.get(p), d, false), ck0, ck1, dir);
        continue;
      }
      if (d !== 1 && d !== 2) continue; // each shared edge once (E and S)
      const od = (d + 2) % 4;
      let runA = run(tg, d, true);
      let runB = run(topGrid.get(nb), od, true);
      if (isTunnelEnd(p, d) && !isTunnelEnd(nb, od) && tunnelEndOpen(p, d)) runB = portalize(runB, p);
      else if (isTunnelEnd(nb, od) && !isTunnelEnd(p, d) && tunnelEndOpen(nb, od)) runA = portalize(runA, nb);
      wall(runA, runB, ck0, ck1, dir);
    }
  }

  // ── tunnel tubes ──
  // An arched tube along the tunnel axis: groove-profile floor (groove
  // colour) and an elliptical ceiling springing from the groove lips. Open
  // ends weld straight onto the neighbour's groove and the portal wall;
  // closed ends are capped one sample inside the tile.
  for (const p of parsed.values()) {
    if (p.tAxis === undefined) continue;
    const ns = p.tAxis === 0;
    const d0 = ns ? 0 : 3, d1 = ns ? 2 : 1;
    const open0 = tunnelEndOpen(p, d0), open1 = tunnelEndOpen(p, d1);
    const center = ns ? p.ccx : p.ccy;
    const latBase = (ns ? p.c : p.r) * cellMM;
    const stBase = (ns ? p.r : p.c) * cellMM;
    const lat = [{ u: -halfW, w: center - halfW }];
    for (let k = 0; k <= N; k++) {
      const w = latBase + (k / N) * cellMM;
      if (Math.abs(w - center) < halfW - 1e-6) lat.push({ u: w - center, w });
    }
    lat.push({ u: halfW, w: center + halfW });
    const Tl = T(p.lv);
    const at = (w, h, sv) => (ns ? vert(w, h, sv) : vert(sv, h, w));

    const F = [], C = [];
    for (let j = open0 ? 0 : 1; j <= (open1 ? N : N - 1); j++) {
      const sv = stBase + (j / N) * cellMM;
      F.push(lat.map((l) => at(l.w, Tl - depthOf(Math.abs(l.u) - halfW), sv)));
      C.push(lat.map((l) => at(l.w, ceilH(p, l.u), sv)));
    }
    const up = [0, 1, 0], down = [0, -1, 0];
    for (let j = 0; j < F.length - 1; j++) {
      for (let k = 0; k < lat.length - 1; k++) {
        emitFacing(F[j][k], F[j][k + 1], F[j + 1][k + 1], up, true);
        emitFacing(F[j][k], F[j + 1][k + 1], F[j + 1][k], up, true);
        emitFacing(C[j][k], C[j][k + 1], C[j + 1][k + 1], down, false);
        emitFacing(C[j][k], C[j + 1][k + 1], C[j + 1][k], down, false);
      }
    }
    const axis = ns ? [0, 0, 1] : [1, 0, 0];
    const cap = (row, want) => zipper(
      F[row].map((v, k) => ({ v, t: lat[k].u })),
      C[row].map((v, k) => ({ v, t: lat[k].u })),
      want
    );
    if (!open0) cap(0, axis);
    if (!open1) cap(F.length - 1, [-axis[0], -axis[1], -axis[2]]);
  }

  // ── handles / grips (body colour) ──
  // Auto mode places slabs on flat closed walls; custom mode uses the user's
  // per-edge placements (validated: the cell must still exist and the wall
  // must still be outer). All overlap the wall by a few mm — less than the
  // channel shoulder, so they never reach a groove — and their triangles are
  // appended straight into the body group.
  const overlap = Math.min(6, Math.max(2, (s - halfW) * 0.75));
  const handleGeoms = [];
  if (params.handleMode === 'custom') {
    for (const h of params.customHandles || []) {
      if (!parsed.has(`${h.c},${h.r}`)) continue;
      if (parsed.has(`${h.c + DIRS[h.d][0]},${h.r + DIRS[h.d][1]}`)) continue;
      handleGeoms.push(customHandleGeometry(h, cellMM, baseH, overlap));
    }
  } else {
    for (const h of computeHandles(cells, params.handleMode, cellMM)) {
      handleGeoms.push(handleGeometry(h, baseH, overlap));
    }
  }
  for (const hg of handleGeoms) {
    const hp = hg.attributes.position;
    const base = positions.length / 3;
    for (let i = 0; i < hp.count; i++) positions.push(hp.getX(i), hp.getY(i), hp.getZ(i));
    for (let i = 0; i < hp.count; i += 3) bodyIdx.push(base + i, base + i + 1, base + i + 2);
  }
  const handles = handleGeoms.length;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(bodyIdx.concat(grooveIdx));
  geometry.addGroup(0, bodyIdx.length, 0);
  geometry.addGroup(bodyIdx.length, grooveIdx.length, 1);
  geometry.computeVertexNormals();

  // center the board footprint on the origin (keep base at y=0)
  const coords = [...parsed.values()];
  const minC = Math.min(...coords.map((p) => p.c));
  const maxC = Math.max(...coords.map((p) => p.c));
  const minR = Math.min(...coords.map((p) => p.r));
  const maxR = Math.max(...coords.map((p) => p.r));
  const ox = ((minC + maxC + 1) / 2) * cellMM;
  const oz = ((minR + maxR + 1) / 2) * cellMM;
  geometry.translate(-ox, 0, -oz);

  // marble resting in the first start chamber
  let marble = null;
  const starts = coords
    .filter((p) => p.cell.type === 'start')
    .sort((a, b) => a.cell.seq - b.cell.seq);
  if (starts.length && rb < rc) {
    const p = starts[0];
    marble = {
      x: (p.c + 0.5) * cellMM - ox,
      y: T(p.lv) - g + rb,
      z: (p.r + 0.5) * cellMM - oz,
      r: rb,
    };
  }

  let height = 0;
  for (let i = 1; i < positions.length; i += 3) height = Math.max(height, positions[i]);

  return { geometry, marble, handles, stats: { rc, g, halfW, chamberR, rise, height } };
}

// user-placed handle on a boundary edge: { shape, c, r, d }
// Shapes are built in local coords with outward = +X, then rotated to the
// edge direction and moved to the edge centre.
function customHandleGeometry(h, cellMM, baseH, overlap) {
  const [ox, oz] = DIRS[h.d];
  const ecx = (h.c + 0.5 + ox * 0.5) * cellMM;
  const ecz = (h.r + 0.5 + oz * 0.5) * cellMM;
  // rotateY maps +X → outward: E 0, N +90°, S −90°, W 180°
  const angle = h.d === 1 ? 0 : h.d === 0 ? Math.PI / 2 : h.d === 2 ? -Math.PI / 2 : Math.PI;

  let g;
  if (h.shape === 'cyl') {
    const R = Math.min(CUSTOM.cylR, cellMM * 0.42);
    g = new THREE.CylinderGeometry(R, R, baseH, 64);
    g.translate(R * 0.7, baseH / 2, 0); // knob column merged into the wall
  } else if (h.shape === 'sphere') {
    const R = Math.min(CUSTOM.sphereR, cellMM * 0.45, baseH * 1.2);
    g = new THREE.SphereGeometry(R, 48, 32);
    g.translate(R * 0.6, R, 0); // ball knob, tangent to the build plate
  } else {
    const half = (cellMM * CUSTOM.spanRatio) / 2;
    let shape;
    if (h.shape === 'tab') {
      // one-side-rounded: square at the wall, semicircular outer end
      shape = new THREE.Shape();
      shape.moveTo(-overlap, -half);
      shape.lineTo(CUSTOM.ext - half, -half);
      shape.absarc(CUSTOM.ext - half, 0, half, -Math.PI / 2, Math.PI / 2, false);
      shape.lineTo(-overlap, half);
      shape.closePath();
    } else {
      const r = h.shape === 'bar' ? 1.2 : Math.min(CUSTOM.cornerR, half - 1);
      shape = roundedRectShape(-overlap, -half, CUSTOM.ext, half, r);
    }
    g = new THREE.ExtrudeGeometry(shape, { depth: baseH, bevelEnabled: false, curveSegments: 24 });
    g.deleteAttribute('uv');
    g.rotateX(Math.PI / 2);
    g.translate(0, baseH, 0);
  }
  if (g.index) g = g.toNonIndexed();
  g.rotateY(angle);
  g.translate(ecx, 0, ecz);
  return g;
}

function roundedRectShape(x0, y0, x1, y1, r) {
  const sh = new THREE.Shape();
  sh.moveTo(x0 + r, y0);
  sh.lineTo(x1 - r, y0);
  sh.absarc(x1 - r, y0 + r, r, -Math.PI / 2, 0, false);
  sh.lineTo(x1, y1 - r);
  sh.absarc(x1 - r, y1 - r, r, 0, Math.PI / 2, false);
  sh.lineTo(x0 + r, y1);
  sh.absarc(x0 + r, y1 - r, r, Math.PI / 2, Math.PI, false);
  sh.lineTo(x0, y0 + r);
  sh.absarc(x0 + r, y0 + r, r, Math.PI, Math.PI * 1.5, false);
  return sh;
}

function handleGeometry(h, baseH, overlap) {
  let x0, x1, z0, z1, r;
  if (h.kind === 'grip') {
    if (h.side === 'W') { x0 = h.x - GRIP.ext; x1 = h.x + overlap; }
    else { x0 = h.x - overlap; x1 = h.x + GRIP.ext; }
    z0 = h.zc - h.span / 2;
    z1 = h.zc + h.span / 2;
    r = Math.min(GRIP.cornerR, h.span / 2 - 1);
  } else {
    x0 = h.xc - h.width / 2;
    x1 = h.xc + h.width / 2;
    z0 = h.z - overlap;
    z1 = h.z + PADDLE.len;
    r = Math.min(PADDLE.cornerR, h.width / 2 - 1);
  }
  // shape in (x, z-as-y), extruded along +Z, then stood up so extrusion → +Y
  let g = new THREE.ExtrudeGeometry(roundedRectShape(x0, z0, x1, z1, r), {
    depth: baseH,
    bevelEnabled: false,
    curveSegments: 24,
  });
  g.deleteAttribute('uv');
  if (g.index) g = g.toNonIndexed();
  g.rotateX(Math.PI / 2);      // (x, y, e) → (x, −e, y)
  g.translate(0, baseH, 0);    // lift so the slab spans y ∈ [0, baseH]
  return g;
}
